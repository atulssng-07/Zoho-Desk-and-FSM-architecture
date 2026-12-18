/**
 * Floors of a site, and the Previous Work Order History shown while logging a work order.
 *
 * Floors: per site (unique name per site), managed by users with Write on Site; used / old floors are switched off,
 * not deleted, so past work orders keep them.
 *
 * History: earlier SAVED work orders at the chosen site, ranked by how closely they match what is being logged:
 *   with a floor:    1 Exact Match (floor + category + sub-category) · 2 Same Floor & Category · 3 Same Floor ·
 *                    4 Related Category (same category + sub-category on another floor / no floor)
 *   without a floor: 1 Exact Match (category + sub-category) · 2 Same Category · 3 Same Site
 * One SQL query returns the page, the counts and the per-row details (engineers, visits, latest service report,
 * materials): no per-row queries. Users with "own" Ticket read see (and count) only their own work orders.
 * Sites belong to one customer, so every record at a site is that customer's.
 *
 * Repeat complaint (rules in app_settings, Settings → Work Order history):
 *   "same problem" = same floor (if chosen) + category + sub-category (or category only, if exact sub-category is not
 *   required); a repeat = at least N such work orders (not cancelled; optionally only resolved ones) in the last D days.
 *   Recurring problem = at least 2N of them over the whole history. Reopened work orders are counted on their own.
 */
import { and, asc, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { appSettings, siteFloors, sites, tickets } from '../db/schema.js';
import { level, type Access } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// ---- Floors --------------------------------------------------------------------------------------------

async function siteOf(db: Db | Tx, customerId: number, siteId: number) {
  const [s] = await db.select({ id: sites.id }).from(sites).where(and(eq(sites.id, siteId), eq(sites.customerId, customerId), isNull(sites.deletedAt))).limit(1);
  if (!s) throw notFound('Site');
  return s;
}

export async function listFloors(db: Db, customerId: number, siteId: number) {
  await siteOf(db, customerId, siteId);
  return db
    .select({ id: siteFloors.id, name: siteFloors.name, sortOrder: siteFloors.sortOrder, isActive: siteFloors.isActive, workOrders: sql<number>`(select count(*)::int from tickets t where t.floor_id = ${siteFloors.id} and t.deleted_at is null)` })
    .from(siteFloors)
    .where(eq(siteFloors.siteId, siteId))
    .orderBy(asc(siteFloors.sortOrder), asc(siteFloors.name));
}

const floorSchema = z.object({ name: z.string().default(''), sortOrder: z.coerce.number().int().min(0).max(999).optional(), isActive: z.boolean().default(true) });
const cleanName = (s: string) => s.trim().replace(/\s+/g, ' ');

async function checkName(db: Db | Tx, siteId: number, name: string, ownId?: number) {
  if (name.length < 1 || name.length > 60) throw invalid({ name: 'Floor name must be 1 to 60 characters.' });
  const [dup] = await db.select({ id: siteFloors.id }).from(siteFloors).where(and(eq(siteFloors.siteId, siteId), sql`lower(${siteFloors.name}) = lower(${name})`, ownId ? ne(siteFloors.id, ownId) : sql`true`)).limit(1);
  if (dup) throw invalid({ name: `"${name}" already exists at this site.` });
}

export async function addFloor(db: Db, customerId: number, siteId: number, raw: unknown, userId: number) {
  await siteOf(db, customerId, siteId);
  const p = floorSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ name: 'Enter the floor name.' });
  const name = cleanName(p.data.name);
  await checkName(db, siteId, name);
  const [{ next } = { next: 0 }] = await db.select({ next: sql<number>`coalesce(max(${siteFloors.sortOrder}), -1)::int + 1` }).from(siteFloors).where(eq(siteFloors.siteId, siteId));
  const [f] = await db.insert(siteFloors).values({ siteId, name, sortOrder: p.data.sortOrder ?? next, createdBy: userId }).returning();
  return f!;
}

export async function updateFloor(db: Db, customerId: number, siteId: number, floorId: number, raw: unknown) {
  await siteOf(db, customerId, siteId);
  const [cur] = await db.select().from(siteFloors).where(and(eq(siteFloors.id, floorId), eq(siteFloors.siteId, siteId))).limit(1);
  if (!cur) throw notFound('Floor');
  const p = z.object({ name: z.string().optional(), sortOrder: z.coerce.number().int().min(0).max(999).optional(), isActive: z.boolean().optional() }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ name: 'Check the floor.' });
  const name = p.data.name !== undefined ? cleanName(p.data.name) : cur.name;
  await checkName(db, siteId, name, floorId);
  const [f] = await db
    .update(siteFloors)
    .set({ name, sortOrder: p.data.sortOrder ?? cur.sortOrder, isActive: p.data.isActive ?? cur.isActive, updatedAt: new Date() })
    .where(eq(siteFloors.id, floorId))
    .returning();
  return f!;
}

