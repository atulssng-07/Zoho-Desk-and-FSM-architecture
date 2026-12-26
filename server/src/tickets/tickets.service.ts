import { matchesTicketNumber } from '../tickets/number-search.js';
import { checkFloor } from './history.service.js';
import { checkSerialForCustomer, type SerialCheck, type SerialDeps } from '../serials/serials.service.js';
import type { SerialSnapshot } from '../db/schema.js';
/**
 * 1.9 Ticket and 1.11 Ticket Activity (timeline).
 *
 * The rules come from "Phase 1 workflow rules" in the spec:
 *  - number WO-YYMM-#### (serial restarts each month; legacy TKT- numbers remain searchable)
 *  - site, contact and assets must belong to the customer; assets to the site
 *  - sub-category must be a child of the category
 *  - coverage: asset in warranty -> Warranty; else an AMC in force at the site
 *    covering the category -> AMC; else Chargeable (Visit charge / Quoted + Service Charge).
 *    An override needs a reason, written to the timeline.
 *  - SLA policy from the AMC, else the default; due times from the creation time,
 *    in office hours (or 24x7), skipping holidays. Changing priority recalculates them.
 *  - the clock pauses only in "On Hold: Customer"
 *  - duplicate warning: open ticket at the same site and category in the last 48 hours
 *  - status moves follow the allowed list; Resolved needs resolution type and notes;
 *    Closed needs feedback; reopen within 7 days of closing; Cancel needs a reason
 */
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { autoGenerate } from '../feedback/portal.service.js';
import { checkProject } from '../projects/projects.service.js';
import { siteFloors,
  ACTIVITY_TYPES,
  amcContractSites,
  amcContracts,
  assets,
  CHARGE_TYPES,
  contacts,
  COVERAGES,
  customers,
  PRIORITIES,
  RESOLUTION_TYPES,
  sites,
  slaPolicies,
  slaPolicyRules,
  serviceCalls,
  ticketActivities,
  ticketAssets,
  ticketEngineerRatings,
  runoCallFollowUps,
  runoCallLogs,
  runoUserMappings,
  ticketCategories,
  tickets,
  TICKET_SOURCES,
  TICKET_STATUSES,
  users,
  type ChargeType,
  type Coverage,
  type Priority,
  type SlaRule,
  type SlaStatus,
  type Ticket,
  type TicketStatus,
} from '../db/schema.js';
import { actionForMove, ACTION_LABELS, can, canOnTicket, canWorkOnTicket, ticketScope, type Access } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isValidMobile, normalizePhone } from '../lib/phone.js';
import { addSlaHours, slaMinutesBetween, type Calendar } from '../sla/clock.js';
import { loadCalendar } from '../sla/sla.service.js';
import { notify } from '../notifications/notifications.service.js';
import { isOption, optionChecker } from '../options/options.service.js';
import { engineerRatings, ticketEngineers } from './feedback.service.js';
import { closeCheck } from '../service-reports/reports.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** serial: how to reach ERPNext for the serial number check (routes pass it; tests too). */
type Ctx = { userId: number; access?: Access; timezone: string; today: string; now?: Date; serial?: SerialDeps };

export const OPEN_STATUSES: TicketStatus[] = ['New', 'Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material'];
const WORKING: TicketStatus[] = ['Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material'];
const REOPEN_DAYS = 7;

const notPermitted = (action: string, access: Access) =>
  new HttpError(403, `Not permitted: ${action} on this Ticket. Your roles: ${access.roles.join(', ') || 'no role'}. Ask an Admin to change it in Role Permissions.`);

