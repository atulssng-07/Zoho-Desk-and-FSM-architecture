/**
 * 1.4 Asset: equipment at a customer's site.
 *
 * Rules:
 *  - code AST-00001 ... given by the database, never reused
 *  - site must be an Active site of the same customer (an asset may stay
 *    on its current site if that site is later made Inactive)
 *  - category from the fixed list; brand and model required
 *  - serial number unique per brand across all customers (any case)
 *  - parent asset (e.g. a camera's NVR) must be on the same site, and
 *    cannot be the asset itself or one of its own children (no loops)
 *  - IP address, if given, must be a valid IPv4/IPv6 address
 *  - installation date not in the future; warranty end not before it
 *  - warranty status is worked out from warranty end and today (India)
 *  - an asset with child assets cannot move site or be removed
 *  - remove = soft delete
 */
import { and, asc, count, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { isIP } from 'node:net';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { ASSET_CATEGORIES, ASSET_STATUSES, amcContracts, assets, customers, sites, type Asset } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { getCustomer } from '../customers/customers.service.js';
import { checkAmcForAsset } from '../amc/amc.service.js';
import { optionChecker } from '../options/options.service.js';

export type WarrantyStatus = 'In warranty' | 'Expired' | null;

/** Today's date in India as YYYY-MM-DD. */
export function todayIn(timeZone = 'Asia/Kolkata', now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function warrantyStatus(warrantyEnd: string | null, today: string): WarrantyStatus {
  if (!warrantyEnd) return null;
  return warrantyEnd >= today ? 'In warranty' : 'Expired';
}

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---- Lists -----------------------------------------------------------------

export type AssetListQuery = {
  q?: string;
  customerId?: number;
  siteId?: number;
  category?: string;
  status?: string;
  warranty?: 'in' | 'expired' | 'none';
  amcId?: number;
  amc?: 'yes' | 'no';
  page: number;
  pageSize: number;
};

export async function listAssets(db: Db, query: AssetListQuery, today: string) {
  const parent = alias(assets, 'parent');
  const conditions: SQL[] = [isNull(assets.deletedAt), isNull(sites.deletedAt), isNull(customers.deletedAt)];

  const q = query.q?.trim();
  if (q) {
    const p = likePattern(q);
    conditions.push(
      or(
        ilike(assets.assetCode, p), ilike(assets.serialNo, p), ilike(assets.brand, p), ilike(assets.modelNo, p),
        ilike(assets.ipAddress, p), ilike(assets.locationDetail, p), ilike(assets.erpnextItemCode, p),
      )!,
    );
  }
  if (query.customerId) conditions.push(eq(assets.customerId, query.customerId));
  if (query.siteId) conditions.push(eq(assets.siteId, query.siteId));
  if (query.category) conditions.push(eq(assets.category, query.category as Asset['category']));
  if (query.status) conditions.push(eq(assets.status, query.status as Asset['status']));
  if (query.warranty === 'in') conditions.push(sql`${assets.warrantyEnd} >= ${today}::date`);
  if (query.warranty === 'expired') conditions.push(sql`${assets.warrantyEnd} < ${today}::date`);
  if (query.warranty === 'none') conditions.push(isNull(assets.warrantyEnd));
  if (query.amcId) conditions.push(eq(assets.amcId, query.amcId));
  if (query.amc === 'yes') conditions.push(sql`${assets.amcId} is not null`);
  if (query.amc === 'no') conditions.push(isNull(assets.amcId));
  const where = and(...conditions);

  const base = () =>
    db
      .select({
        id: assets.id,
        assetCode: assets.assetCode,
        category: assets.category,
        brand: assets.brand,
        modelNo: assets.modelNo,
        serialNo: assets.serialNo,
        locationDetail: assets.locationDetail,
        ipAddress: assets.ipAddress,
        warrantyEnd: assets.warrantyEnd,
        status: assets.status,
        customerId: assets.customerId,
        customerName: customers.customerName,
        siteId: assets.siteId,
        siteCode: sites.siteCode,
        siteName: sites.siteName,
        parentCode: parent.assetCode,
        amcId: assets.amcId,
        amcNo: amcContracts.contractNo,
      })
      .from(assets)
      .innerJoin(sites, eq(sites.id, assets.siteId))
      .innerJoin(customers, eq(customers.id, assets.customerId))
      .leftJoin(parent, eq(parent.id, assets.parentAssetId))
      .leftJoin(amcContracts, eq(amcContracts.id, assets.amcId));

  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(assets)
    .innerJoin(sites, eq(sites.id, assets.siteId))
    .innerJoin(customers, eq(customers.id, assets.customerId))
    .where(where);

  const rows = await base()
    .where(where)
    .orderBy(asc(customers.customerName), asc(sites.siteName), asc(assets.category), asc(assets.assetCode))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  return {
    items: rows.map((r) => ({ ...r, warrantyStatus: warrantyStatus(r.warrantyEnd, today) })),
    page: query.page,
    pageSize: query.pageSize,
    total,
    pages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

/** An asset of this customer (404 if it belongs to another customer). */
export async function getAsset(db: Db, customerId: number, id: number): Promise<Asset> {
  const [row] = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, id), eq(assets.customerId, customerId), isNull(assets.deletedAt)))
    .limit(1);
  if (!row) throw notFound('Asset');
  return row;
}

/** One asset with its warranty status, parent and child assets. */
export async function getAssetDetail(db: Db, customerId: number, id: number, today: string) {
  const asset = await getAsset(db, customerId, id);
  const [parent] = asset.parentAssetId
    ? await db
        .select({ id: assets.id, assetCode: assets.assetCode, brand: assets.brand, modelNo: assets.modelNo })
        .from(assets)
        .where(eq(assets.id, asset.parentAssetId))
    : [];
  const children = await db
    .select({ id: assets.id, assetCode: assets.assetCode, category: assets.category, brand: assets.brand, modelNo: assets.modelNo, locationDetail: assets.locationDetail })
    .from(assets)
    .where(and(eq(assets.parentAssetId, id), isNull(assets.deletedAt)))
    .orderBy(asc(assets.assetCode));
  const [amc] = asset.amcId
    ? await db.select({ contractNo: amcContracts.contractNo }).from(amcContracts).where(eq(amcContracts.id, asset.amcId))
    : [];
  return { ...asset, warrantyStatus: warrantyStatus(asset.warrantyEnd, today), parent: parent ?? null, children, amcNo: amc?.contractNo ?? null };
}

async function childCount(db: Db, id: number): Promise<number> {
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(assets)
    .where(and(eq(assets.parentAssetId, id), isNull(assets.deletedAt)));
  return n;
}

// ---- Screen input ----------------------------------------------------------

const inputSchema = z.object({
  siteId: z.union([z.number(), z.string()]).optional(),
  category: z.string().default(''),
  erpnextItemCode: z.string().default(''),
  brand: z.string().default(''),
  modelNo: z.string().default(''),
  serialNo: z.string().default(''),
  locationDetail: z.string().default(''),
  parentAssetId: z.union([z.number(), z.string()]).nullable().optional(),
  ipAddress: z.string().default(''),
  installedOn: z.string().nullable().default(''),
  erpnextSo: z.string().default(''),
  warrantyEnd: z.string().nullable().default(''),
  status: z.string().default('Active'),
  amcId: z.union([z.number(), z.string()]).nullable().optional(),
});

const toId = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : NaN;
};

