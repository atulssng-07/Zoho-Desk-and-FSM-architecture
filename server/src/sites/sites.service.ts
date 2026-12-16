/**
 * 1.3 Site: a customer's location. Created and edited in HelpDesk Pro.
 *
 * Rules:
 *  - code SITE-0001 ... given by the database, never reused
 *  - name, address, city, state, PIN, zone and GPS are required
 *  - PIN = 6 digits, not starting with 0; GPS inside India
 *  - geo-fence 50-2000 m (default 200), used to match Lystloc check-ins
 *  - no two sites with the same name for one customer (any letter case)
 *  - site contact must be one of the same customer's contacts
 *  - removing a site is a soft delete, refused while contacts are linked
 *  - Inactive sites cannot be picked for new contacts (or later tickets)
 */
import { and, asc, count, eq, ilike, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { assets, contacts, customers, sites, SITE_STATUSES, zones, type Site } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { getCustomer } from '../customers/customers.service.js';
import { getZone } from '../zones/zones.service.js';
import { GEOFENCE_DEFAULT, GEOFENCE_RANGE, INDIAN_STATES, LAT_RANGE, LNG_RANGE, PINCODE_RE } from './constants.js';
import { isOption } from '../options/options.service.js';

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---- Lists -----------------------------------------------------------------

export type SiteListQuery = {
  q?: string;
  zoneId?: number;
  status?: (typeof SITE_STATUSES)[number];
  customerId?: number;
  page: number;
  pageSize: number;
};

export async function listSites(db: Db, query: SiteListQuery) {
  const conditions = [isNull(sites.deletedAt), isNull(customers.deletedAt)];
  const q = query.q?.trim();
  if (q) {
    const p = likePattern(q);
    conditions.push(
      or(ilike(sites.siteName, p), ilike(sites.siteCode, p), ilike(sites.city, p), ilike(sites.pincode, p), ilike(customers.customerName, p))!,
    );
  }
  if (query.zoneId) conditions.push(eq(sites.zoneId, query.zoneId));
  if (query.status) conditions.push(eq(sites.status, query.status));
  if (query.customerId) conditions.push(eq(sites.customerId, query.customerId));
  const where = and(...conditions);

  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(sites)
    .innerJoin(customers, eq(customers.id, sites.customerId))
    .where(where);

  const items = await db
    .select({
      id: sites.id,
      siteCode: sites.siteCode,
      siteName: sites.siteName,
      customerId: sites.customerId,
      customerName: customers.customerName,
      city: sites.city,
      state: sites.state,
      zoneId: sites.zoneId,
      zone: zones.name,
      status: sites.status,
      hasLocation: sql<boolean>`${sites.latitude} is not null`,
      locationSource: sites.locationSource,
    })
    .from(sites)
    .innerJoin(customers, eq(customers.id, sites.customerId))
    .innerJoin(zones, eq(zones.id, sites.zoneId))
    .where(where)
    .orderBy(asc(customers.customerName), asc(sites.siteName), asc(sites.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  return { items, page: query.page, pageSize: query.pageSize, total, pages: Math.max(1, Math.ceil(total / query.pageSize)) };
}

/** A customer's sites, with the site contact's name, for the customer page. */
export async function sitesOfCustomer(db: Db, customerId: number) {
  return db
    .select({
      id: sites.id,
      siteCode: sites.siteCode,
      siteName: sites.siteName,
      city: sites.city,
      address: sites.address,
      zoneId: sites.zoneId,
      zone: zones.name,
      status: sites.status,
      hasLocation: sql<boolean>`${sites.latitude} is not null`,
      geofenceM: sites.geofenceM,
      erpnextAddressId: sites.erpnextAddressId,
      addressType: sites.addressType,
      locationSource: sites.locationSource,
      contactName: sql<string | null>`(select c.contact_name from contacts c where c.id = "sites"."contact_id" and c.deleted_at is null)`,
    })
    .from(sites)
    .innerJoin(zones, eq(zones.id, sites.zoneId))
    .where(and(eq(sites.customerId, customerId), isNull(sites.deletedAt)))
    .orderBy(asc(sites.siteName), asc(sites.id));
}

/** A site of this customer (404 if it belongs to another customer). */
export async function getSite(db: Db, customerId: number, id: number): Promise<Site> {
  const [row] = await db
    .select()
    .from(sites)
    .where(and(eq(sites.id, id), eq(sites.customerId, customerId), isNull(sites.deletedAt)))
    .limit(1);
  if (!row) throw notFound('Site');
  return row;
}

// ---- Screen input ----------------------------------------------------------

const inputSchema = z.object({
  siteName: z.string().default(''),
  address: z.string().default(''),
  city: z.string().default(''),
  state: z.string().default(''),
  pincode: z.string().default(''),
  zoneId: z.union([z.number(), z.string()]).optional(),
  latitude: z.union([z.number(), z.string()]).optional(),
  longitude: z.union([z.number(), z.string()]).optional(),
  geofenceM: z.union([z.number(), z.string()]).optional(),
  contactId: z.number().int().positive().nullable().optional(),
  accessNotes: z.string().default(''),
  status: z.string().default('Active'),
  locationSource: z.string().optional(), // 'Map pin' when placed on the map
});

const toNumber = (v: unknown): number | null => {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

async function validate(db: Db, customerId: number, raw: unknown, ownId?: number, currentZoneId?: number, currentState?: string) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const fields: Record<string, string> = {};

  const siteName = i.siteName.trim();
  const address = i.address.trim();
  const city = i.city.trim();
  const pincode = i.pincode.replace(/\s+/g, '');
  const accessNotes = i.accessNotes.trim();

  if (!siteName) fields.siteName = 'Site name is required.';
  else if (siteName.length > 140) fields.siteName = 'Site name can be at most 140 characters.';
  if (!address) fields.address = 'Address is required.';
  if (!city) fields.city = 'City is required.';
  else if (city.length > 80) fields.city = 'City can be at most 80 characters.';
  if (!(await isOption(db, 'states', i.state, currentState))) fields.state = 'Choose a state from the list.';
  if (!PINCODE_RE.test(pincode)) fields.pincode = 'Enter a valid 6-digit PIN code.';
  const zoneId = toNumber(i.zoneId);
  const zone = zoneId && Number.isInteger(zoneId) ? await getZone(db, zoneId) : null;
  // A site may keep a zone that was later switched off; new choices must be active
  if (!zone || (!zone.isActive && zone.id !== currentZoneId)) fields.zoneId = 'Choose a zone from the list.';
  if (!(SITE_STATUSES as readonly string[]).includes(i.status)) fields.status = 'Choose Active or Inactive.';

  // Location may stay blank: ask the customer for it with a link later
  const latitude = toNumber(i.latitude);
  const longitude = toNumber(i.longitude);
  const noLocation = latitude === null && longitude === null;
  if (!noLocation) {
    if (latitude === null || Number.isNaN(latitude) || latitude < LAT_RANGE[0] || latitude > LAT_RANGE[1]) {
      fields.latitude = 'Enter a latitude inside India (between 6 and 38), e.g. 30.3165, or leave both blank.';
    }
    if (longitude === null || Number.isNaN(longitude) || longitude < LNG_RANGE[0] || longitude > LNG_RANGE[1]) {
      fields.longitude = 'Enter a longitude inside India (between 68 and 98), e.g. 78.0322, or leave both blank.';
    }
  }

  const geofence = toNumber(i.geofenceM) ?? GEOFENCE_DEFAULT;
  if (Number.isNaN(geofence) || !Number.isInteger(geofence) || geofence < GEOFENCE_RANGE[0] || geofence > GEOFENCE_RANGE[1]) {
    fields.geofenceM = 'Geo-fence must be a whole number of metres from 50 to 2000.';
  }

  if (siteName && !fields.siteName) {
    const [dup] = await db
      .select({ id: sites.id })
      .from(sites)
      .where(
        and(
          eq(sites.customerId, customerId),
          sql`lower(${sites.siteName}) = lower(${siteName})`,
          isNull(sites.deletedAt),
          ownId ? ne(sites.id, ownId) : sql`true`,
        ),
      )
      .limit(1);
    if (dup) fields.siteName = 'This customer already has a site with this name.';
  }

  const contactId = i.contactId ?? null;
  if (contactId) {
    const [c] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.customerId, customerId), isNull(contacts.deletedAt)))
      .limit(1);
    if (!c) fields.contactId = "Choose one of this customer's contacts.";
  }

  if (Object.keys(fields).length) throw invalid(fields);

  return {
    siteName,
    address,
    city,
    state: i.state,
    pincode,
    zoneId: zone!.id,
    latitude: noLocation ? null : Math.round(latitude! * 1e6) / 1e6,
    longitude: noLocation ? null : Math.round(longitude! * 1e6) / 1e6,
    locationSource: i.locationSource === 'Map pin' ? 'Map pin' : 'Entered',
    geofenceM: geofence,
    contactId,
    accessNotes,
    status: i.status as (typeof SITE_STATUSES)[number],
  };
}