const istText = (d: Date, timezone: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: timezone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
const DUPLICATE_HOURS = 48;
const AT_RISK = 0.75;

/** Where each status may move to. */
export function allowedMoves(status: TicketStatus): TicketStatus[] {
  switch (status) {
    case 'New':
      return ['Acknowledged', 'In Progress', 'Visit Required', 'Resolved', 'Cancelled'];
    case 'Resolved':
      return ['Closed', 'In Progress'];
    case 'Closed':
      return ['In Progress'];
    case 'Cancelled':
      return [];
    default:
      return [...WORKING.filter((s) => s !== status), 'Resolved', 'Cancelled'];
  }
}

// ---- SLA status ---------------------------------------------------------------

/** Live SLA status of a ticket. */
export function slaStatusOf(t: Ticket, rule: SlaRule | undefined, cal: Calendar, now: Date): SlaStatus {
  if (t.status === 'Cancelled') return t.slaStatus;
  if (t.resolvedAt) return t.resolvedAt <= t.resolutionDueAt ? 'Met' : 'Breached';
  const at = t.holdStartedAt ?? now; // paused while on hold for the customer
  if (at > t.resolutionDueAt) return 'Breached';
  if (!t.firstResponseAt && at > t.responseDueAt) return 'Breached';
  if (!rule) return 'On track';
  const elapsed = slaMinutesBetween(t.createdAt, at, rule, cal) - t.slaPausedMinutes;
  return elapsed >= rule.resolutionHrs * 60 * AT_RISK ? 'At risk' : 'On track';
}

async function rulesFor(db: Db | Tx, pairs: { slaPolicyId: number; priority: string }[]) {
  const ids = [...new Set(pairs.map((p) => p.slaPolicyId))];
  if (!ids.length) return new Map<string, SlaRule>();
  const rows = await db.select().from(slaPolicyRules).where(inArray(slaPolicyRules.policyId, ids));
  return new Map(rows.map((r) => [`${r.policyId}:${r.priority}`, r]));
}

// ---- Lists and detail -------------------------------------------------------

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export const TICKET_SORTS = ['ticketNo', 'customer', 'site', 'subject', 'category', 'priority', 'coverage', 'serviceCharge', 'status', 'sla', 'scheduled', 'created', 'updated', 'agent'] as const;
export type TicketSort = (typeof TICKET_SORTS)[number];

export type TicketListQuery = {
  projectId?: string; // ERPNext Project ID, or 'none'
  q?: string;
  status?: string; // a status, or "open" / "closed"
  priority?: Priority;
  sla?: SlaStatus;
  customerId?: number;
  siteId?: number;
  agentId?: number;
  categoryId?: number; // category or its sub-category
  engineerId?: number; // on a visit of the work order
  coverage?: string;
  from?: string; // logged on or after (date)
  to?: string;
  overdue?: boolean; // open and past the resolution time
  ids?: number[]; // export of selected rows
  sort?: TicketSort;
  dir?: 'asc' | 'desc';
  withCounts?: boolean;
  page: number;
  pageSize: number;
};

/** Engineers and next visit date of a work order (from its visits). */
const NEXT_VISIT = sql<string | null>`(select min(c.scheduled_date)::text from service_calls c where c.ticket_id = ${tickets.id} and c.deleted_at is null and c.status not in ('Completed','Cancelled'))`;
const LAST_VISIT = sql<string | null>`(select max(c.scheduled_date)::text from service_calls c where c.ticket_id = ${tickets.id} and c.deleted_at is null and c.status <> 'Cancelled')`;
const ENGINEERS = sql<string | null>`(select string_agg(distinct e.engineer_name, ', ') from service_calls c join call_engineers ce on ce.call_id = c.id join engineers e on e.id = ce.engineer_id where c.ticket_id = ${tickets.id} and c.deleted_at is null and c.status <> 'Cancelled')`;

function ticketConditions(query: TicketListQuery, timezone: string, viewer?: { userId: number; access: Access }, withStatus = true) {
  const conditions = [isNull(tickets.deletedAt)];
  // "Only If Creator" on Ticket read: tickets logged by or assigned to the user
  if (viewer && ticketScope(viewer.access) === 'own') {
    conditions.push(or(eq(tickets.agentId, viewer.userId), eq(tickets.createdBy, viewer.userId))!);
  }
  const q = query.q?.trim();
  if (q) {
    const p = likePattern(q);
    conditions.push(
      or(
        matchesTicketNumber(p),
        ilike(tickets.subject, p),
        ilike(customers.customerName, p),
        ilike(sites.siteName, p),
        ilike(tickets.callerMobile, p),
        ilike(tickets.callerName, p),
        ilike(tickets.serialNo, p),
        ilike(tickets.projectId, p),
        sql`exists (select 1 from erp_projects ep where ep.name = ${tickets.projectId} and ep.project_name ilike ${p})`,
      )!,
    );
  }
  if (withStatus) {
    if (query.status === 'open') conditions.push(inArray(tickets.status, OPEN_STATUSES));
    else if (query.status === 'closed') conditions.push(notInArray(tickets.status, OPEN_STATUSES));
    else if (query.status) conditions.push(eq(tickets.status, query.status as TicketStatus));
  }
  if (query.priority) conditions.push(eq(tickets.priority, query.priority));
  if (query.customerId) conditions.push(eq(tickets.customerId, query.customerId));
  if (query.siteId) conditions.push(eq(tickets.siteId, query.siteId));
  if (query.agentId) conditions.push(eq(tickets.agentId, query.agentId));
  if (query.categoryId) conditions.push(or(eq(tickets.categoryId, query.categoryId), eq(tickets.subcategoryId, query.categoryId))!);
  if (query.engineerId) conditions.push(sql`exists (select 1 from service_calls c join call_engineers ce on ce.call_id = c.id where c.ticket_id = ${tickets.id} and c.deleted_at is null and ce.engineer_id = ${query.engineerId})`);
  if (query.coverage) conditions.push(eq(tickets.coverage, query.coverage as Ticket['coverage']));
  if (query.projectId) conditions.push(query.projectId === 'none' ? isNull(tickets.projectId) : eq(tickets.projectId, query.projectId));
  if (query.from) conditions.push(sql`(${tickets.createdAt} at time zone ${timezone})::date >= ${query.from}::date`);
  if (query.to) conditions.push(sql`(${tickets.createdAt} at time zone ${timezone})::date <= ${query.to}::date`);
  if (query.overdue) conditions.push(inArray(tickets.status, OPEN_STATUSES), sql`${tickets.resolutionDueAt} < now()`);
  if (query.ids?.length) conditions.push(inArray(tickets.id, query.ids));
  return and(...conditions);
}

const PRIORITY_ORDER = sql`case ${tickets.priority} when 'P1' then 1 when 'P2' then 2 when 'P3' then 3 else 4 end`;
function orderFor(sort: TicketSort | undefined, dir: 'asc' | 'desc' = 'desc') {
  const d = (x: Parameters<typeof asc>[0]) => (dir === 'asc' ? asc(x) : desc(x));
  const nulls = dir === 'asc' ? sql`nulls last` : sql`nulls last`;
  switch (sort) {
    case 'ticketNo':
      return [d(tickets.ticketNo)];
    case 'customer':
      return [d(customers.customerName), desc(tickets.id)];
    case 'site':
      return [d(sites.siteName), desc(tickets.id)];
    case 'subject':
      return [d(tickets.subject), desc(tickets.id)];
    case 'category':
      return [d(ticketCategories.categoryName), desc(tickets.id)];
    case 'priority':
      return [dir === 'asc' ? asc(PRIORITY_ORDER) : desc(PRIORITY_ORDER), desc(tickets.id)];
    case 'coverage':
      return [d(tickets.coverage), desc(tickets.id)];
    case 'serviceCharge':
      return [sql`${tickets.serviceCharge} ${sql.raw(dir)} ${nulls}`, desc(tickets.id)];
    case 'status':
      return [d(tickets.status), desc(tickets.id)];
    case 'scheduled':
      return [sql`${NEXT_VISIT} ${sql.raw(dir)} nulls last`, desc(tickets.id)];
    case 'updated':
      return [d(tickets.updatedAt), desc(tickets.id)];
    case 'agent':
      return [sql`${users.fullName} ${sql.raw(dir)} nulls last`, desc(tickets.id)];
    case 'created':
    default:
      return [d(tickets.createdAt), d(tickets.id)];
  }
}

const SLA_RANK: Record<string, number> = { Breached: 0, 'At risk': 1, 'On track': 2, Met: 3 };

export async function listTickets(db: Db, query: TicketListQuery, timezone: string, viewer?: { userId: number; access: Access }) {
  const where = ticketConditions(query, timezone, viewer);
  const base = () =>
    db
      .select({
        t: tickets,
        customerName: customers.customerName,
        siteName: sites.siteName,
        siteCity: sites.city,
        contactName: contacts.contactName,
        contactMobile: contacts.mobile,
        agentName: users.fullName,
        categoryName: ticketCategories.categoryName,
        engineers: ENGINEERS,
        nextVisit: NEXT_VISIT,
        lastVisit: LAST_VISIT,
        projectName: sql<string | null>`(select ep.project_name from erp_projects ep where ep.name = ${tickets.projectId})`,
      })
      .from(tickets)
      .innerJoin(customers, eq(customers.id, tickets.customerId))
      .innerJoin(sites, eq(sites.id, tickets.siteId))
      .innerJoin(ticketCategories, eq(ticketCategories.id, tickets.categoryId))
      .leftJoin(contacts, eq(contacts.id, tickets.contactId))
      .leftJoin(users, eq(users.id, tickets.agentId))
      .where(where);

  const cal = await loadCalendar(db, timezone);
  const now = new Date();
  const shape = async (rows: Awaited<ReturnType<ReturnType<typeof base>['orderBy']>>) => {
    const rules = await rulesFor(db, rows.map((r) => r.t));
    return rows.map((r) => ({
      id: r.t.id,
      ticketNo: r.t.ticketNo,
      subject: r.t.subject,
      status: r.t.status,
      priority: r.t.priority,
      coverage: r.t.coverage,
      chargeType: r.t.chargeType,
      serviceCharge: r.t.serviceCharge,
      customerId: r.t.customerId,
      customerName: r.customerName,
      siteId: r.t.siteId,
      siteName: r.siteName,
      siteCity: r.siteCity,
      contactName: r.contactName ?? r.t.callerName ?? null,
      contactMobile: r.contactMobile ?? r.t.callerMobile ?? null,
      categoryName: r.categoryName,
      agentId: r.t.agentId,
      agentName: r.agentName,
      engineers: r.engineers,
      projectId: r.t.projectId,
      projectName: r.projectName,
      scheduledDate: r.nextVisit ?? r.lastVisit,
      createdAt: r.t.createdAt,
      updatedAt: r.t.updatedAt,
      resolutionDueAt: r.t.resolutionDueAt,
      slaStatus: slaStatusOf(r.t, rules.get(`${r.t.slaPolicyId}:${r.t.priority}`), cal, now),
    }));
  };

  let items: Awaited<ReturnType<typeof shape>>;
  let total: number;
  const start = (query.page - 1) * query.pageSize;
  if (query.sla || query.sort === 'sla') {
    // SLA status is live (business hours, pauses): work it out for all, then filter / sort / page
    let all = await shape(await base().orderBy(...orderFor('created', 'desc')));
    if (query.sla) all = all.filter((i) => i.slaStatus === query.sla);
    if (query.sort === 'sla') all.sort((a, b) => ((SLA_RANK[a.slaStatus] ?? 9) - (SLA_RANK[b.slaStatus] ?? 9)) * (query.dir === 'desc' ? -1 : 1) || b.id - a.id);
    total = all.length;
    items = all.slice(start, start + query.pageSize);
  } else {
    const [c] = await db
      .select({ n: count() })
      .from(tickets)
      .innerJoin(customers, eq(customers.id, tickets.customerId))
      .innerJoin(sites, eq(sites.id, tickets.siteId))
      .innerJoin(ticketCategories, eq(ticketCategories.id, tickets.categoryId))
      .leftJoin(contacts, eq(contacts.id, tickets.contactId))
      .leftJoin(users, eq(users.id, tickets.agentId))
      .where(where);
    total = c?.n ?? 0;
    items = await shape(await base().orderBy(...orderFor(query.sort, query.dir)).limit(query.pageSize).offset(start));
  }

  // Count per status (same filters, any status) for the status bar
  let counts: { status: string; n: number }[] | undefined;
  if (query.withCounts) {
    counts = await db
      .select({ status: tickets.status, n: count() })
      .from(tickets)
      .innerJoin(customers, eq(customers.id, tickets.customerId))
      .innerJoin(sites, eq(sites.id, tickets.siteId))
      .where(ticketConditions({ ...query, status: undefined }, timezone, viewer, false))
      .groupBy(tickets.status);
  }
  return { items, page: query.page, pageSize: query.pageSize, total, pages: Math.max(1, Math.ceil(total / query.pageSize)), ...(counts ? { counts } : {}) };
}

/** Give several work orders to one person (or nobody). Closed ones and ones you may not change are skipped. */
export async function bulkAssignAgent(db: Db, raw: unknown, ctx: Ctx) {
  const p = z.object({ ids: z.array(z.number().int().positive()).min(1).max(200), agentId: z.number().int().positive().nullable() }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ ids: 'Choose work orders and a person.' });
  const { ids, agentId } = p.data;
  if (agentId) {
    const [u] = await db.select().from(users).where(eq(users.id, agentId)).limit(1);
    if (!u || !u.isActive) throw invalid({ agentId: 'Choose an active user.' });
  }
  const done: number[] = [];
  const skipped: { id: number; ticketNo: string; reason: string }[] = [];
  for (const id of [...new Set(ids)]) {
    const [t] = await db.select().from(tickets).where(and(eq(tickets.id, id), isNull(tickets.deletedAt))).limit(1);
    if (!t || (ctx.access && !canOnTicket(ctx.access, ctx.userId, t, 'read'))) {
      skipped.push({ id, ticketNo: String(id), reason: 'not found' });
      continue;
    }
    if (ctx.access && !canOnTicket(ctx.access, ctx.userId, t, 'write')) {
      skipped.push({ id, ticketNo: t.ticketNo, reason: 'no permission' });
      continue;
    }
    if (CLOSED_FOR_EDIT.includes(t.status)) {
      skipped.push({ id, ticketNo: t.ticketNo, reason: t.status });
      continue;
    }
    if (t.agentId === agentId) {
      done.push(id);
      continue;
    }
    const updated = await db.transaction(async (tx) => {
      const [u] = await tx.update(tickets).set({ agentId, updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(tickets.id, id)).returning();
      await log(tx, id, 'Assignment', agentId ? `Assigned to ${await userName(tx, agentId)} (bulk).` : 'Unassigned (bulk).', ctx.userId);
      return u!;
    });
    if (updated.agentId) await notifyTicketAgent(db, updated, ctx.userId);
    done.push(id);
  }
  return { updated: done.length, skipped };
}

export async function getTicket(db: Db | Tx, id: number): Promise<Ticket> {
  const [row] = await db.select().from(tickets).where(and(eq(tickets.id, id), isNull(tickets.deletedAt))).limit(1);
  if (!row) throw notFound('Ticket');
  return row;
}

export async function getTicketDetail(db: Db, id: number, timezone: string, viewer?: { userId: number; access: Access }) {
  const t = await getTicket(db, id);
  if (viewer && !canOnTicket(viewer.access, viewer.userId, t, 'read')) throw notFound('Ticket');
  const name = async <T>(q: Promise<T[]>) => (await q)[0] ?? null;
  const [customer, site, contact, category, subcategory, policy, amc, agent, parent] = await Promise.all([
    name(db.select({ id: customers.id, customerName: customers.customerName, status: customers.status }).from(customers).where(eq(customers.id, t.customerId))),
    name(db.select({ id: sites.id, siteCode: sites.siteCode, siteName: sites.siteName, city: sites.city, accessNotes: sites.accessNotes }).from(sites).where(eq(sites.id, t.siteId))),
    name(db.select({ id: contacts.id, contactName: contacts.contactName, mobile: contacts.mobile, designation: contacts.designation }).from(contacts).where(eq(contacts.id, t.contactId))),
    name(db.select({ categoryName: ticketCategories.categoryName }).from(ticketCategories).where(eq(ticketCategories.id, t.categoryId))),
    name(db.select({ categoryName: ticketCategories.categoryName }).from(ticketCategories).where(eq(ticketCategories.id, t.subcategoryId))),
    name(db.select({ policyName: slaPolicies.policyName }).from(slaPolicies).where(eq(slaPolicies.id, t.slaPolicyId))),
    t.amcId ? name(db.select({ contractNo: amcContracts.contractNo }).from(amcContracts).where(eq(amcContracts.id, t.amcId))) : null,
    t.agentId ? name(db.select({ fullName: users.fullName, username: users.username }).from(users).where(eq(users.id, t.agentId))) : null,
    t.parentTicketId ? name(db.select({ ticketNo: tickets.ticketNo }).from(tickets).where(eq(tickets.id, t.parentTicketId))) : null,
  ]);
  const affected = await db
    .select({ id: assets.id, assetCode: assets.assetCode, category: assets.category, brand: assets.brand, modelNo: assets.modelNo, locationDetail: assets.locationDetail, warrantyEnd: assets.warrantyEnd })
    .from(ticketAssets)
    .innerJoin(assets, eq(assets.id, ticketAssets.assetId))
    .where(eq(ticketAssets.ticketId, id))
    .orderBy(asc(assets.assetCode));
  const timeline = await db
    .select({ id: ticketActivities.id, activityType: ticketActivities.activityType, message: ticketActivities.message, isPublic: ticketActivities.isPublic, createdAt: ticketActivities.createdAt, userName: users.fullName, username: users.username })
    .from(ticketActivities)
    .leftJoin(users, eq(users.id, ticketActivities.userId))
    .where(eq(ticketActivities.ticketId, id))
    .orderBy(desc(ticketActivities.createdAt), desc(ticketActivities.id));
  const visits = await db
    .select({
      id: serviceCalls.id,
      callNo: serviceCalls.callNo,
      status: serviceCalls.status,
      scheduledDate: serviceCalls.scheduledDate,
      slotStart: serviceCalls.slotStart,
      callType: serviceCalls.callType,
      rescheduleCount: sql<number>`(select count(*)::int from call_reschedules r where r.call_id = "service_calls"."id")`,
      reportId: sql<number | null>`(select sr.id from service_reports sr where sr.call_id = "service_calls"."id" and sr.deleted_at is null)`,
      reportNo: sql<string | null>`(select sr.report_no from service_reports sr where sr.call_id = "service_calls"."id" and sr.deleted_at is null)`,
      reportStatus: sql<string | null>`(select sr.status from service_reports sr where sr.call_id = "service_calls"."id" and sr.deleted_at is null)`,
      lastReason: sql<string | null>`(select r.requested_by || ': ' || r.reason from call_reschedules r where r.call_id = "service_calls"."id" order by r.id desc limit 1)`,
    })
    .from(serviceCalls)
    .where(and(eq(serviceCalls.ticketId, id), isNull(serviceCalls.deletedAt)))
    .orderBy(asc(serviceCalls.id));
  const [team, engineerRatingRows] = await Promise.all([ticketEngineers(db, id), engineerRatings(db, id)]);
  const rules = await rulesFor(db, [t]);
  const rule = rules.get(`${t.slaPolicyId}:${t.priority}`);
  const cal = await loadCalendar(db, timezone);
  return {
    ...t,
    slaStatus: slaStatusOf(t, rule, cal, new Date()),
    slaRule: rule ?? null,
    customer,
    site,
    contact,
    categoryName: category?.categoryName ?? '',
    subcategoryName: subcategory?.categoryName ?? '',
    slaPolicyName: policy?.policyName ?? '',
    amcNo: amc?.contractNo ?? null,
    agentName: agent ? agent.fullName || agent.username : null,
    parentTicketNo: parent?.ticketNo ?? null,
    floorName: t.floorId ? ((await db.select({ n: siteFloors.name }).from(siteFloors).where(eq(siteFloors.id, t.floorId)).limit(1))[0]?.n ?? null) : null,
    assetIds: affected.map((a) => a.id),
    assets: affected,
    timeline,
    visits,
    team,
    engineerRatings: engineerRatingRows,
    feedbackToken: undefined, // never sent to the screen; the WhatsApp box makes the link
    allowedMoves: allowedMoves(t.status).filter((m) => !viewer || canOnTicket(viewer.access, viewer.userId, t, actionForMove(t.status, m))),
    canEdit: !viewer || canOnTicket(viewer.access, viewer.userId, t, 'write'),
    canWork: !viewer || canWorkOnTicket(viewer.access, viewer.userId, t),
    canReopen: t.status === 'Closed' ? !!t.closedAt && Date.now() - t.closedAt.getTime() <= REOPEN_DAYS * 86_400_000 : t.status === 'Resolved',
  };
}

/** Customers matching a name, contact mobile or site name - for the "new ticket" search. */
export async function findCustomers(db: Db, q: string) {
  const text = q.trim();
  if (text.length < 2) return [];
  const p = likePattern(text);
  const digits = normalizePhone(text);
  return db
    .select({ id: customers.id, customerName: customers.customerName, status: customers.status, erpnextId: customers.erpnextId })
    .from(customers)
    .where(
      and(
        isNull(customers.deletedAt),
        or(
          ilike(customers.customerName, p),
          ilike(customers.erpnextId, p),
          sql`exists (select 1 from contacts c where c.customer_id = "customers"."id" and c.deleted_at is null and (c.mobile like ${`%${digits}%`} or c.whatsapp like ${`%${digits}%`} or c.contact_name ilike ${p}))`,
          sql`exists (select 1 from sites s where s.customer_id = "customers"."id" and s.deleted_at is null and (s.site_name ilike ${p} or s.site_code ilike ${p}))`,
        ),
      ),
    )
    .orderBy(asc(customers.customerName))
    .limit(15);
}

// ---- Coverage, AMC and SLA ------------------------------------------------------

type CoverageInfo = {
  autoCoverage: Coverage;
  amcId: number | null;
  amcOptions: { id: number; contractNo: string; categories: string[]; covers: boolean; slaPolicyId: number | null }[];
  warrantyAssets: string[];
};

/** Works out coverage for a site, category and assets (spec "Coverage and charges"). */
export async function coverageFor(
  db: Db | Tx,
  input: { customerId: number; siteId: number; categoryId: number; assetIds: number[]; amcId?: number | null },
  today: string,
): Promise<CoverageInfo> {
  const [cat] = await db.select({ name: ticketCategories.categoryName }).from(ticketCategories).where(eq(ticketCategories.id, input.categoryId)).limit(1);
  const catName = (cat?.name ?? '').toLowerCase();

  const inForce = await db
    .select({ id: amcContracts.id, contractNo: amcContracts.contractNo, categories: amcContracts.categories, slaPolicyId: amcContracts.slaPolicyId })
    .from(amcContracts)
    .innerJoin(amcContractSites, and(eq(amcContractSites.contractId, amcContracts.id), eq(amcContractSites.siteId, input.siteId)))
    .where(
      and(
        eq(amcContracts.customerId, input.customerId),
        isNull(amcContracts.deletedAt),
        eq(amcContracts.isDraft, false),
        sql`${amcContracts.startDate} <= ${today}`,
        sql`${amcContracts.endDate} >= ${today}`,
      ),
    )
    .orderBy(desc(amcContracts.endDate));
  const amcOptions = inForce.map((c) => ({ ...c, covers: c.categories.some((x) => x.toLowerCase() === catName) }));

  const chosen = input.amcId ? amcOptions.find((c) => c.id === input.amcId) ?? null : amcOptions.find((c) => c.covers) ?? amcOptions[0] ?? null;

  const warrantyAssets = input.assetIds.length
    ? (
        await db
          .select({ code: assets.assetCode })
          .from(assets)
          .where(and(inArray(assets.id, input.assetIds), sql`${assets.warrantyEnd} >= ${today}`))
      ).map((a) => a.code)
    : [];

  const autoCoverage: Coverage = warrantyAssets.length ? 'Warranty' : chosen?.covers ? 'AMC' : 'Chargeable';
  return { autoCoverage, amcId: chosen?.id ?? null, amcOptions, warrantyAssets };
}

async function policyFor(db: Db | Tx, amcSlaPolicyId: number | null) {
  const cond = amcSlaPolicyId ? eq(slaPolicies.id, amcSlaPolicyId) : eq(slaPolicies.isDefault, true);
  const [p] = await db.select().from(slaPolicies).where(and(cond, isNull(slaPolicies.deletedAt))).limit(1);
  if (!p) throw new HttpError(409, 'No default SLA policy yet. Add one under SLA before logging work orders.');
  return p;
}

async function dueTimes(db: Db | Tx, policyId: number, priority: Priority, createdAt: Date, pausedMinutes: number, timezone: string) {
  const [rule] = await db
    .select()
    .from(slaPolicyRules)
    .where(and(eq(slaPolicyRules.policyId, policyId), eq(slaPolicyRules.priority, priority)))
    .limit(1);
  if (!rule) throw new HttpError(409, `The SLA policy has no ${priority} times.`);
  const cal = await loadCalendar(db as Db, timezone);
  try {
    return {
      rule,
      cal,
      responseDueAt: addSlaHours(createdAt, rule.responseHrs, rule, cal),
      resolutionDueAt: addSlaHours(createdAt, rule.resolutionHrs + pausedMinutes / 60, rule, cal),
    };
  } catch (err) {
    throw new HttpError(409, (err as Error).message);
  }
}

// ---- Screen input -----------------------------------------------------------------

const id = z.union([z.number(), z.string()]).nullable().optional();
const inputSchema = z.object({
  source: z.string().default(''),
  customerId: id,
  siteId: id,
  contactId: id,
  callerName: z.string().default(''),
  callerMobile: z.string().default(''),
  assetIds: z.array(z.union([z.number(), z.string()])).max(200).default([]),
  affectedCount: id,
  categoryId: id,
  subcategoryId: id,
  subject: z.string().default(''),
  description: z.string().default(''),
  amcId: id,
  coverage: z.string().nullable().optional(),
  coverageReason: z.string().default(''),
  priority: z.string().default(''),
  agentId: id,
  chargeType: z.string().nullable().optional(),
  serviceCharge: id,
  visitNeeded: z.boolean().default(false),
  parentTicketId: id,
  fsmWoId: z.string().default(''),
  serialNo: z.string().default(''),
  floorId: id,
  // ERPNext Project ID; not sent = keep the current one
  projectId: z.string().max(140).nullable().optional(),
  projectMismatchReason: z.string().default(''),
  confirmDuplicate: z.boolean().default(false),
});

const num = (v: unknown) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : Number(v));
const intId = (v: unknown) => {
  const n = num(v);
  return n !== null && Number.isInteger(n) && n > 0 ? n : null;
};

