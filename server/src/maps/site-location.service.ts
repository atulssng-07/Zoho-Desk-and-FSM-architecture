/**
 * Site location, saved once per site and used for every visit after:
 *  - the coordinator sends the customer a link (valid 7 days, one use);
 *    the customer shares their current location or drops a pin on a map
 *  - an engineer standing at the site can save their phone's position
 *  - the coordinator can place the pin on the map in the site form
 */
import { randomBytes } from 'node:crypto';
import { and, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Access } from '../auth/permissions.js';
import { can } from '../auth/permissions.js';
import type { Db } from '../db/client.js';
import { callEngineers, contacts, customers, engineers, locationRequests, serviceCalls, sites } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { notify } from '../notifications/notifications.service.js';
import { logActivity } from '../records/records.service.js';
import { IN_INDIA, round6, toPoint } from './geo.js';

export const REQUEST_DAYS = 7;
export const newToken = () => randomBytes(24).toString('base64url');

/** WhatsApp wants the number with country code, digits only. */
export function whatsappNumber(mobile: string | null | undefined) {
  const d = (mobile ?? '').replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;
  if (d.length === 12 && d.startsWith('91')) return d;
  return '';
}
export const whatsappLink = (mobile: string | null | undefined, text: string) => {
  const n = whatsappNumber(mobile);
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`;
};

async function siteWithCustomer(db: Db, siteId: number) {
  const [row] = await db
    .select({ site: sites, customerName: customers.customerName, contactName: contacts.contactName, contactMobile: contacts.mobile })
    .from(sites)
    .innerJoin(customers, eq(customers.id, sites.customerId))
    .leftJoin(contacts, eq(contacts.id, sites.contactId))
    .where(and(eq(sites.id, siteId), isNull(sites.deletedAt)))
    .limit(1);
  if (!row) throw notFound('Site');
  return row;
}

/** Coordinator: make a link for the customer. Earlier open links of the site stop working. */
export async function createLocationRequest(db: Db, customerId: number, siteId: number, userId: number, baseUrl: string) {
  const { site, customerName, contactName, contactMobile } = await siteWithCustomer(db, siteId);
  if (site.customerId !== customerId) throw notFound('Site');
  const now = new Date();
  await db.update(locationRequests).set({ expiresAt: now }).where(and(eq(locationRequests.siteId, siteId), isNull(locationRequests.usedAt), gte(locationRequests.expiresAt, now)));
  const token = newToken();
  const expiresAt = new Date(now.getTime() + REQUEST_DAYS * 86_400_000);
  await db.insert(locationRequests).values({ token, siteId, createdBy: userId, expiresAt });
  const url = `${baseUrl}/l/${token}`;
  const message = `Namaste${contactName ? ` ${contactName}` : ''}, this is Dreamzcraft Service. Please open this link at ${site.siteName} (${customerName}) and tap "Use my current location", or place the pin on the map, so our engineers can reach you: ${url} (valid ${REQUEST_DAYS} days)`;
  return { url, expiresAt, message, whatsappUrl: whatsappLink(contactMobile, message), contactName, contactMobile };
}

async function openRequest(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw notFound('Link');
  const [req] = await db.select().from(locationRequests).where(eq(locationRequests.token, token)).limit(1);
  if (!req) throw notFound('Link');
  return req;
}

/** Public: what the customer sees before sharing. */
export async function publicLocationRequest(db: Db, token: string) {
  const req = await openRequest(db, token);
  const { site, customerName } = await siteWithCustomer(db, req.siteId);
  const status = req.usedAt ? 'used' : req.expiresAt.getTime() < Date.now() ? 'expired' : 'open';
  return {
    status,
    siteName: site.siteName,
    address: [site.address, site.city].filter(Boolean).join(', '),
    customerName,
    // Start the map near the address the office has, if any
    hint: site.latitude !== null && site.longitude !== null ? { lat: site.latitude, lng: site.longitude } : null,
    expiresAt: req.expiresAt,
  };
}

const shareSchema = z.object({
  latitude: z.union([z.number(), z.string()]),
  longitude: z.union([z.number(), z.string()]),
  accuracyM: z.number().nonnegative().max(100_000).nullable().optional(),
  method: z.enum(['current', 'map']),
});

/** Public: the customer sends the location. Saved on the site for good. */
export async function submitPublicLocation(db: Db, token: string, raw: unknown) {
  const parsed = shareSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'Choose the location first.' });
  const p = toPoint(parsed.data.latitude, parsed.data.longitude);
  if (!p || !IN_INDIA(p)) throw invalid({ form: 'That location is outside India. Move the pin to the site.' });
  const accuracy = parsed.data.accuracyM == null ? null : Math.round(parsed.data.accuracyM);

  const result = await db.transaction(async (tx) => {
    // One use only: the update succeeds for the first submit
    const [req] = await tx
      .update(locationRequests)
      .set({ usedAt: new Date(), latitude: round6(p.lat), longitude: round6(p.lng), accuracyM: accuracy, method: parsed.data.method })
      .where(and(eq(locationRequests.token, token), isNull(locationRequests.usedAt), gte(locationRequests.expiresAt, new Date())))
      .returning();
    if (!req) {
      await openRequest(tx as unknown as Db, token);
      throw new HttpError(409, 'This link was already used or has expired. Ask Dreamzcraft for a new one.');
    }
    const [site] = await tx
      .update(sites)
      .set({ latitude: round6(p.lat), longitude: round6(p.lng), locationSource: 'Customer link', locationSetAt: new Date(), locationAccuracyM: accuracy, updatedAt: new Date() })
      .where(eq(sites.id, req.siteId))
      .returning();
    return { req, site: site! };
  });
  await logActivity(db, 'site', result.site.id, null, 'changed', `Location sent by the customer (${parsed.data.method === 'current' ? 'current position' : 'pin on map'}${accuracy ? `, ± ${accuracy} m` : ''})`);
  if (result.req.createdBy) {
    await notify(db, [result.req.createdBy], {
      kind: 'site.location',
      title: `Location received: ${result.site.siteName}`,
      body: `The customer ${parsed.data.method === 'current' ? 'shared their current location' : 'placed the pin on the map'}${accuracy ? ` (± ${accuracy} m)` : ''}. Saved on the site.`,
      link: `/customers/${result.site.customerId}/sites/${result.site.id}/edit`,
      refModule: 'Site',
      refId: result.site.id,
    }, null);
  }
  return { ok: true, siteName: result.site.siteName };
}

const deviceSchema = z.object({
  latitude: z.union([z.number(), z.string()]),
  longitude: z.union([z.number(), z.string()]),
  accuracyM: z.number().nonnegative().max(100_000).nullable().optional(),
  replace: z.boolean().optional(),
});
export const MAX_DEVICE_ACCURACY_M = 150;

/**
 * Engineer at the site: save the phone's position as the site location.
 * Allowed for an engineer on a call at this site (from 1 day before to 7 days after
 * its date), or anyone who may edit sites. An existing location is replaced only with replace = true.
 */
export async function saveLocationFromDevice(db: Db, siteId: number, raw: unknown, ctx: { userId: number; access: Access }) {
  const parsed = deviceSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'No position from the phone.' });
  const p = toPoint(parsed.data.latitude, parsed.data.longitude);
  if (!p || !IN_INDIA(p)) throw invalid({ form: 'The phone position is outside India.' });
  const accuracy = parsed.data.accuracyM == null ? null : Math.round(parsed.data.accuracyM);
  if (accuracy === null || accuracy > MAX_DEVICE_ACCURACY_M) {
    throw invalid({ form: `The phone's position is not exact enough (± ${accuracy ?? '?'} m; need ± ${MAX_DEVICE_ACCURACY_M} m or better). Go outside or wait a minute and try again.` });
  }
  const { site } = await siteWithCustomer(db, siteId);

  if (!can(ctx.access, 'Site', 'write')) {
    const [onCall] = await db
      .select({ id: serviceCalls.id })
      .from(serviceCalls)
      .innerJoin(callEngineers, eq(callEngineers.callId, serviceCalls.id))
      .innerJoin(engineers, eq(engineers.id, callEngineers.engineerId))
      .where(
        and(
          eq(serviceCalls.siteId, siteId),
          eq(engineers.userId, ctx.userId),
          isNull(serviceCalls.deletedAt),
          or(
            and(gte(serviceCalls.scheduledDate, sql`(current_date - 7)`), lte(serviceCalls.scheduledDate, sql`(current_date + 1)`)),
            sql`${serviceCalls.status} in ('In Progress', 'Awaiting Material', 'Awaiting Approval')`,
          ),
        ),
      )
      .limit(1);
    if (!onCall) throw new HttpError(403, 'Only an engineer with a job at this site (or someone who may edit sites) can save its location.');
  }
  if (site.latitude !== null && !parsed.data.replace) {
    throw new HttpError(409, 'This site already has a location. Replace it?', undefined, { needsConfirm: true, current: { lat: site.latitude, lng: site.longitude, source: site.locationSource } });
  }
  const [row] = await db
    .update(sites)
    .set({ latitude: round6(p.lat), longitude: round6(p.lng), locationSource: 'Engineer at site', locationSetAt: new Date(), locationAccuracyM: accuracy, updatedBy: ctx.userId, updatedAt: new Date() })
    .where(eq(sites.id, siteId))
    .returning();
  return row!;
}