/** A real calendar date as YYYY-MM-DD, or null. */
function parseDate(value: string | null): string | null | 'bad' {
  const v = (value ?? '').trim();
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'bad';
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? 'bad' : v;
}

async function validate(db: Db, customerId: number, raw: unknown, today: string, current?: Asset) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};

  // Site: an Active site of this customer (or the asset's current site)
  const siteId = toId(i.siteId);
  let site: { id: number; status: string } | undefined;
  if (siteId && !Number.isNaN(siteId)) {
    [site] = await db
      .select({ id: sites.id, status: sites.status })
      .from(sites)
      .where(and(eq(sites.id, siteId), eq(sites.customerId, customerId), isNull(sites.deletedAt)))
      .limit(1);
  }
  if (!site) f.siteId = "Choose one of this customer's sites.";
  else if (site.status !== 'Active' && site.id !== current?.siteId) f.siteId = 'This site is Inactive. Choose an active site.';
  else if (current && site.id !== current.siteId && (await childCount(db, current.id)) > 0) {
    f.siteId = 'This asset has child assets on its site. Move or remove them first.';
  }

  const ok = await optionChecker(db);
  if (!ok('assetCategories', i.category, current?.category)) f.category = 'Choose a category from the list.';
  if (!ok('assetStatuses', i.status, current?.status)) f.status = 'Choose a status from the list.';

  const brand = i.brand.trim();
  const modelNo = i.modelNo.trim();
  const serialNo = i.serialNo.trim();
  const locationDetail = i.locationDetail.trim();
  const erpnextItemCode = i.erpnextItemCode.trim();
  const erpnextSo = i.erpnextSo.trim();
  const ipAddress = i.ipAddress.trim();

  if (!brand) f.brand = 'Brand is required.';
  else if (brand.length > 80) f.brand = 'Brand can be at most 80 characters.';
  if (!modelNo) f.modelNo = 'Model number is required.';
  else if (modelNo.length > 80) f.modelNo = 'Model number can be at most 80 characters.';
  if (serialNo.length > 80) f.serialNo = 'Serial number can be at most 80 characters.';
  if (locationDetail.length > 200) f.locationDetail = 'Location can be at most 200 characters.';
  if (erpnextItemCode.length > 140) f.erpnextItemCode = 'Item code can be at most 140 characters.';
  if (erpnextSo.length > 140) f.erpnextSo = 'Sales order can be at most 140 characters.';
  if (ipAddress && isIP(ipAddress) === 0) f.ipAddress = 'Enter a valid IP address, e.g. 192.168.1.64.';

  // Serial number: unique per brand, across all customers
  if (serialNo && brand && !f.serialNo && !f.brand) {
    const [dup] = await db
      .select({ code: assets.assetCode, siteName: sites.siteName, customerName: customers.customerName })
      .from(assets)
      .innerJoin(sites, eq(sites.id, assets.siteId))
      .innerJoin(customers, eq(customers.id, assets.customerId))
      .where(
        and(
          sql`lower(${assets.brand}) = lower(${brand})`,
          sql`lower(${assets.serialNo}) = lower(${serialNo})`,
          isNull(assets.deletedAt),
          current ? ne(assets.id, current.id) : sql`true`,
        ),
      )
      .limit(1);
    if (dup) f.serialNo = `This ${brand} serial number is already registered as ${dup.code} (${dup.customerName}, ${dup.siteName}).`;
  }

  // Dates
  const installedOn = parseDate(i.installedOn);
  const warrantyEnd = parseDate(i.warrantyEnd);
  if (installedOn === 'bad') f.installedOn = 'Enter a valid date.';
  else if (installedOn && installedOn > today) f.installedOn = 'Installation date cannot be in the future.';
  if (warrantyEnd === 'bad') f.warrantyEnd = 'Enter a valid date.';
  else if (warrantyEnd && installedOn && installedOn !== 'bad' && warrantyEnd < installedOn) {
    f.warrantyEnd = 'Warranty end cannot be before the installation date.';
  }

  // Parent: same site, not itself, not one of its own children
  const parentAssetId = toId(i.parentAssetId);
  if (parentAssetId !== null) {
    if (Number.isNaN(parentAssetId)) f.parentAssetId = 'Choose a parent asset from the list.';
    else if (current && parentAssetId === current.id) f.parentAssetId = 'An asset cannot be its own parent.';
    else {
      const [p] = await db
        .select({ id: assets.id, siteId: assets.siteId })
        .from(assets)
        .where(and(eq(assets.id, parentAssetId), eq(assets.customerId, customerId), isNull(assets.deletedAt)))
        .limit(1);
      if (!p) f.parentAssetId = 'Choose a parent asset from the list.';
      else if (site && p.siteId !== site.id) f.parentAssetId = 'The parent asset must be on the same site.';
      else if (current && (await isDescendant(db, parentAssetId, current.id))) {
        f.parentAssetId = 'The parent cannot be one of this asset’s own child assets.';
      }
    }
  }

  // AMC contract: must cover this site and category
  const amcId = toId(i.amcId);
  if (amcId !== null) {
    if (Number.isNaN(amcId)) f.amcId = 'Choose an AMC contract from the list.';
    else if (site && !f.siteId && !f.category) {
      const problem = await checkAmcForAsset(db, customerId, amcId, site.id, i.category, today, current?.amcId);
      if (problem) f.amcId = problem;
    }
  }

  if (Object.keys(f).length) throw invalid(f);

  return {
    siteId: site!.id,
    amcId,
    category: i.category as Asset['category'],
    erpnextItemCode,
    brand,
    modelNo,
    serialNo,
    locationDetail,
    parentAssetId,
    ipAddress,
    installedOn: installedOn as string | null,
    erpnextSo,
    warrantyEnd: warrantyEnd as string | null,
    status: i.status as Asset['status'],
  };
}