async function validate(db: Db, raw: unknown, ctx: Ctx, current?: Ticket) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};

  if (!(await isOption(db, 'ticketSources', i.source, current?.source))) f.source = 'Choose where the call came from.';

  // Customer (fixed once the ticket exists)
  const customerId = current ? current.customerId : intId(i.customerId);
  const [customer] = customerId
    ? await db.select().from(customers).where(and(eq(customers.id, customerId), isNull(customers.deletedAt))).limit(1)
    : [];
  if (!customer) {
    f.customerId = 'Choose the customer.';
    throw invalid(f);
  }

  // Site, contact, assets: all of this customer
  const siteId = intId(i.siteId);
  const [site] = siteId
    ? await db.select().from(sites).where(and(eq(sites.id, siteId), eq(sites.customerId, customer.id), isNull(sites.deletedAt))).limit(1)
    : [];
  if (!site) f.siteId = "Choose one of this customer's sites.";
  else if (site.status !== 'Active' && site.id !== current?.siteId) f.siteId = 'This site is Inactive. Choose an active site.';

  const contactId = intId(i.contactId);
  const [contact] = contactId
    ? await db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.customerId, customer.id), isNull(contacts.deletedAt))).limit(1)
    : [];
  if (!contact) f.contactId = "Choose one of this customer's contacts.";

  const callerName = i.callerName.trim();
  const callerMobile = normalizePhone(i.callerMobile);
  if (callerName.length > 140) f.callerName = 'At most 140 characters.';
  if (callerMobile && !isValidMobile(callerMobile)) f.callerMobile = 'Enter a valid 10-digit Indian mobile number.';

  const assetIds = [...new Set(i.assetIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (assetIds.length !== i.assetIds.length && !f.assetIds) f.assetIds = 'Choose assets from the list.';
  if (site && assetIds.length) {
    const found = await db
      .select({ id: assets.id })
      .from(assets)
      .where(and(inArray(assets.id, assetIds), eq(assets.siteId, site.id), eq(assets.customerId, customer.id), isNull(assets.deletedAt)));
    if (found.length !== assetIds.length) f.assetIds = "Only this site's assets can be chosen.";
  }

  const affectedCount = num(i.affectedCount);
  if (affectedCount !== null && (!Number.isInteger(affectedCount) || affectedCount < 0 || affectedCount > 100000)) f.affectedCount = 'Enter a whole number (0 or more).';

  // Category and sub-category
  const categoryId = intId(i.categoryId);
  const subcategoryId = intId(i.subcategoryId);
  const [category] = categoryId
    ? await db.select().from(ticketCategories).where(and(eq(ticketCategories.id, categoryId), isNull(ticketCategories.deletedAt), isNull(ticketCategories.parentId))).limit(1)
    : [];
  if (!category) f.categoryId = 'Choose a category.';
  else if (!category.isActive && category.id !== current?.categoryId) f.categoryId = `"${category.categoryName}" is switched off.`;
  const [sub] = subcategoryId && category
    ? await db.select().from(ticketCategories).where(and(eq(ticketCategories.id, subcategoryId), eq(ticketCategories.parentId, category.id), isNull(ticketCategories.deletedAt))).limit(1)
    : [];
  if (!sub) f.subcategoryId = category ? `Choose a sub-category of ${category.categoryName}.` : 'Choose a sub-category.';
  else if (!sub.isActive && sub.id !== current?.subcategoryId) f.subcategoryId = `"${sub.categoryName}" is switched off.`;

  const subject = i.subject.trim().replace(/\s+/g, ' ');
  const description = i.description.trim();
  if (!subject) f.subject = 'Subject is required.';
  else if (subject.length > 120) f.subject = 'Subject can be at most 120 characters.';
  if (!description) f.description = 'Describe the issue.';
  else if (description.length > 10000) f.description = 'At most 10,000 characters.';

  if (!(PRIORITIES as readonly string[]).includes(i.priority)) f.priority = 'Choose P1, P2, P3 or P4.';

  const agentId = intId(i.agentId);
  if (agentId) {
    const [u] = await db.select().from(users).where(eq(users.id, agentId)).limit(1);
    if (!u || (!u.isActive && agentId !== current?.agentId)) f.agentId = 'Choose an active user.';
  }

  const parentTicketId = intId(i.parentTicketId);
  if (parentTicketId) {
    const [p] = await db.select({ id: tickets.id, customerId: tickets.customerId }).from(tickets).where(and(eq(tickets.id, parentTicketId), isNull(tickets.deletedAt))).limit(1);
    if (!p || p.id === current?.id) f.parentTicketId = 'Choose another work order.';
    else if (p.customerId !== customer.id) f.parentTicketId = "The related work order must be this customer's.";
  }
  const floorId = intId(i.floorId);
  {
    const bad = await checkFloor(db, site?.id ?? null, floorId, current?.floorId ?? null);
    if (bad) f.floorId = bad;
  }
  const fsmWoId = i.fsmWoId.trim();
  if (fsmWoId.length > 60) f.fsmWoId = 'At most 60 characters.';

  // Coverage, AMC, charges
  const amcIdIn = intId(i.amcId);
  // On an existing ticket, an empty AMC means "no AMC"; on a new one, it is worked out
  const noAmc = i.amcId === null && !!current;
  let cov: CoverageInfo | null = null;
  if (site && category) {
    cov = await coverageFor(db, { customerId: customer.id, siteId: site.id, categoryId: category.id, assetIds: f.assetIds ? [] : assetIds, amcId: noAmc ? -1 : amcIdIn }, ctx.today);
    if (amcIdIn && !cov.amcOptions.some((c) => c.id === amcIdIn)) {
      // Keep the contract already on the ticket even if it has since ended
      if (amcIdIn !== current?.amcId) f.amcId = 'Choose an AMC contract in force at this site.';
    }
  }
  const amcId = noAmc ? null : amcIdIn ?? cov?.amcId ?? null;

  let coverage: Coverage = cov?.autoCoverage ?? 'Chargeable';

  // Serial number: verified in ERPNext (ownership, warranty). A valid warranty makes the work order Warranty;
  // an unclear check (other customer, not found, warranty dates missing) needs a written verification note to go Chargeable.
  const serialNo = i.serialNo.trim();
  let serialInfo: SerialSnapshot | null = current?.serialNo === serialNo ? (current?.serialInfo ?? null) : null;
  let serialCheck: SerialCheck | null = null;
  if (serialNo && current?.serialNo !== serialNo) {
    if (!ctx.serial) f.serialNo = 'The serial number can only be checked with ERPNext available.';
    else {
      try {
        serialCheck = await checkSerialForCustomer(db, { serial: serialNo, customerId: customer.id, amcCovers: !!cov?.amcOptions.find((c) => c.id === (cov?.amcId ?? -2))?.covers }, ctx.serial);
        serialInfo = serialCheck.snapshot;
      } catch (e) {
        if (e instanceof HttpError && e.fields) f.serialNo = Object.values(e.fields)[0]!;
        else throw e;
      }
    }
  }
  if (serialCheck?.suggestion === 'Warranty' && coverage !== 'Warranty') coverage = 'Warranty';
  let coverageOverridden = false;
  let overrideNote: string | null = null;
  const wanted = i.coverage ?? null;
  if (wanted && !(COVERAGES as readonly string[]).includes(wanted)) f.coverage = 'Choose Warranty, AMC or Chargeable.';
  else if (wanted && wanted !== coverage) {
    const sameAsBefore = current?.coverageOverridden && current.coverage === wanted;
    const reason = i.coverageReason.trim();
    if (!sameAsBefore && reason.length < 5) f.coverageReason = `Coverage works out as ${coverage}. Give a reason to change it to ${wanted}.`;
    else {
      if (!sameAsBefore) overrideNote = `Coverage changed from ${coverage} to ${wanted}. Reason: ${reason}`;
      coverage = wanted as Coverage;
      coverageOverridden = true;
    }
  }

  if (serialCheck?.suggestion === 'Verification Required' && coverage === 'Chargeable' && i.coverageReason.trim().length < 5) {
    f.coverageReason = `Coverage verification required: ${serialCheck.reason} Write who verified the coverage and how (at least 5 characters).`;
  }

  let chargeType: ChargeType;
  const serviceCharge = num(i.serviceCharge);
  if (serviceCharge !== null && (Number.isNaN(serviceCharge) || serviceCharge < 0 || serviceCharge > 1e9 || Math.round(serviceCharge * 100) !== serviceCharge * 100)) {
    f.serviceCharge = 'Enter an amount in rupees (up to 2 decimals).';
  }
  if (coverage === 'Warranty') chargeType = 'Free (Warranty)';
  else if (coverage === 'AMC') chargeType = 'Free (AMC)';
  else {
    chargeType = (i.chargeType ?? '') as ChargeType;
    if (!(await isOption(db, 'chargeTypes', chargeType, current?.chargeType))) f.chargeType = 'Chargeable: choose the charge type.';
    if (!f.serviceCharge && (serviceCharge === null || serviceCharge <= 0)) f.serviceCharge = 'Chargeable: enter the service charge.';
  }

  // ERPNext Project (optional unless Settings require it)
  const proj = await checkProject(db, i.projectId, i.projectMismatchReason, { id: customer.id, erpnextId: customer.erpnextId, customerName: customer.customerName }, current ? { projectId: current.projectId, projectMismatchReason: current.projectMismatchReason } : null, ctx.access);
  Object.assign(f, proj.f);

  if (Object.keys(f).length) throw invalid(f);

  const amcRow = amcId ? cov!.amcOptions.find((c) => c.id === amcId) : null;
  const amcPolicy = amcRow?.slaPolicyId ?? (amcId && !amcRow ? (await db.select({ p: amcContracts.slaPolicyId }).from(amcContracts).where(eq(amcContracts.id, amcId)))[0]?.p ?? null : null);

  return {
    customer,
    values: {
      source: i.source,
      siteId: site!.id,
      contactId: contact!.id,
      callerName,
      callerMobile,
      affectedCount,
      categoryId: category!.id,
      subcategoryId: sub!.id,
      subject,
      description,
      amcId,
      coverage,
      coverageOverridden,
      priority: i.priority as Priority,
      agentId,
      chargeType,
      serviceCharge,
      visitNeeded: i.visitNeeded,
      parentTicketId,
      fsmWoId,
      serialNo,
      serialInfo: serialNo ? serialInfo : null,
      floorId,
      projectId: proj.projectId,
      projectMismatchReason: proj.mismatchReason,
      ...(proj.changed ? { projectSetAt: new Date(), projectSetBy: ctx.userId } : {}),
    },
    projectNote: proj.changed ? proj.note : '',
    assetIds,
    overrideNote: [overrideNote, serialCheck ? `Serial number ${serialNo} checked in ERPNext: ${serialCheck.message} Warranty: ${serialCheck.warrantyStatus ?? 'unknown'}. Suggested coverage: ${serialCheck.suggestion}.${serialCheck.suggestion === 'Verification Required' && coverage === 'Chargeable' ? ` Verification note: ${i.coverageReason.trim()}` : ''}` : null].filter(Boolean).join(' ') || null,
    amcPolicy,
    confirmDuplicate: i.confirmDuplicate,
  };
}

async function nextTicketNo(tx: Tx, ctx: Ctx): Promise<string> {
  const yymm = `${ctx.today.slice(2, 4)}${ctx.today.slice(5, 7)}`;
  const key = `WO-${yymm}`;
  const legacyKey = `TKT-${yymm}`;
  // Seed/advance WO counter from legacy TKT counter on first use so monthly numbering
  // continues safely even before/without a data migration. Atomic via doc_counters row.
  const result = await tx.execute<{ last: number }>(sql`
    insert into doc_counters ("key", last)
    values (${key}, coalesce((select last from doc_counters where "key" = ${legacyKey}), 0) + 1)
    on conflict ("key") do update
      set last = greatest(doc_counters.last + 1, excluded.last)
    returning last
  `);
  const n = result.rows[0]?.last;
  if (!n || !Number.isSafeInteger(n) || n < 1) throw new Error('Invalid Work Order counter');
  return `${key}-${String(n).padStart(4, '0')}`;
}

async function log(tx: Db | Tx, ticketId: number, activityType: (typeof ACTIVITY_TYPES)[number], message: string, userId: number | null, isPublic = false) {
  await tx.insert(ticketActivities).values({ ticketId, activityType, message, userId, isPublic });
}

async function userName(db: Db | Tx, userId: number | null) {
  if (!userId) return 'nobody';
  const [u] = await db.select({ fullName: users.fullName, username: users.username }).from(users).where(eq(users.id, userId)).limit(1);
  return u ? u.fullName || u.username : 'unknown user';
}

// ---- Create and edit ---------------------------------------------------------------

export async function createTicket(db: Db, raw: unknown, ctx: Ctx) {
  const rawObj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const hasRunoCallId = rawObj.runoCallId !== undefined && rawObj.runoCallId !== null && rawObj.runoCallId !== '';
  let runoCallId: number | null = null;
  if (hasRunoCallId) {
    const parsedId = Number(rawObj.runoCallId);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      throw invalid({ runoCallId: 'Invalid originating Runo call ID.' });
    }
    if (ctx.access && !ctx.access.isAdmin && !can(ctx.access, 'Call Management', 'write')) {
      throw new HttpError(403, 'Not permitted: Write on Call Management is required to link a Runo call.');
    }
    runoCallId = parsedId;
  }

  const { customer, values, assetIds, overrideNote, amcPolicy, confirmDuplicate, projectNote } = await validate(db, raw, ctx);

  // Duplicate warning (spec): open ticket at the same site and category in the last 48 hours
  if (!confirmDuplicate) {
    const since = new Date((ctx.now ?? new Date()).getTime() - DUPLICATE_HOURS * 3_600_000);
    const dups = await db
      .select({ id: tickets.id, ticketNo: tickets.ticketNo, subject: tickets.subject, status: tickets.status, createdAt: tickets.createdAt })
      .from(tickets)
      .where(and(eq(tickets.siteId, values.siteId), eq(tickets.categoryId, values.categoryId), inArray(tickets.status, OPEN_STATUSES), gte(tickets.createdAt, since), isNull(tickets.deletedAt)))
      .orderBy(desc(tickets.createdAt));
    if (dups.length) {
      throw new HttpError(409, 'An open work order already exists for this site and category in the last 48 hours.', undefined, { duplicates: dups });
    }
  }

  const policy = await policyFor(db, amcPolicy);
  const createdAt = ctx.now ?? new Date();
  const due = await dueTimes(db, policy.id, values.priority, createdAt, 0, ctx.timezone);

  const created = await db.transaction(async (tx) => {
    if (runoCallId !== null) {
      // Lock the originating Runo call row so concurrent creation requests serialize cleanly.
      const lockedCall = (await tx.execute(
        sql`SELECT id, runo_user_id, customer_id FROM runo_call_logs WHERE id = ${runoCallId} FOR UPDATE`,
      )).rows[0] as { id: number | string; runo_user_id: string | null; customer_id: number | string | null } | undefined;
      if (!lockedCall) {
        throw notFound('Originating Runo call');
      }
      if (ctx.access && !ctx.access.isAdmin) {
        const mappedRows = await tx
          .select({ runoUserId: runoUserMappings.runoUserId })
          .from(runoUserMappings)
          .where(eq(runoUserMappings.userId, ctx.userId));
        const allowedIds = mappedRows.map((r) => r.runoUserId);
        if (!lockedCall.runo_user_id || !allowedIds.includes(lockedCall.runo_user_id)) {
          throw new HttpError(403, 'You do not have permission to create a Work Order from this Runo call.');
        }
      }
      if (lockedCall.customer_id !== null && Number(lockedCall.customer_id) !== customer.id) {
        throw new HttpError(409, 'Work Order customer does not match the originating Runo call customer.');
      }
      const existingFollowUp = (await tx.execute(
        sql`SELECT linked_ticket_id FROM runo_call_follow_ups WHERE call_id = ${runoCallId} FOR UPDATE`,
      )).rows[0] as { linked_ticket_id: number | string | null } | undefined;
      if (existingFollowUp && existingFollowUp.linked_ticket_id !== null) {
        throw new HttpError(409, 'This Runo call is already linked to a Work Order.');
      }
    }

    const [row] = await tx
      .insert(tickets)
      .values({
        ...values,
        ticketNo: await nextTicketNo(tx, ctx),
        customerId: customer.id,
        slaPolicyId: policy.id,
        responseDueAt: due.responseDueAt,
        resolutionDueAt: due.resolutionDueAt,
        status: 'New',
        createdAt,
        updatedAt: createdAt,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })
      .returning();
    const t = row!;
    if (assetIds.length) await tx.insert(ticketAssets).values(assetIds.map((assetId) => ({ ticketId: t.id, assetId })));
    await log(tx, t.id, 'System', `Work Order logged (${values.source}). ${values.priority}, ${values.coverage}, SLA policy ${policy.policyName}.`, ctx.userId);
    if (overrideNote) await log(tx, t.id, 'System', overrideNote, ctx.userId);
    if (projectNote) await log(tx, t.id, 'System', projectNote, ctx.userId);
    if (values.agentId) await log(tx, t.id, 'Assignment', `Assigned to ${await userName(tx, values.agentId)}.`, ctx.userId);
    if (customer.status === 'Blocked') await log(tx, t.id, 'System', 'Note: this customer is Blocked in ERPNext.', ctx.userId);

    if (runoCallId !== null) {
      await tx
        .insert(runoCallFollowUps)
        .values({
          callId: runoCallId,
          followUpStatus: 'none',
          note: '',
          linkedTicketId: t.id,
          updatedBy: ctx.userId,
          updatedAt: createdAt,
        })
        .onConflictDoUpdate({
          target: runoCallFollowUps.callId,
          set: {
            linkedTicketId: t.id,
            updatedBy: ctx.userId,
            updatedAt: createdAt,
          },
        });
      await log(tx, t.id, 'System', `Linked atomically to originating Runo call #${runoCallId}.`, ctx.userId);
    }

    return t;
  });
  if (created.agentId) await notifyTicketAgent(db, created, ctx.userId);
  return created;
}