/** Turns the database's duplicate-name refusal (a rare race) into a field message. */
async function catchDuplicateName<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if ((err as { cause?: { constraint?: string }; constraint?: string }).cause?.constraint === 'sites_name_per_customer'
      || (err as { constraint?: string }).constraint === 'sites_name_per_customer') {
      throw invalid({ siteName: 'This customer already has a site with this name.' });
    }
    throw err;
  }
}

export async function createSite(db: Db, customerId: number, raw: unknown, userId: number) {
  await getCustomer(db, customerId);
  const values = await validate(db, customerId, raw);
  const located = values.latitude !== null ? { locationSetAt: new Date() } : {};
  return catchDuplicateName(async () => {
    const [row] = await db.insert(sites).values({ ...values, ...located, customerId, createdBy: userId, updatedBy: userId }).returning();
    return row!;
  });
}

export async function updateSite(db: Db, customerId: number, id: number, raw: unknown, userId: number) {
  const current = await getSite(db, customerId, id);
  const v = await validate(db, customerId, raw, id, current.zoneId, current.state);
  // Keep how the location was found (e.g. "Customer link") unless the pin really moved
  const moved = v.latitude !== current.latitude || v.longitude !== current.longitude;
  const { locationSource, ...values } = v;
  const loc = moved
    ? { locationSource: v.latitude === null ? 'Entered' : locationSource, locationSetAt: v.latitude === null ? null : new Date(), locationAccuracyM: null }
    : {};
  return catchDuplicateName(async () => {
    const [row] = await db
      .update(sites)
      .set({ ...values, ...loc, updatedBy: userId, updatedAt: new Date() })
      .where(eq(sites.id, id))
      .returning();
    return row!;
  });
}

