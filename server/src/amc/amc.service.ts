/**
 * 1.5 AMC Contract, always inside its customer.
 *
 * Status (worked out, never typed):
 *   Draft     – being prepared, not in force; the only kind that can be removed
 *   Upcoming  – starts in the future
 *   Active    – in force
 *   Expiring  – in force, ends within "renewal alert" days
 *   Expired   – end date has passed
 *   Renewed   – a renewal contract has been made active
 *
 * Rules:
 *  - number AMC-<year>-001, restarting each year, never reused
 *  - sites must be this customer's sites; at least one site and one category
 *  - end date on or after start date, at most 5 years long
 *  - "Labour only" contracts cannot cover parts
 *  - two non-draft contracts may not cover the same site + category for
 *    overlapping dates
 *  - a non-draft contract cannot go back to Draft
 *  - removing sites/categories is refused while linked assets need them
 *  - Renew = a Draft copy starting the day after this one ends; when that
 *    copy is made active, this one becomes Renewed and its assets move over
 */
import { checkPolicyForAmc } from '../sla/sla.service.js';
import { and, asc, count, desc, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import {
  AMC_CONTRACT_TYPES,
  ASSET_CATEGORIES,
  amcContractSites,
  amcContracts,
  assets,
  docCounters,
  sites,
  type AmcContract,
} from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { getCustomer } from '../customers/customers.service.js';
import { optionChecker } from '../options/options.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Postgres array literals from values that were already checked
// (whole-number ids; categories from the fixed list).
const idArray = (ids: number[]) => sql.raw(`array[${ids.map((n) => Math.trunc(Number(n))).join(',')}]::bigint[]`);
const textArray = (values: string[]) => sql.raw(`array[${values.map((v) => `'${v.replace(/'/g, "''")}'`).join(',')}]::text[]`);

export type AmcStatus = 'Draft' | 'Upcoming' | 'Active' | 'Expiring' | 'Expired' | 'Renewed';

const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const addDays = (isoDate: string, days: number) => new Date(Date.parse(isoDate) + days * DAY).toISOString().slice(0, 10);

export function amcStatus(c: Pick<AmcContract, 'isDraft' | 'renewedById' | 'startDate' | 'endDate' | 'renewalAlertDays'>, today: string): AmcStatus {
  if (c.isDraft) return 'Draft';
  if (c.renewedById) return 'Renewed';
  if (today < c.startDate) return 'Upcoming';
  if (today > c.endDate) return 'Expired';
  return daysBetween(today, c.endDate) <= c.renewalAlertDays ? 'Expiring' : 'Active';
}

/** Days until the end date (0 once expired). */
export const daysLeft = (endDate: string, today: string) => Math.max(0, daysBetween(today, endDate));

const decorate = <T extends AmcContract>(c: T, today: string) => ({
  ...c,
  status: amcStatus(c, today),
  daysLeft: daysLeft(c.endDate, today),
});

// ---- Reading ---------------------------------------------------------------

export async function getContract(db: Db | Tx, customerId: number, id: number): Promise<AmcContract> {
  const [row] = await db
    .select()
    .from(amcContracts)
    .where(and(eq(amcContracts.id, id), eq(amcContracts.customerId, customerId), isNull(amcContracts.deletedAt)))
    .limit(1);
  if (!row) throw notFound('AMC contract');
  return row;
}

async function siteIdsOf(db: Db | Tx, contractId: number): Promise<number[]> {
  const rows = await db.select({ siteId: amcContractSites.siteId }).from(amcContractSites).where(eq(amcContractSites.contractId, contractId));
  return rows.map((r) => r.siteId);
}

async function contractNo(db: Db, id: number | null): Promise<string | null> {
  if (!id) return null;
  const [row] = await db.select({ contractNo: amcContracts.contractNo }).from(amcContracts).where(eq(amcContracts.id, id));
  return row?.contractNo ?? null;
}