async function notifyTicketAgent(db: Db, t: Ticket, actorId: number) {
  const [site] = await db.select({ name: sites.siteName, customer: customers.customerName }).from(sites).innerJoin(customers, eq(customers.id, sites.customerId)).where(eq(sites.id, t.siteId)).limit(1);
  await notify(db, [t.agentId], { kind: 'ticket.assigned', title: `Work Order assigned: ${t.ticketNo} (${t.priority})`, body: `${site ? `${site.customer} – ${site.name}` : ''} · ${t.subject}`, link: `/tickets/${t.id}`, refModule: 'Ticket', refId: t.id }, actorId);
}

const CLOSED_FOR_EDIT: TicketStatus[] = ['Closed', 'Cancelled'];

export async function updateTicket(db: Db, ticketId: number, raw: unknown, ctx: Ctx) {
  const current = await getTicket(db, ticketId);
  if (ctx.access && !canOnTicket(ctx.access, ctx.userId, current, 'read')) throw notFound('Ticket');
  if (ctx.access && !canOnTicket(ctx.access, ctx.userId, current, 'write')) throw notPermitted('Write', ctx.access);
  if (CLOSED_FOR_EDIT.includes(current.status)) throw new HttpError(409, `A ${current.status} work order can't be edited. Reopen it first.`);
  const { values, assetIds, overrideNote, amcPolicy, projectNote } = await validate(db, raw, ctx, current);

  // A changed AMC can mean a different SLA policy; priority changes recalculate due times
  const policy = values.amcId === current.amcId ? { id: current.slaPolicyId, policyName: '' } : await policyFor(db, amcPolicy);
  const recalc = policy.id !== current.slaPolicyId || values.priority !== current.priority;
  const due = recalc ? await dueTimes(db, policy.id, values.priority, current.createdAt, current.slaPausedMinutes, ctx.timezone) : null;

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(tickets)
      .set({
        ...values,
        slaPolicyId: policy.id,
        ...(due ? { responseDueAt: due.responseDueAt, resolutionDueAt: due.resolutionDueAt } : {}),
        updatedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(eq(tickets.id, ticketId))
      .returning();
    await tx.delete(ticketAssets).where(eq(ticketAssets.ticketId, ticketId));
    if (assetIds.length) await tx.insert(ticketAssets).values(assetIds.map((assetId) => ({ ticketId, assetId })));

    if (values.priority !== current.priority) {
      await log(tx, ticketId, 'System', `Priority changed from ${current.priority} to ${values.priority}. Due times recalculated from the ticket's creation time.`, ctx.userId);
    } else if (due) {
      await log(tx, ticketId, 'System', `AMC changed, so the SLA policy changed. Due times recalculated.`, ctx.userId);
    }
    if (overrideNote) await log(tx, ticketId, 'System', overrideNote, ctx.userId);
    if (projectNote) await log(tx, ticketId, 'System', projectNote, ctx.userId);
    if (!values.coverageOverridden && current.coverageOverridden) await log(tx, ticketId, 'System', `Coverage back to the worked-out value: ${values.coverage}.`, ctx.userId);
    if (values.agentId !== current.agentId) await log(tx, ticketId, 'Assignment', values.agentId ? `Assigned to ${await userName(tx, values.agentId)}.` : 'Unassigned.', ctx.userId);
    if (values.serviceCharge !== current.serviceCharge || values.chargeType !== current.chargeType) {
      await log(tx, ticketId, 'System', `Charge: ${values.chargeType}${values.serviceCharge !== null ? `, ₹${values.serviceCharge}` : ''}.`, ctx.userId);
    }
    return row!;
  });
  if (updated.agentId && updated.agentId !== current.agentId) await notifyTicketAgent(db, updated, ctx.userId);
  return updated;
}