/** Delete only a floor no work order uses; otherwise switch it off (history keeps it). */
export async function deleteFloor(db: Db, customerId: number, siteId: number, floorId: number) {
  await siteOf(db, customerId, siteId);
  const [cur] = await db.select().from(siteFloors).where(and(eq(siteFloors.id, floorId), eq(siteFloors.siteId, siteId))).limit(1);
  if (!cur) throw notFound('Floor');
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(tickets).where(eq(tickets.floorId, floorId));
  if (n > 0) throw new HttpError(409, `${cur.name} is used on ${n} work order${n === 1 ? '' : 's'}. Switch it off instead, so their history keeps it.`);
  await db.delete(siteFloors).where(eq(siteFloors.id, floorId));
}

/** For work order validation: the floor must belong to the site and be active (or be the one already saved). */
export async function checkFloor(db: Db | Tx, siteId: number | null, floorId: number | null, currentFloorId?: number | null): Promise<string | null> {
  if (!floorId) return null;
  const [f] = await db.select().from(siteFloors).where(eq(siteFloors.id, floorId)).limit(1);
  if (!f || f.siteId !== siteId) return 'Choose a floor of this site.';
  if (!f.isActive && f.id !== currentFloorId) return `${f.name} is switched off for this site.`;
  return null;
}

// ---- Repeat complaint rules -----------------------------------------------------------------------------

export const REPEAT_KEYS = ['repeat_min_count', 'repeat_days', 'repeat_exact_sub', 'repeat_resolved_only', 'repeat_reopen_separate'] as const;
export type RepeatRules = { minCount: number; days: number; exactSub: boolean; resolvedOnly: boolean; reopenSeparate: boolean };

export async function repeatRules(db: Db | Tx): Promise<RepeatRules> {
  const rows = await db.select().from(appSettings).where(sql`${appSettings.key} in ${REPEAT_KEYS}`);
  const v = (k: string, d: string) => rows.find((r) => r.key === k)?.value ?? d;
  return {
    minCount: Math.max(1, Number(v('repeat_min_count', '2')) || 2),
    days: Math.max(1, Number(v('repeat_days', '90')) || 90),
    exactSub: v('repeat_exact_sub', 'true') === 'true',
    resolvedOnly: v('repeat_resolved_only', 'false') === 'true',
    reopenSeparate: v('repeat_reopen_separate', 'true') === 'true',
  };
}

const rulesSchema = z.object({ minCount: z.coerce.number().int().min(1).max(50), days: z.coerce.number().int().min(1).max(3650), exactSub: z.boolean(), resolvedOnly: z.boolean(), reopenSeparate: z.boolean() });
export async function saveRepeatRules(db: Db, raw: unknown) {
  const p = rulesSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ minCount: 'At least 1 work order', days: '1 to 3650 days' });
  const r = p.data;
  const pairs: [string, string][] = [
    ['repeat_min_count', String(r.minCount)],
    ['repeat_days', String(r.days)],
    ['repeat_exact_sub', String(r.exactSub)],
    ['repeat_resolved_only', String(r.resolvedOnly)],
    ['repeat_reopen_separate', String(r.reopenSeparate)],
  ];
  for (const [key, value] of pairs) await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
  return repeatRules(db);
}

// ---- History ------------------------------------------------------------------------------------------