/** A customer's contracts, newest end date first, with status and counts. */
export async function listContracts(db: Db, customerId: number, today: string) {
  const rows = await db
    .select({
      contract: amcContracts,
      siteNames: sql<string[]>`coalesce((select array_agg(s.site_name order by s.site_name) from amc_contract_sites cs join sites s on s.id = cs.site_id where cs.contract_id = "amc_contracts"."id"), '{}')`,
      assetsCount: sql<number>`(select count(*)::int from assets a where a.amc_id = "amc_contracts"."id" and a.deleted_at is null)`,
      slaPolicyName: sql<string | null>`(select p.policy_name from sla_policies p where p.id = "amc_contracts"."sla_policy_id")`,
    })
    .from(amcContracts)
    .where(and(eq(amcContracts.customerId, customerId), isNull(amcContracts.deletedAt)))
    .orderBy(desc(amcContracts.endDate), desc(amcContracts.id));
  return rows.map((r) => ({ ...decorate(r.contract, today), siteNames: r.siteNames, assetsCount: r.assetsCount, slaPolicyName: r.slaPolicyName }));
}

export async function getContractDetail(db: Db, customerId: number, id: number, today: string) {
  const c = await getContract(db, customerId, id);
  const coveredSites = await db
    .select({ id: sites.id, siteCode: sites.siteCode, siteName: sites.siteName, status: sites.status })
    .from(amcContractSites)
    .innerJoin(sites, eq(sites.id, amcContractSites.siteId))
    .where(eq(amcContractSites.contractId, id))
    .orderBy(asc(sites.siteName));
  const coveredAssets = await db
    .select({
      id: assets.id, assetCode: assets.assetCode, category: assets.category, brand: assets.brand, modelNo: assets.modelNo,
      serialNo: assets.serialNo, status: assets.status, siteName: sites.siteName,
    })
    .from(assets)
    .innerJoin(sites, eq(sites.id, assets.siteId))
    .where(and(eq(assets.amcId, id), isNull(assets.deletedAt)))
    .orderBy(asc(sites.siteName), asc(assets.assetCode));
  return {
    ...decorate(c, today),
    siteIds: coveredSites.map((s) => s.id),
    sites: coveredSites,
    assets: coveredAssets,
    renewedFromNo: await contractNo(db, c.renewedFromId),
    renewedByNo: await contractNo(db, c.renewedById),
  };
}

// ---- Screen input ----------------------------------------------------------

const num = z.union([z.number(), z.string()]).optional();
const inputSchema = z.object({
  contractType: z.string().default(''),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  contractValue: num,
  categories: z.array(z.string()).default([]),
  siteIds: z.array(z.union([z.number(), z.string()])).default([]),
  pmVisitsPerYear: num,
  partsCovered: z.boolean().default(false),
  erpnextSo: z.string().default(''),
  renewalAlertDays: num,
  notes: z.string().default(''),
  isDraft: z.boolean().default(true),
  slaPolicyId: z.union([z.number(), z.string()]).nullable().optional(),
});