// ---- Status moves --------------------------------------------------------------------

const statusSchema = z.object({
  status: z.string(),
  note: z.string().default(''),
  resolutionType: z.string().nullable().optional(),
  resolutionNotes: z.string().default(''),
  exceptionNote: z.string().max(1000).default(''), // closing without verified service reports
});

export async function changeStatus(db: Db, ticketId: number, raw: unknown, ctx: Ctx) {
  const parsed = statusSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ status: 'Choose a status.' });
  const i = parsed.data;
  const t = await getTicket(db, ticketId);
  const to = i.status as TicketStatus;
  const now = ctx.now ?? new Date();
  if (!(TICKET_STATUSES as readonly string[]).includes(to)) throw invalid({ status: 'Choose a status.' });
  if (ctx.access && !canOnTicket(ctx.access, ctx.userId, t, 'read')) throw notFound('Ticket');
  if (ctx.access && allowedMoves(t.status).includes(to) && !canOnTicket(ctx.access, ctx.userId, t, actionForMove(t.status, to))) {
    throw notPermitted(ACTION_LABELS[actionForMove(t.status, to)], ctx.access);
  }
  if (!allowedMoves(t.status).includes(to)) {
    throw new HttpError(409, t.status === 'Cancelled' ? 'A Cancelled work order cannot be changed.' : `A work order can't move from ${t.status} to ${to}.`);
  }

  const note = i.note.trim();
  const f: Record<string, string> = {};
  const set: Partial<typeof tickets.$inferInsert> = { status: to, updatedBy: ctx.userId, updatedAt: now };
  let message = `Status: ${t.status} → ${to}.`;
  let reopened = false;

  if (to === 'Cancelled' && note.length < 5) f.note = 'Write why the work order is cancelled.';
  if (to === 'Resolved') {
    if (!(await isOption(db, 'resolutionTypes', i.resolutionType ?? ''))) f.resolutionType = 'Choose how it was resolved.';
    if (i.resolutionNotes.trim().length < 5) f.resolutionNotes = 'Write what was done.';
    set.resolutionType = i.resolutionType ?? null;
    set.resolutionNotes = i.resolutionNotes.trim();
    set.resolvedAt = now;
    message += ` ${i.resolutionType}: ${i.resolutionNotes.trim()}`;
  }
  if (to === 'Closed') {
    if (!t.feedbackAt) throw new HttpError(409, 'Record the customer feedback before closing. A work order never closes without feedback.');
    // Every completed visit needs a verified service report, or a recorded exception
    const { waiting, unverified } = await closeCheck(db, t.id);
    if (waiting.length) throw new HttpError(409, `Service report${waiting.length > 1 ? 's' : ''} for ${waiting.map((w) => w.no).join(', ')} must be verified (or corrected) before closing.`);
    if (unverified.length) {
      if (i.exceptionNote.trim().length < 10) {
        throw new HttpError(409, `Visit${unverified.length > 1 ? 's' : ''} ${unverified.map((w) => w.no).join(', ')} ha${unverified.length > 1 ? 've' : 's'} no verified service report. Write an exception note (why it can close without one) to close anyway.`, { exceptionNote: 'Why it can close without a verified service report.' });
      }
      message += ` Closed without verified service report (${unverified.map((w) => w.no).join(', ')}): ${i.exceptionNote.trim()}`;
    }
    set.closedAt = now;
  }
  if ((t.status === 'Resolved' || t.status === 'Closed') && to === 'In Progress') {
    if (t.status === 'Closed' && (!t.closedAt || now.getTime() - t.closedAt.getTime() > REOPEN_DAYS * 86_400_000)) {
      throw new HttpError(409, `Closed more than ${REOPEN_DAYS} days ago. Log a new work order and set Related Work Order to ${t.ticketNo}.`);
    }
    if (note.length < 5) f.note = 'Write what the customer says is still wrong.';
    reopened = true;
    Object.assign(set, { reopenCount: t.reopenCount + 1, resolvedAt: null, closedAt: null, resolutionType: null, feedbackRating: null, feedbackComment: '', feedbackAt: null, feedbackExperience: null, feedbackSource: null, feedbackBy: '' });
    message = `Reopened (${t.status} → In Progress).`;
  }
  if (Object.keys(f).length) throw invalid(f);

  // First response: leaving New (not by cancelling)
  if (t.status === 'New' && to !== 'Cancelled' && !t.firstResponseAt) set.firstResponseAt = now;

  // SLA pause only in "On Hold: Customer"
  const [rule] = await db.select().from(slaPolicyRules).where(and(eq(slaPolicyRules.policyId, t.slaPolicyId), eq(slaPolicyRules.priority, t.priority))).limit(1);
  const cal = await loadCalendar(db, ctx.timezone);
  if (to === 'On Hold: Customer') set.holdStartedAt = now;
  if (t.status === 'On Hold: Customer' && t.holdStartedAt && rule) {
    const paused = t.slaPausedMinutes + slaMinutesBetween(t.holdStartedAt, now, rule, cal);
    set.slaPausedMinutes = paused;
    set.holdStartedAt = null;
    set.resolutionDueAt = addSlaHours(t.createdAt, rule.resolutionHrs + paused / 60, rule, cal);
    message += ` SLA clock restarted; resolution now due ${istText(set.resolutionDueAt, ctx.timezone)}.`;
  }

  // Freeze the SLA status when the ticket stops
  const after = { ...t, ...set } as Ticket;
  set.slaStatus = slaStatusOf(after, rule, cal, now);

  return db.transaction(async (tx) => {
    const [row] = await tx.update(tickets).set(set).where(eq(tickets.id, ticketId)).returning();
    if (reopened) await tx.delete(ticketEngineerRatings).where(eq(ticketEngineerRatings.ticketId, ticketId));
    // Customer feedback link, made when the work order is resolved (one open link per work order)
    if (to === 'Resolved') await autoGenerate(tx, ticketId, ctx.userId);
    await log(tx, ticketId, 'Status change', note ? `${message} ${reopened || to === 'Cancelled' ? 'Reason' : 'Note'}: ${note}` : message, ctx.userId);
    return row!;
  });
}