const optId = z.preprocess((v) => (v === '' || v === undefined || v === null ? undefined : v), z.coerce.number().int().positive().optional());
const historySchema = z.object({
  customerId: optId,
  siteId: optId,
  floorId: optId,
  categoryId: optId,
  subcategoryId: optId,
  excludeId: optId, // the work order being edited
  limit: z.coerce.number().int().min(1).max(50).default(10),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export const MATCH_LABELS = { 1: 'Exact Match', 2: 'Same Floor & Category', 3: 'Same Floor', 4: 'Related Category' } as const;
const NO_FLOOR_LABELS = { 1: 'Exact Match', 2: 'Same Category', 3: 'Same Site' } as const;
const OPEN = sql.raw(`('New','Acknowledged','In Progress','Visit Required','On Hold: Customer','On Hold: Material')`);
const DONE = sql.raw(`('Resolved','Closed')`);

export async function workOrderHistory(db: Db, raw: unknown, viewer: { userId: number; access: Access }, today: string, timezone = 'Asia/Kolkata') {
  const p = historySchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ filters: 'Check the filters.' });
  const q = p.data;
  const readLevel = viewer.access.isAdmin ? 'all' : level(viewer.access, 'Ticket', 'read');
  if (!readLevel) throw new HttpError(403, 'Not permitted: Read on Work Order.');
  if (!q.siteId) return { ready: false as const, message: 'Select a Site and Floor to view previous service history.' };
  const [site] = await db.select({ id: sites.id, customerId: sites.customerId, name: sites.siteName }).from(sites).where(eq(sites.id, q.siteId)).limit(1);
  if (!site) throw notFound('Site');
  if (q.customerId && site.customerId !== q.customerId) throw invalid({ siteId: 'This site belongs to another customer.' });
  if (q.floorId) {
    const [f] = await db.select({ siteId: siteFloors.siteId }).from(siteFloors).where(eq(siteFloors.id, q.floorId)).limit(1);
    if (!f || f.siteId !== q.siteId) throw invalid({ floorId: 'This floor is not at the chosen site.' });
  }
  const rules = await repeatRules(db);
  const F = q.floorId ?? null;
  const C = q.categoryId ?? null;
  const S = q.subcategoryId ?? null;
  const sameFloor = F ? sql`t.floor_id = ${F}` : sql`false`;
  const sameCat = C ? sql`t.category_id = ${C}` : sql`false`;
  const sameSub = S ? sql`t.subcategory_id = ${S}` : sql`false`;
  // Match rank (null = not shown)
  const rank = F
    ? sql`case
        when ${sameFloor} and ${sameCat} and ${sameSub} then 1
        when ${sameFloor} and ${sameCat} then 2
        when ${sameFloor} then 3
        when ${sameCat} and ${S ? sameSub : sql`true`} then 4
      end`
    : sql`case
        when ${sameCat} and ${sameSub} then 1
        when ${sameCat} then 2
        else 3
      end`;
  // "Same problem" for the repeat check
  const problem = C ? sql`${sameCat} and ${rules.exactSub && S ? sameSub : sql`true`}${F ? sql` and ${sameFloor}` : sql``}` : sql`false`;
  const scope: SQL = readLevel === 'own' ? sql`(t.agent_id = ${viewer.userId} or t.created_by = ${viewer.userId})` : sql`true`;
  const exclude = q.excludeId ? sql`t.id <> ${q.excludeId}` : sql`true`;
  const since = sql`(${today}::date - ${rules.days}::int)`;

  const result = await db.execute(sql`
    with m as (
      select t.id, ${rank} as rank, (${problem}) as problem, t.status, t.reopen_count, t.created_at
      from tickets t
      where t.site_id = ${q.siteId} and t.deleted_at is null and ${scope} and ${exclude}
    ), shown as (select * from m where rank is not null)
    select
      (select count(*)::int from shown) as total,
      (select count(*)::int from shown where rank = 1) as exact,
      (select count(*)::int from shown where status in ${DONE}) as resolved,
      (select count(*)::int from shown where status in ${OPEN}) as open,
      (select count(*)::int from shown where status = 'Cancelled') as cancelled,
      (select count(*)::int from m where problem and status <> 'Cancelled' ${rules.resolvedOnly ? sql`and status in ${DONE}` : sql``} and (created_at at time zone ${timezone})::date >= ${since}) as repeat_in_period,
      (select count(*)::int from m where problem and status <> 'Cancelled' ${rules.resolvedOnly ? sql`and status in ${DONE}` : sql``}) as repeat_all,
      (select count(*)::int from m where problem and reopen_count > 0) as reopened,
      (select coalesce(json_agg(json_build_object('id', o.id, 'no', o.ticket_no, 'subject', o.subject, 'status', o.status) order by o.created_at desc), '[]'::json)
         from m join tickets o on o.id = m.id where m.problem and m.status in ${OPEN}) as open_same,
      (select json_build_object('id', r.id, 'no', r.ticket_no, 'date', r.resolved_at, 'notes', r.resolution_notes, 'type', r.resolution_type)
         from m join tickets r on r.id = m.id where m.problem and m.status in ${DONE} order by r.resolved_at desc nulls last limit 1) as last_fix
  `);
  const sum = (result.rows[0] ?? {}) as Record<string, unknown>;

  const rows = await db.execute(sql`
    with shown as (
      select t.id, ${rank} as rank from tickets t
      where t.site_id = ${q.siteId} and t.deleted_at is null and ${scope} and ${exclude}
    )
    select t.id, t.ticket_no as "no", t.subject, t.status, t.coverage, t.reopen_count as "reopenCount",
      t.created_at as "createdAt", t.resolved_at as "resolvedAt", t.resolution_type as "resolutionType", t.resolution_notes as "resolutionNotes",
      t.description, s.rank,
      c.customer_name as "customerName", si.site_name as "siteName", fl.name as "floorName",
      cat.category_name as "categoryName", sub.category_name as "subcategoryName",
      (select string_agg(distinct e.engineer_name, ', ') from service_calls sc join call_engineers ce on ce.call_id = sc.id join engineers e on e.id = ce.engineer_id
         where sc.ticket_id = t.id and sc.deleted_at is null and sc.status <> 'Cancelled') as engineers,
      (select count(*)::int from service_calls sc where sc.ticket_id = t.id and sc.deleted_at is null and sc.status <> 'Cancelled') as visits,
      (select max(sc.scheduled_date) from service_calls sc where sc.ticket_id = t.id and sc.deleted_at is null and sc.status <> 'Cancelled') as "lastVisitDate",
      (select json_build_object('id', r.id, 'no', r.report_no, 'status', r.status, 'diagnosis', r.diagnosis, 'workPerformed', r.work_performed,
                                'recommendations', r.recommendations, 'equipmentStatus', r.equipment_status,
                                'materials', (select string_agg(mt.item_name || case when mt.qty <> 1 then ' × ' || trim(trailing '.' from trim(trailing '0' from mt.qty::text)) else '' end, ', ' order by mt.sort_order) from service_report_materials mt where mt.report_id = r.id))
         from service_reports r where r.ticket_id = t.id and r.deleted_at is null and r.status <> 'Draft'
         order by (r.status = 'Verified') desc, r.submitted_at desc nulls last limit 1) as report
    from shown s
    join tickets t on t.id = s.id
    join customers c on c.id = t.customer_id
    join sites si on si.id = t.site_id
    left join site_floors fl on fl.id = t.floor_id
    join ticket_categories cat on cat.id = t.category_id
    left join ticket_categories sub on sub.id = t.subcategory_id
    where s.rank is not null
    order by s.rank, t.created_at desc
    limit ${q.limit} offset ${q.offset}
  `);
  const labels = (F ? MATCH_LABELS : NO_FLOOR_LABELS) as Record<number, string>;
  const n = (k: string) => Number(sum[k] ?? 0);
  const inPeriod = n('repeat_in_period');
  const repeat = !!C && inPeriod >= rules.minCount;
  const items = (rows.rows as Record<string, unknown>[]).map((r) => ({
    ...r,
    id: Number(r.id),
    rank: Number(r.rank),
    match: labels[Number(r.rank)] ?? 'Same Site',
    isOpen: ['New', 'Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material'].includes(String(r.status)),
  }));
  return {
    ready: true as const,
    site: { id: site.id, name: site.name },
    withFloor: !!F,
    scope: readLevel,
    rules,
    summary: { total: n('total'), exact: n('exact'), resolved: n('resolved'), open: n('open'), cancelled: n('cancelled') },
    repeat: {
      // Repeat complaint: enough "same problem" work orders in the period
      isRepeat: repeat,
      inPeriod,
      allTime: n('repeat_all'),
      recurring: repeat && n('repeat_all') >= rules.minCount * 2,
      reopened: rules.reopenSeparate ? n('reopened') : null,
      lastFix: (sum.last_fix as Record<string, unknown> | null) ?? null,
      message: !C ? 'Choose the category to check for repeat complaints.' : repeat ? 'Repeated Complaint: Similar issues have been reported previously at this location.' : inPeriod ? `${inPeriod} similar work order${inPeriod === 1 ? '' : 's'} in the last ${rules.days} days (repeat from ${rules.minCount}).` : `No similar work order in the last ${rules.days} days.`,
    },
    openSimilar: (sum.open_same as { id: number; no: string; subject: string; status: string }[]) ?? [],
    items,
    page: { limit: q.limit, offset: q.offset, total: n('total') },
  };
}