const toNumber = (v: unknown): number | null => {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

const isRealDate = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

type CleanInput = {
  contractType: AmcContract['contractType'];
  startDate: string;
  endDate: string;
  contractValue: number;
  categories: string[];
  siteIds: number[];
  pmVisitsPerYear: number;
  partsCovered: boolean;
  erpnextSo: string;
  renewalAlertDays: number;
  notes: string;
  isDraft: boolean;
  slaPolicyId: number | null;
};

async function validate(db: Db, customerId: number, raw: unknown, current?: AmcContract): Promise<CleanInput> {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};

  const ok = await optionChecker(db);
  if (!ok('amcContractTypes', i.contractType, current?.contractType)) f.contractType = 'Choose a contract type.';

  const startOk = isRealDate(i.startDate);
  const endOk = isRealDate(i.endDate);
  if (!startOk) f.startDate = 'Enter the start date.';
  if (!endOk) f.endDate = 'Enter the end date.';
  if (startOk && endOk) {
    if (i.endDate < i.startDate) f.endDate = 'End date must be on or after the start date.';
    else if (daysBetween(i.startDate, i.endDate) > 5 * 366) f.endDate = 'A contract can be at most 5 years long.';
  }

  const value = toNumber(i.contractValue);
  if (value === null || Number.isNaN(value) || value < 0 || value > 1e11) f.contractValue = 'Enter the contract value in rupees (0 or more).';
  else if (Math.round(value * 100) !== value * 100) f.contractValue = 'Use at most 2 decimal places.';

  const pm = toNumber(i.pmVisitsPerYear);
  if (pm === null || Number.isNaN(pm) || !Number.isInteger(pm) || pm < 0 || pm > 52) f.pmVisitsPerYear = 'Enter a whole number from 0 to 52.';

  const alert = toNumber(i.renewalAlertDays) ?? 30;
  if (Number.isNaN(alert) || !Number.isInteger(alert) || alert < 0 || alert > 365) f.renewalAlertDays = 'Enter a whole number of days from 0 to 365.';

  const categories = [...new Set(i.categories)];
  if (!categories.length) f.categories = 'Tick at least one category.';
  else if (categories.some((c) => !ok('assetCategories', c, current?.categories.includes(c) ? c : null))) f.categories = 'Choose categories from the list.';

  if (i.contractType === 'Labour only' && i.partsCovered) f.partsCovered = 'A Labour only contract cannot cover parts.';

  const erpnextSo = i.erpnextSo.trim();
  const notes = i.notes.trim();
  if (erpnextSo.length > 140) f.erpnextSo = 'Sales order can be at most 140 characters.';
  if (notes.length > 2000) f.notes = 'Notes can be at most 2000 characters.';

  if (current && !current.isDraft && i.isDraft) f.isDraft = 'A contract that is in force cannot go back to Draft.';

  // Sites: this customer's; new choices must be Active
  const siteIds = [...new Set(i.siteIds.map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  const currentSites = current ? await siteIdsOf(db, current.id) : [];
  if (!siteIds.length) f.siteIds = 'Tick at least one site.';
  else {
    const found = await db
      .select({ id: sites.id, status: sites.status })
      .from(sites)
      .where(and(inArray(sites.id, siteIds), eq(sites.customerId, customerId), isNull(sites.deletedAt)));
    if (found.length !== siteIds.length) f.siteIds = "Choose this customer's sites only.";
    else if (found.some((s) => s.status !== 'Active' && !currentSites.includes(s.id))) f.siteIds = 'An Inactive site cannot be added.';
  }

  // Linked assets must stay covered
  if (current && !f.siteIds && !f.categories) {
    const [{ n } = { n: 0 }] = await db
      .select({ n: count() })
      .from(assets)
      .where(
        and(
          eq(assets.amcId, current.id),
          isNull(assets.deletedAt),
          sql`(${assets.siteId} <> all(${idArray(siteIds)}) or ${assets.category} <> all(${textArray(categories)}))`,
        ),
      );
    if (n > 0) f.siteIds = `${n} linked asset${n === 1 ? ' is' : 's are'} at a site or in a category you removed. Unlink ${n === 1 ? 'it' : 'them'} first.`;
  }

  // No double cover: same site + category, overlapping dates, both in force
  if (!i.isDraft && !Object.keys(f).length) {
    const clash = await db.execute<{ contract_no: string }>(sql`
      select c.contract_no from amc_contracts c
      where c.customer_id = ${customerId} and c.deleted_at is null and not c.is_draft
        and c.id <> ${current?.id ?? 0}
        and c.start_date <= ${i.endDate}::date and c.end_date >= ${i.startDate}::date
        and c.categories && ${textArray(categories)}
        and exists (select 1 from amc_contract_sites cs where cs.contract_id = c.id and cs.site_id = any(${idArray(siteIds)}))
      limit 1`);
    const other = clash.rows[0];
    if (other) f.startDate = `These dates overlap ${other.contract_no}, which already covers one of these sites and categories.`;
  }

  // SLA policy for tickets under this contract (blank = the default policy)
  const slaPolicyId = toNumber(i.slaPolicyId);
  if (slaPolicyId !== null) {
    const problem = Number.isInteger(slaPolicyId) ? await checkPolicyForAmc(db, slaPolicyId, current?.slaPolicyId) : 'Choose an SLA policy from the list.';
    if (problem) f.slaPolicyId = problem;
  }

  if (Object.keys(f).length) throw invalid(f);

  return {
    slaPolicyId,
    contractType: i.contractType as AmcContract['contractType'],
    startDate: i.startDate,
    endDate: i.endDate,
    contractValue: value!,
    categories,
    siteIds,
    pmVisitsPerYear: pm!,
    partsCovered: i.partsCovered,
    erpnextSo,
    renewalAlertDays: alert,
    notes,
    isDraft: i.isDraft,
  };
}

/** Next AMC-<year>-### number, safe when two people save at once. */
async function nextContractNo(tx: Tx, today: string): Promise<string> {
  const key = `AMC-${today.slice(0, 4)}`;
  const [row] = await tx
    .insert(docCounters)
    .values({ key, last: 1 })
    .onConflictDoUpdate({ target: docCounters.key, set: { last: sql`${docCounters.last} + 1` } })
    .returning({ last: docCounters.last });
  return `${key}-${String(row!.last).padStart(3, '0')}`;
}

async function setSites(tx: Tx, contractId: number, siteIds: number[]) {
  await tx.delete(amcContractSites).where(eq(amcContractSites.contractId, contractId));
  await tx.insert(amcContractSites).values(siteIds.map((siteId) => ({ contractId, siteId })));
}

/** When a renewal becomes active: mark the old contract Renewed and move its assets. */
async function completeRenewal(tx: Tx, renewal: AmcContract) {
  if (!renewal.renewedFromId) return;
  await tx.update(amcContracts).set({ renewedById: renewal.id, updatedAt: new Date() }).where(eq(amcContracts.id, renewal.renewedFromId));
  const siteIds = await siteIdsOf(tx, renewal.id);
  if (siteIds.length) {
    await tx
      .update(assets)
      .set({ amcId: renewal.id, updatedAt: new Date() })
      .where(
        and(
          eq(assets.amcId, renewal.renewedFromId),
          inArray(assets.siteId, siteIds),
          inArray(assets.category, renewal.categories as Array<(typeof ASSET_CATEGORIES)[number]>),
        ),
      );
  }
}

// ---- Writing ---------------------------------------------------------------

export async function createContract(db: Db, customerId: number, raw: unknown, userId: number, today: string) {
  await getCustomer(db, customerId);
  const { siteIds, ...values } = await validate(db, customerId, raw);
  const row = await db.transaction(async (tx) => {
    const [c] = await tx
      .insert(amcContracts)
      .values({ ...values, contractNo: await nextContractNo(tx, today), customerId, createdBy: userId, updatedBy: userId })
      .returning();
    await setSites(tx, c!.id, siteIds);
    return c!;
  });
  return decorate(row, today);
}

export async function updateContract(db: Db, customerId: number, id: number, raw: unknown, userId: number, today: string) {
  const current = await getContract(db, customerId, id);
  const { siteIds, ...values } = await validate(db, customerId, raw, current);
  const row = await db.transaction(async (tx) => {
    const [c] = await tx
      .update(amcContracts)
      .set({ ...values, updatedBy: userId, updatedAt: new Date() })
      .where(eq(amcContracts.id, id))
      .returning();
    await setSites(tx, id, siteIds);
    if (current.isDraft && !c!.isDraft) await completeRenewal(tx, c!);
    return c!;
  });
  return decorate(row, today);
}

/** Only Draft contracts can be removed (soft delete). */
export async function removeContract(db: Db, customerId: number, id: number, userId: number) {
  const c = await getContract(db, customerId, id);
  if (!c.isDraft) throw new HttpError(409, 'Only Draft contracts can be removed. A contract that was in force stays on record.');
  await db.update(amcContracts).set({ deletedAt: new Date(), updatedBy: userId, updatedAt: new Date() }).where(eq(amcContracts.id, id));
}

/** Make a Draft renewal: same cover, starting the day after this contract ends. */
export async function renewContract(db: Db, customerId: number, id: number, userId: number, today: string) {
  const c = await getContract(db, customerId, id);
  if (c.isDraft) throw new HttpError(409, 'A Draft contract cannot be renewed. Make it active first.');
  if (c.renewedById) throw new HttpError(409, `This contract has already been renewed as ${await contractNo(db, c.renewedById)}.`);
  const [existing] = await db
    .select({ contractNo: amcContracts.contractNo })
    .from(amcContracts)
    .where(and(eq(amcContracts.renewedFromId, id), isNull(amcContracts.deletedAt)))
    .limit(1);
  if (existing) throw new HttpError(409, `A renewal draft already exists: ${existing.contractNo}.`);

  const siteIds = await siteIdsOf(db, id);
  const startDate = addDays(c.endDate, 1);
  const endDate = addDays(startDate, daysBetween(c.startDate, c.endDate));
  const row = await db.transaction(async (tx) => {
    const [n] = await tx
      .insert(amcContracts)
      .values({
        contractNo: await nextContractNo(tx, today),
        customerId,
        contractType: c.contractType,
        startDate,
        endDate,
        contractValue: c.contractValue,
        categories: c.categories,
        pmVisitsPerYear: c.pmVisitsPerYear,
        partsCovered: c.partsCovered,
        slaPolicyId: c.slaPolicyId,
        renewalAlertDays: c.renewalAlertDays,
        notes: '',
        isDraft: true,
        renewedFromId: id,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
    await setSites(tx, n!.id, siteIds);
    return n!;
  });
  return decorate(row, today);
}

/** Link every matching asset that has no AMC yet (covered site + category, still in use). */
export async function linkMatchingAssets(db: Db, customerId: number, id: number, userId: number, today: string) {
  const c = await getContract(db, customerId, id);
  const status = amcStatus(c, today);
  if (status === 'Draft' || status === 'Expired' || status === 'Renewed') {
    throw new HttpError(409, `Assets can only be linked to a contract that is in force (this one is ${status}).`);
  }
  const siteIds = await siteIdsOf(db, id);
  const linked = await db
    .update(assets)
    .set({ amcId: id, updatedBy: userId, updatedAt: new Date() })
    .where(
      and(
        eq(assets.customerId, customerId),
        inArray(assets.siteId, siteIds),
        inArray(assets.category, c.categories as Array<(typeof ASSET_CATEGORIES)[number]>),
        isNull(assets.amcId),
        isNull(assets.deletedAt),
        notInArray(assets.status, ['Scrapped', 'Replaced']),
      ),
    )
    .returning({ id: assets.id });
  return { linked: linked.length };
}

/**
 * Check an AMC chosen on an asset: same customer, covers the asset's site
 * and category, and in force. The asset may keep its current AMC even after
 * that contract expires.
 */
export async function checkAmcForAsset(
  db: Db,
  customerId: number,
  amcId: number | null,
  siteId: number,
  category: string,
  today: string,
  currentAmcId?: number | null,
): Promise<string | null> {
  if (!amcId) return null;
  const [c] = await db
    .select()
    .from(amcContracts)
    .where(and(eq(amcContracts.id, amcId), eq(amcContracts.customerId, customerId), isNull(amcContracts.deletedAt)))
    .limit(1);
  if (!c) return "Choose one of this customer's AMC contracts.";
  const status = amcStatus(c, today);
  if (amcId !== currentAmcId && (status === 'Draft' || status === 'Expired' || status === 'Renewed')) {
    return `${c.contractNo} is ${status}. Choose a contract that is in force.`;
  }
  const [covered] = await db
    .select({ siteId: amcContractSites.siteId })
    .from(amcContractSites)
    .where(and(eq(amcContractSites.contractId, amcId), eq(amcContractSites.siteId, siteId)));
  if (!covered) return `${c.contractNo} does not cover this asset's site.`;
  if (!c.categories.includes(category)) return `${c.contractNo} does not cover the ${category} category.`;
  return null;
}

/** Contracts an asset at this site/category could be linked to. */
export async function contractsForAsset(db: Db, customerId: number, today: string) {
  const rows = await db
    .select({ contract: amcContracts, siteIds: sql<number[]>`coalesce((select array_agg(cs.site_id) from amc_contract_sites cs where cs.contract_id = "amc_contracts"."id"), '{}')` })
    .from(amcContracts)
    .where(and(eq(amcContracts.customerId, customerId), isNull(amcContracts.deletedAt), ne(amcContracts.isDraft, true)))
    .orderBy(desc(amcContracts.endDate));
  return rows.map((r) => ({
    id: r.contract.id,
    contractNo: r.contract.contractNo,
    status: amcStatus(r.contract, today),
    startDate: r.contract.startDate,
    endDate: r.contract.endDate,
    categories: r.contract.categories,
    siteIds: r.siteIds.map(Number),
  }));
}