/** True if `candidate` sits somewhere below `ancestorId` in the parent chain. */
async function isDescendant(db: Db, candidate: number, ancestorId: number): Promise<boolean> {
  const result = await db.execute<{ found: boolean }>(sql`
    with recursive chain(id, parent_asset_id, depth) as (
      select id, parent_asset_id, 0 from assets where id = ${candidate}
      union all
      select a.id, a.parent_asset_id, c.depth + 1 from assets a join chain c on a.id = c.parent_asset_id where c.depth < 50
    )
    select exists(select 1 from chain where parent_asset_id = ${ancestorId}) as found`);
  return result.rows[0]?.found === true;
}

async function catchDuplicateSerial<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if ((err as { cause?: { constraint?: string } }).cause?.constraint === 'assets_serial_per_brand') {
      throw invalid({ serialNo: 'This serial number is already registered for this brand.' });
    }
    throw err;
  }
}

export async function createAsset(db: Db, customerId: number, raw: unknown, userId: number, today: string) {
  await getCustomer(db, customerId);
  const values = await validate(db, customerId, raw, today);
  return catchDuplicateSerial(async () => {
    const [row] = await db.insert(assets).values({ ...values, customerId, createdBy: userId, updatedBy: userId }).returning();
    return { ...row!, warrantyStatus: warrantyStatus(row!.warrantyEnd, today) };
  });
}