/** Soft delete. Refused while contacts or assets still point to this site. */
export async function removeSite(db: Db, customerId: number, id: number, userId: number) {
  await getSite(db, customerId, id);
  const [{ assetCount } = { assetCount: 0 }] = await db
    .select({ assetCount: count() })
    .from(assets)
    .where(and(eq(assets.siteId, id), isNull(assets.deletedAt)));
  if (assetCount > 0) {
    throw new HttpError(
      409,
      `${assetCount} asset${assetCount === 1 ? ' is' : 's are'} registered at this site. Move or remove them first, or mark the site Inactive instead.`,
    );
  }
  const [{ linked } = { linked: 0 }] = await db
    .select({ linked: count() })
    .from(contacts)
    .where(and(eq(contacts.siteId, id), isNull(contacts.deletedAt)));
  if (linked > 0) {
    throw new HttpError(
      409,
      `${linked} contact${linked === 1 ? ' is' : 's are'} linked to this site. Change their site first, or mark the site Inactive instead.`,
    );
  }
  await db.update(sites).set({ deletedAt: new Date(), updatedBy: userId, updatedAt: new Date() }).where(eq(sites.id, id));
}

/**
 * Check a site chosen on a contact: it must be an Active site of the same
 * customer. The contact's current site may stay even if it is now Inactive.
 */
export async function checkSiteForContact(db: Db, customerId: number, siteId: number | null, currentSiteId?: number | null) {
  if (!siteId) return null;
  const [site] = await db
    .select({ id: sites.id, status: sites.status })
    .from(sites)
    .where(and(eq(sites.id, siteId), eq(sites.customerId, customerId), isNull(sites.deletedAt)))
    .limit(1);
  if (!site) return "Choose one of this customer's sites.";
  if (site.status !== 'Active' && site.id !== currentSiteId) return 'This site is Inactive. Choose an active site.';
  return null;
}