// ---- Feedback and notes --------------------------------------------------------------

const NOTE_TYPES = ['Note', 'Call', 'WhatsApp', 'Email'] as const;

export async function addActivity(db: Db, ticketId: number, raw: unknown, ctx: Ctx) {
  const parsed = z.object({ activityType: z.string().default('Note'), message: z.string().default(''), isPublic: z.boolean().default(false) }).safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ message: 'Write the note.' });
  const t = await getTicket(db, ticketId);
  if (ctx.access && !canOnTicket(ctx.access, ctx.userId, t, 'read')) throw notFound('Ticket');
  if (ctx.access && !canWorkOnTicket(ctx.access, ctx.userId, t)) throw notPermitted('Write', ctx.access);
  const { activityType, isPublic } = parsed.data;
  const message = parsed.data.message.trim();
  const f: Record<string, string> = {};
  if (!(NOTE_TYPES as readonly string[]).includes(activityType)) f.activityType = 'Choose Note, Call, WhatsApp or Email.';
  if (!message) f.message = 'Write the note.';
  else if (message.length > 5000) f.message = 'At most 5000 characters.';
  if (Object.keys(f).length) throw invalid(f);
  const [row] = await db
    .insert(ticketActivities)
    .values({ ticketId, activityType, message, isPublic, userId: ctx.userId })
    .returning();
  return row!;
}

/** Ticket counts for the customer page tab. */
export async function ticketCounts(db: Db, customerId: number) {
  const [r] = await db
    .select({ total: count(), open: sql<number>`count(*) filter (where ${inArray(tickets.status, OPEN_STATUSES)})::int` })
    .from(tickets)
    .where(and(eq(tickets.customerId, customerId), isNull(tickets.deletedAt)));
  return { total: r?.total ?? 0, open: r?.open ?? 0 };
}

export { CHARGE_TYPES, COVERAGES, RESOLUTION_TYPES, TICKET_SOURCES, TICKET_STATUSES };