export async function updateAsset(db: Db, customerId: number, id: number, raw: unknown, userId: number, today: string) {
  const current = await getAsset(db, customerId, id);
  const values = await validate(db, customerId, raw, today, current);
  return catchDuplicateSerial(async () => {
    const [row] = await db
      .update(assets)
      .set({ ...values, updatedBy: userId, updatedAt: new Date() })
      .where(eq(assets.id, id))
      .returning();
    return { ...row!, warrantyStatus: warrantyStatus(row!.warrantyEnd, today) };
  });
}

/** Soft delete. Refused while child assets are linked to it. */
export async function removeAsset(db: Db, customerId: number, id: number, userId: number) {
  await getAsset(db, customerId, id);
  const n = await childCount(db, id);
  if (n > 0) {
    throw new HttpError(409, `${n} asset${n === 1 ? ' is' : 's are'} connected under this one. Change their parent or remove them first.`);
  }
  await db.update(assets).set({ deletedAt: new Date(), updatedBy: userId, updatedAt: new Date() }).where(eq(assets.id, id));
}

/** Number of (not removed) assets per site, for the customer page. */
export async function assetCountsBySite(db: Db, siteIds: number[]): Promise<Map<number, number>> {
  if (!siteIds.length) return new Map();
  const rows = await db
    .select({ siteId: assets.siteId, n: count() })
    .from(assets)
    .where(and(inArray(assets.siteId, siteIds), isNull(assets.deletedAt)))
    .groupBy(assets.siteId);
  return new Map(rows.map((r) => [r.siteId, r.n]));
}

/** Assets of one site, for choosing a parent asset. */
export async function assetsOfSite(db: Db, customerId: number, siteId: number) {
  return db
    .select({ id: assets.id, assetCode: assets.assetCode, category: assets.category, brand: assets.brand, modelNo: assets.modelNo, locationDetail: assets.locationDetail })
    .from(assets)
    .where(and(eq(assets.customerId, customerId), eq(assets.siteId, siteId), isNull(assets.deletedAt)))
    .orderBy(asc(assets.assetCode));
}
