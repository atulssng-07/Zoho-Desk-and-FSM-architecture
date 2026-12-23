import { recommend } from './recommend.service.js';
/**
 * Phase 2: Service calls (site visits), scheduling and dispatch, charges, approval, billing.
 *
 * Main rules:
 *  - number CALL-YYMM-#### (serial restarts each month)
 *  - a call is for one customer site; a "Complaint" call needs an open ticket, other types
 *    (AMC visit, installation, inspection, PM, warranty) may stand alone
 *  - from a ticket: customer, site, contact, category, subject, priority, coverage and AMC are copied;
 *    the ticket moves to "Visit Required" and both timelines get a line
 *  - scheduling: date today or later; optional time slot; one lead engineer, any helpers;
 *    engineers must be Active; with helpers the lead must be allowed to lead;
 *    a day full to Max Jobs per Day needs the "Overbook" permission and a reason;
 *    clashing time slots and non-working days are shown and must be confirmed
 *  - status moves follow a fixed list; a chargeable call needs customer approval before work starts;
 *    Completed needs work-done notes (and the actual charge for chargeable calls); Cancel needs a reason
 *  - charges: lines from the rate card, discount, GST; changing an approved estimate asks for approval again;
 *    locked once invoiced. Completing a call never creates an invoice by itself.
 */
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { assignmentAudits,
  APPROVAL_METHODS,
  appSettings,
  callActivities,
  callEngineers,
  CALL_STATUSES,
  CALL_TYPES,
  CHARGE_LINE_TYPES,
  chargeRates,
  contacts,
  customers,
  docCounters,
  engineers,
  engineerSkills,
  INVOICE_STATUSES,
  MATERIAL_STATUSES,
  PAYMENT_STATUSES,
  PRIORITIES,
  serviceCalls,
  serviceChargeLines,
  sites,
  skills,
  ticketActivities,
  ticketCategories,
  tickets,
  users,
  zones,
  type CallStatus,
  type ChargeType,
  type Coverage,
  type Priority,
  type ServiceCall,
  callReschedules,
  callVisitDays,
  LEAVE_REASONS,
  RESCHEDULE_BY,
} from '../db/schema.js';
import { ACTION_LABELS, level, type Access, type Action } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { loadCalendar } from '../sla/sla.service.js';
import { coverageFor, slaStatusOf } from '../tickets/tickets.service.js';
import { slaPolicyRules, visitVerifications } from '../db/schema.js';
import { newTrackToken } from '../maps/tracking.service.js';
import { notify } from '../notifications/notifications.service.js';
import { isOption, optionChecker } from '../options/options.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type CallCtx = { userId: number; access?: Access; timezone: string; today: string; now?: Date };

const OPEN: CallStatus[] = ['Pending Assignment', 'Scheduled', 'In Progress', 'Reschedule Required', 'Awaiting Material', 'Awaiting Approval'];
const REOPEN_DAYS = 7;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s: string) => DATE_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const r2 = (n: number) => Math.round(n * 100) / 100;
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const MOVES: Record<CallStatus, CallStatus[]> = {
  'Pending Assignment': ['Cancelled'],
  Scheduled: ['In Progress', 'Awaiting Material', 'Awaiting Approval', 'Cancelled'],
  'In Progress': ['Awaiting Material', 'Awaiting Approval', 'Completed', 'Cancelled'],
  // Engineer left with work pending: back to Scheduled only through Reschedule (new date + reason)
  'Reschedule Required': ['Cancelled'],
  'Awaiting Material': ['Scheduled', 'In Progress', 'Cancelled'],
  'Awaiting Approval': ['Scheduled', 'In Progress', 'Cancelled'],
  Completed: ['In Progress'],
  Cancelled: [],
};
export const allowedCallMoves = (s: CallStatus) => MOVES[s] ?? [];

function actionForCallMove(from: CallStatus, to: CallStatus): Action {
  if (to === 'Cancelled') return 'cancel';
  if (to === 'Awaiting Approval') return 'charges';
  if (to === 'Scheduled') return 'assign';
  void from;
  return 'complete';
}

// ---- Permissions on a call -------------------------------------------------------

export async function engineerUserIds(db: Db | Tx, callId: number) {
  const rows = await db.select({ userId: engineers.userId }).from(callEngineers).innerJoin(engineers, eq(engineers.id, callEngineers.engineerId)).where(eq(callEngineers.callId, callId));
  return rows.map((r) => r.userId).filter((x): x is number => !!x);
}

/** Own = created or coordinates the call, or is an engineer on it. */
async function ownsCall(db: Db | Tx, userId: number, c: Pick<ServiceCall, 'id' | 'createdBy' | 'coordinatorId'>) {
  if (c.createdBy === userId || c.coordinatorId === userId) return true;
  return (await engineerUserIds(db, c.id)).includes(userId);
}

export async function canOnCall(db: Db | Tx, ctx: { userId: number; access?: Access }, c: Pick<ServiceCall, 'id' | 'createdBy' | 'coordinatorId'>, action: Action) {
  if (!ctx.access) return true;
  const l = level(ctx.access, 'Service Call', action);
  if (l === 'all') return true;
  return l === 'own' && (await ownsCall(db, ctx.userId, c));
}

function refuseCall(ctx: CallCtx, action: Action): never {
  throw new HttpError(403, `Not permitted: ${ACTION_LABELS[action]} on this Service Call. Your roles: ${ctx.access?.roles.join(', ') || 'no role'}. Ask an Admin to change it in Role Permissions.`);
}

async function guard(db: Db, ctx: CallCtx, c: ServiceCall, action: Action) {
  if (!(await canOnCall(db, ctx, c, 'read'))) throw notFound('Service call');
  if (!(await canOnCall(db, ctx, c, action))) refuseCall(ctx, action);
}

// ---- Helpers -----------------------------------------------------------------------

export async function getCall(db: Db | Tx, id: number): Promise<ServiceCall> {
  const [c] = await db.select().from(serviceCalls).where(and(eq(serviceCalls.id, id), isNull(serviceCalls.deletedAt))).limit(1);
  if (!c) throw notFound('Service call');
  return c;
}

export async function log(tx: Db | Tx, call: Pick<ServiceCall, 'id' | 'ticketId' | 'callNo'>, activityType: string, message: string, userId: number | null, alsoTicket = false) {
  await tx.insert(callActivities).values({ callId: call.id, activityType, message, userId });
  if (alsoTicket && call.ticketId) {
    await tx.insert(ticketActivities).values({ ticketId: call.ticketId, activityType: 'System', message: `${call.callNo}: ${message}`, userId });
  }
}

async function nextCallNo(tx: Tx, today: string) {
  const key = `CALL-${today.slice(2, 4)}${today.slice(5, 7)}`;
  const [row] = await tx
    .insert(docCounters)
    .values({ key, last: 1 })
    .onConflictDoUpdate({ target: docCounters.key, set: { last: sql`${docCounters.last} + 1` } })
    .returning({ last: docCounters.last });
  return `${key}-${String(row!.last).padStart(4, '0')}`;
}

export async function defaultTaxRate(db: Db | Tx) {
  const [s] = await db.select().from(appSettings).where(eq(appSettings.key, 'default_tax_rate')).limit(1);
  const n = Number(s?.value ?? 18);
  return Number.isFinite(n) ? n : 18;
}

const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const slotText = (c: { scheduledDate: string | null; slotStart: string | null; slotEnd: string | null }) =>
  c.scheduledDate ? `${fmtDate(c.scheduledDate)}${c.slotStart ? ` ${c.slotStart}–${c.slotEnd}` : ' (whole day)'}` : 'not scheduled';

// ---- Notifications to the engineers on the call (and its coordinator) -----------------------

/** engineerId -> login user id (engineers without a login get nothing). */
async function engineerUsers(db: Db | Tx, engineerIds: number[]) {
  if (!engineerIds.length) return new Map<number, number>();
  const rows = await db.select({ id: engineers.id, userId: engineers.userId }).from(engineers).where(inArray(engineers.id, engineerIds));
  return new Map(rows.filter((r) => r.userId).map((r) => [r.id, r.userId!]));
}

async function placeText(db: Db | Tx, c: Pick<ServiceCall, 'customerId' | 'siteId'>) {
  const [r] = await db.select({ customer: customers.customerName, site: sites.siteName, city: sites.city }).from(sites).innerJoin(customers, eq(customers.id, sites.customerId)).where(eq(sites.id, c.siteId)).limit(1);
  return r ? `${r.customer} – ${r.site}, ${r.city}` : '';
}

/** Notify everyone on the call (engineers with a login, plus the coordinator) except the actor. */
async function notifyTeam(db: Db, c: ServiceCall, kind: string, title: string, body: string, actorId: number, includeCoordinator = true) {
  const team = await db.select({ engineerId: callEngineers.engineerId }).from(callEngineers).where(eq(callEngineers.callId, c.id));
  const users = await engineerUsers(db, team.map((t) => t.engineerId));
  await notify(db, [...users.values(), includeCoordinator ? c.coordinatorId : null], { kind, title, body, link: `/calls/${c.id}`, refModule: 'Call', refId: c.id }, actorId);
}

// ---- List, board, detail --------------------------------------------------------------

export type CallListQuery = {
  q?: string;
  status?: string; // a status, 'open', 'closed'
  callType?: string;
  priority?: string;
  coverage?: string;
  engineerId?: number;
  zoneId?: number;
  customerId?: number;
  siteId?: number;
  ticketId?: number;
  projectId?: string;
  from?: string;
  to?: string;
  unscheduled?: boolean;
  material?: string;
  approval?: string;
  invoice?: string;
  completedOn?: string; // completed on this date
  overdue?: boolean; // open, visit date passed
  today?: string;
  tz?: string;
  sort?: 'scheduled' | 'created';
  page: number;
  pageSize: number;
};

function listConditions(query: CallListQuery, viewer?: { userId: number; access: Access }) {
  const conds = [isNull(serviceCalls.deletedAt)];
  if (viewer) {
    const l = level(viewer.access, 'Service Call', 'read');
    if (l === 'own') {
      conds.push(
        or(
          eq(serviceCalls.createdBy, viewer.userId),
          eq(serviceCalls.coordinatorId, viewer.userId),
          sql`exists (select 1 from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = "service_calls"."id" and e.user_id = ${viewer.userId})`,
        )!,
      );
    } else if (!l) conds.push(sql`false`);
  }
  const q = query.q?.trim();
  if (q) {
    const p = likePattern(q);
    conds.push(or(ilike(serviceCalls.callNo, p), ilike(serviceCalls.subject, p), ilike(customers.customerName, p), ilike(sites.siteName, p), sql`exists (select 1 from tickets t where t.id = "service_calls"."ticket_id" and t.ticket_no ilike ${p})`)!);
  }
  if (query.status === 'open') conds.push(inArray(serviceCalls.status, OPEN));
  else if (query.status === 'closed') conds.push(notInArray(serviceCalls.status, OPEN));
  else if (query.status) conds.push(eq(serviceCalls.status, query.status as CallStatus));
  if (query.callType) conds.push(eq(serviceCalls.callType, query.callType));
  if (query.priority) conds.push(eq(serviceCalls.priority, query.priority as Priority));
  if (query.coverage) conds.push(eq(serviceCalls.coverage, query.coverage as Coverage));
  if (query.customerId) conds.push(eq(serviceCalls.customerId, query.customerId));
  if (query.projectId) conds.push(sql`exists (select 1 from tickets pt where pt.id = ${serviceCalls.ticketId} and pt.project_id = ${query.projectId})`);
  if (query.siteId) conds.push(eq(serviceCalls.siteId, query.siteId));
  if (query.ticketId) conds.push(eq(serviceCalls.ticketId, query.ticketId));
  if (query.zoneId) conds.push(eq(sites.zoneId, query.zoneId));
  if (query.engineerId) conds.push(sql`exists (select 1 from call_engineers ce where ce.call_id = "service_calls"."id" and ce.engineer_id = ${query.engineerId})`);
  if (query.from) conds.push(gte(serviceCalls.scheduledDate, query.from));
  if (query.to) conds.push(lte(serviceCalls.scheduledDate, query.to));
  // Waiting for a date: never scheduled, or left with work pending
  if (query.unscheduled) conds.push(or(isNull(serviceCalls.scheduledDate), eq(serviceCalls.status, 'Reschedule Required'))!);
  if (query.material) conds.push(eq(serviceCalls.materialStatus, query.material));
  if (query.approval) conds.push(eq(serviceCalls.approvalStatus, query.approval));
  if (query.invoice) conds.push(eq(serviceCalls.invoiceStatus, query.invoice as (typeof serviceCalls.$inferSelect)['invoiceStatus']));
  if (query.completedOn) conds.push(sql`(${serviceCalls.completedAt} at time zone ${query.tz ?? 'UTC'})::date = ${query.completedOn}::date`);
  if (query.overdue && query.today) conds.push(inArray(serviceCalls.status, OPEN), sql`${serviceCalls.scheduledDate} < ${query.today}::date`);
  return and(...conds);
}

const engineersOf = async (db: Db | Tx, callIds: number[]) =>
  callIds.length
    ? db
        .select({ callId: callEngineers.callId, engineerId: callEngineers.engineerId, isLead: callEngineers.isLead, name: engineers.engineerName, userId: engineers.userId })
        .from(callEngineers)
        .innerJoin(engineers, eq(engineers.id, callEngineers.engineerId))
        .where(inArray(callEngineers.callId, callIds))
        .orderBy(desc(callEngineers.isLead), asc(engineers.engineerName))
    : Promise.resolve([]);

export async function listCalls(db: Db, query: CallListQuery, timezone: string, viewer?: { userId: number; access: Access }) {
  const where = listConditions(query, viewer);
  const base = db
    .select({
      c: serviceCalls,
      customerName: customers.customerName,
      siteName: sites.siteName,
      city: sites.city,
      siteLat: sites.latitude,
      siteLng: sites.longitude,
      zone: zones.name,
      categoryName: ticketCategories.categoryName,
      contactName: contacts.contactName,
      contactMobile: contacts.mobile,
      ticketNo: tickets.ticketNo,
      ticket: tickets,
    })
    .from(serviceCalls)
    .innerJoin(customers, eq(customers.id, serviceCalls.customerId))
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .innerJoin(zones, eq(zones.id, sites.zoneId))
    .innerJoin(ticketCategories, eq(ticketCategories.id, serviceCalls.categoryId))
    .leftJoin(contacts, eq(contacts.id, serviceCalls.contactId))
    .leftJoin(tickets, eq(tickets.id, serviceCalls.ticketId));

  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(serviceCalls)
    .innerJoin(customers, eq(customers.id, serviceCalls.customerId))
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .where(where);

  const order =
    query.sort === 'created'
      ? [desc(serviceCalls.createdAt), desc(serviceCalls.id)]
      : [sql`${serviceCalls.scheduledDate} asc nulls first`, sql`${serviceCalls.slotStart} asc nulls last`, desc(serviceCalls.id)];
  const rows = await base.where(where).orderBy(...order).limit(query.pageSize).offset((query.page - 1) * query.pageSize);

  const team = await engineersOf(db, rows.map((r) => r.c.id));
  const cal = await loadCalendar(db, timezone);
  const ruleRows = rows.some((r) => r.ticket)
    ? await db.select().from(slaPolicyRules).where(inArray(slaPolicyRules.policyId, [...new Set(rows.filter((r) => r.ticket).map((r) => r.ticket!.slaPolicyId))]))
    : [];
  const now = new Date();
  const items = rows.map((r) => {
    const rule = r.ticket ? ruleRows.find((x) => x.policyId === r.ticket!.slaPolicyId && x.priority === r.ticket!.priority) : undefined;
    return {
      id: r.c.id,
      callNo: r.c.callNo,
      ticketId: r.c.ticketId,
      ticketNo: r.ticketNo,
      callType: r.c.callType,
      customerId: r.c.customerId,
      customerName: r.customerName,
      siteName: r.siteName,
      city: r.city,
      siteId: r.c.siteId,
      siteLat: r.siteLat,
      siteLng: r.siteLng,
      estHours: r.c.estHours,
      zone: r.zone,
      contactName: r.contactName,
      contactMobile: r.contactMobile,
      categoryName: r.categoryName,
      subject: r.c.subject,
      priority: r.c.priority,
      coverage: r.c.coverage,
      chargeType: r.c.chargeType,
      estimatedTotal: r.c.estimatedTotal,
      approvalStatus: r.c.approvalStatus,
      status: r.c.status,
      scheduledDate: r.c.scheduledDate,
      slotStart: r.c.slotStart,
      slotEnd: r.c.slotEnd,
      materialStatus: r.c.materialStatus,
      completedAt: r.c.completedAt,
      createdAt: r.c.createdAt,
      invoiceStatus: r.c.invoiceStatus,
      erpnextVisitRef: r.c.erpnextVisitRef,
      slaStatus: r.ticket ? slaStatusOf(r.ticket, rule, cal, now) : null,
      engineers: team.filter((e) => e.callId === r.c.id).map((e) => ({ id: e.engineerId, name: e.name, isLead: e.isLead })),
    };
  });
  return { items, page: query.page, pageSize: query.pageSize, total, pages: Math.max(1, Math.ceil(total / query.pageSize)) };
}

/** Reschedule history: every date change with who asked and why (newest first). */
export async function rescheduleHistory(db: Db, q: { from?: string; to?: string; requestedBy?: string; page: number }, timezone: string, viewer?: { userId: number; access: Access }) {
  const where = and(
    listConditions({ page: 1, pageSize: 1 }, viewer),
    q.from ? sql`(${callReschedules.createdAt} at time zone ${timezone})::date >= ${q.from}::date` : sql`true`,
    q.to ? sql`(${callReschedules.createdAt} at time zone ${timezone})::date <= ${q.to}::date` : sql`true`,
    q.requestedBy ? eq(callReschedules.requestedBy, q.requestedBy) : sql`true`,
  );
  const size = 50;
  const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(callReschedules).innerJoin(serviceCalls, eq(serviceCalls.id, callReschedules.callId)).innerJoin(customers, eq(customers.id, serviceCalls.customerId)).innerJoin(sites, eq(sites.id, serviceCalls.siteId)).where(where);
  const items = await db
    .select({
      id: callReschedules.id,
      callId: serviceCalls.id,
      callNo: serviceCalls.callNo,
      subject: serviceCalls.subject,
      status: serviceCalls.status,
      customerName: customers.customerName,
      siteName: sites.siteName,
      fromDate: callReschedules.fromDate,
      fromSlot: callReschedules.fromSlot,
      toDate: callReschedules.toDate,
      toSlot: callReschedules.toSlot,
      requestedBy: callReschedules.requestedBy,
      reason: callReschedules.reason,
      byName: users.fullName,
      createdAt: callReschedules.createdAt,
    })
    .from(callReschedules)
    .innerJoin(serviceCalls, eq(serviceCalls.id, callReschedules.callId))
    .innerJoin(customers, eq(customers.id, serviceCalls.customerId))
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .leftJoin(users, eq(users.id, callReschedules.userId))
    .where(where)
    .orderBy(desc(callReschedules.createdAt), desc(callReschedules.id))
    .limit(size)
    .offset((q.page - 1) * size);
  const byWho = await db
    .select({ requestedBy: callReschedules.requestedBy, n: count() })
    .from(callReschedules)
    .innerJoin(serviceCalls, eq(serviceCalls.id, callReschedules.callId))
    .innerJoin(customers, eq(customers.id, serviceCalls.customerId))
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .where(where)
    .groupBy(callReschedules.requestedBy);
  return { items, total, page: q.page, pages: Math.max(1, Math.ceil(total / size)), byWho };
}

/** Dispatch board: engineers x days, with their calls; plus the calls waiting for a date. */
export async function board(db: Db, input: { from: string; to: string; zoneId?: number }, timezone: string, viewer?: { userId: number; access: Access }) {
  if (!validDate(input.from) || !validDate(input.to) || input.to < input.from) throw invalid({ from: 'Choose a valid date range.' });
  const days = (Date.parse(input.to) - Date.parse(input.from)) / 86_400_000;
  if (days > 41) throw invalid({ to: 'At most 6 weeks at a time.' });

  const engs = await db
    .select({ id: engineers.id, name: engineers.engineerName, zoneId: engineers.baseZoneId, zone: zones.name, maxJobsPerDay: engineers.maxJobsPerDay, status: engineers.status, canLead: engineers.canLead })
    .from(engineers)
    .innerJoin(zones, eq(zones.id, engineers.baseZoneId))
    .where(and(isNull(engineers.deletedAt), ne(engineers.status, 'Left'), input.zoneId ? eq(engineers.baseZoneId, input.zoneId) : sql`true`))
    .orderBy(asc(zones.name), asc(engineers.engineerName));

  const scheduled = await listCalls(db, { from: input.from, to: input.to, status: '', page: 1, pageSize: 2000, zoneId: undefined }, timezone, viewer);
  const waiting = await listCalls(db, { unscheduled: true, status: 'open', page: 1, pageSize: 200, zoneId: input.zoneId, sort: 'created' }, timezone, viewer);
  return { from: input.from, to: input.to, engineers: engs, calls: scheduled.items.filter((c) => c.status !== 'Cancelled'), waiting: waiting.items };
}

export async function getCallDetail(db: Db, id: number, ctx: CallCtx) {
  const c = await getCall(db, id);
  if (!(await canOnCall(db, ctx, c, 'read'))) throw notFound('Service call');
  const one = async <T>(q: Promise<T[]>) => (await q)[0] ?? null;
  const [customer, site, contact, category, ticket, coordinator, parent] = await Promise.all([
    one(db.select({ id: customers.id, customerName: customers.customerName, status: customers.status }).from(customers).where(eq(customers.id, c.customerId))),
    one(db.select({ id: sites.id, siteCode: sites.siteCode, siteName: sites.siteName, address: sites.address, city: sites.city, latitude: sites.latitude, longitude: sites.longitude, geofenceM: sites.geofenceM, locationSource: sites.locationSource, locationSetAt: sites.locationSetAt, accessNotes: sites.accessNotes, zoneId: sites.zoneId, zone: zones.name }).from(sites).innerJoin(zones, eq(zones.id, sites.zoneId)).where(eq(sites.id, c.siteId))),
    c.contactId ? one(db.select({ id: contacts.id, contactName: contacts.contactName, mobile: contacts.mobile, designation: contacts.designation }).from(contacts).where(eq(contacts.id, c.contactId))) : null,
    one(db.select({ categoryName: ticketCategories.categoryName, skillId: ticketCategories.skillId, skillName: skills.name }).from(ticketCategories).leftJoin(skills, eq(skills.id, ticketCategories.skillId)).where(eq(ticketCategories.id, c.categoryId))),
    c.ticketId ? one(db.select({ id: tickets.id, ticketNo: tickets.ticketNo, status: tickets.status, resolutionDueAt: tickets.resolutionDueAt, serialNo: tickets.serialNo, warrantyStatus: sql<string | null>`${tickets.serialInfo}->>'warrantyStatus'`, projectId: tickets.projectId, projectName: sql<string | null>`(select ep.project_name from erp_projects ep where ep.name = ${tickets.projectId})`, projectKey: sql<number | null>`(select ep.id from erp_projects ep where ep.name = ${tickets.projectId})` }).from(tickets).where(eq(tickets.id, c.ticketId))) : null,
    c.coordinatorId ? one(db.select({ fullName: users.fullName, username: users.username }).from(users).where(eq(users.id, c.coordinatorId))) : null,
    c.parentCallId ? one(db.select({ id: serviceCalls.id, callNo: serviceCalls.callNo }).from(serviceCalls).where(eq(serviceCalls.id, c.parentCallId))) : null,
  ]);
  const team = await engineersOf(db, [c.id]);
  const lines = await db.select().from(serviceChargeLines).where(eq(serviceChargeLines.callId, id)).orderBy(asc(serviceChargeLines.sortOrder), asc(serviceChargeLines.id));
  const reschedules = await db.select({ id: callReschedules.id, fromDate: callReschedules.fromDate, fromSlot: callReschedules.fromSlot, toDate: callReschedules.toDate, toSlot: callReschedules.toSlot, requestedBy: callReschedules.requestedBy, reason: callReschedules.reason, createdAt: callReschedules.createdAt, byName: users.fullName }).from(callReschedules).leftJoin(users, eq(users.id, callReschedules.userId)).where(eq(callReschedules.callId, id)).orderBy(asc(callReschedules.id));
  const visitDays = await db.select().from(callVisitDays).where(eq(callVisitDays.callId, id)).orderBy(asc(callVisitDays.id));
  const followUps = await db.select({ id: serviceCalls.id, callNo: serviceCalls.callNo, status: serviceCalls.status }).from(serviceCalls).where(and(eq(serviceCalls.parentCallId, id), isNull(serviceCalls.deletedAt)));
  const timeline = await db
    .select({ id: callActivities.id, activityType: callActivities.activityType, message: callActivities.message, createdAt: callActivities.createdAt, userName: users.fullName, username: users.username })
    .from(callActivities)
    .leftJoin(users, eq(users.id, callActivities.userId))
    .where(eq(callActivities.callId, id))
    .orderBy(desc(callActivities.createdAt), desc(callActivities.id));
  const can = async (a: Action) => canOnCall(db, ctx, c, a);
  const allowed: CallStatus[] = [];
  for (const m of allowedCallMoves(c.status)) if (await can(actionForCallMove(c.status, m))) allowed.push(m);
  return {
    ...c,
    customer,
    site,
    contact,
    categoryName: category?.categoryName ?? '',
    skillId: category?.skillId ?? null,
    skillName: category?.skillName ?? null,
    ticket,
    coordinatorName: coordinator ? coordinator.fullName || coordinator.username : null,
    completedByName: c.completedBy ? await db.select({ n: sql<string>`coalesce(nullif(${users.fullName}, ''), ${users.username})` }).from(users).where(eq(users.id, c.completedBy)).then((r) => r[0]?.n ?? null) : null,
    parentCall: parent,
    followUps,
    engineers: await (async () => {
      const trips = await db.select({ engineerId: callEngineers.engineerId, onTheWayAt: callEngineers.onTheWayAt, reachedAt: callEngineers.reachedAt, reachedDistanceM: callEngineers.reachedDistanceM, userId: engineers.userId, lystlocId: engineers.lystlocEmployeeId }).from(callEngineers).innerJoin(engineers, eq(engineers.id, callEngineers.engineerId)).where(eq(callEngineers.callId, c.id));
      const by = new Map(trips.map((t) => [t.engineerId, t]));
      // Lystloc check of this visit (VERIFIED / FLAGGED / UNVERIFIED / NEEDS_REVIEW), once check-ins came in
      const ver = await db.select({ engineerId: visitVerifications.engineerId, status: visitVerifications.status, distanceM: visitVerifications.distanceM, geofenceM: visitVerifications.geofenceM, reviewed: sql<boolean>`${visitVerifications.reviewedAt} is not null` }).from(visitVerifications).where(eq(visitVerifications.callId, c.id));
      const vBy = new Map(ver.map((v) => [v.engineerId, v]));
      return team.map((e) => ({ id: e.engineerId, name: e.name, isLead: e.isLead, onTheWayAt: by.get(e.engineerId)?.onTheWayAt ?? null, reachedAt: by.get(e.engineerId)?.reachedAt ?? null, reachedDistanceM: by.get(e.engineerId)?.reachedDistanceM ?? null, isMe: by.get(e.engineerId)?.userId === ctx.userId, lystlocId: by.get(e.engineerId)?.lystlocId ?? '', verification: vBy.get(e.engineerId) ?? null }));
    })(),
    lines,
    totals: totalsOf(lines, c.taxRate),
    timeline,
    allowedMoves: allowed,
    reschedules,
    visitDays,
    can: {
      write: await can('write'),
      assign: await can('assign'),
      overbook: await can('overbook'),
      charges: await can('charges'),
      approve: await can('approve'),
      billing: await can('billing'),
      cancel: await can('cancel'),
      complete: await can('complete'),
    },
  };
}

// ---- Charges -------------------------------------------------------------------------

type Line = { lineType: string; qty: number; rate: number; amount: number };
export function totalsOf(lines: Line[], taxRate: number) {
  const gross = r2(lines.filter((l) => l.lineType !== 'Discount').reduce((s, l) => s + l.amount, 0));
  const discount = r2(lines.filter((l) => l.lineType === 'Discount').reduce((s, l) => s + l.amount, 0));
  const taxable = r2(gross - discount);
  const tax = r2((taxable * taxRate) / 100);
  return { gross, discount, taxable, taxRate, tax, total: r2(taxable + tax) };
}

/** Free types follow the coverage; a chargeable type must be in Dropdown Options → Charge Type (or the one the call already has). */
const chargeForCoverage = (coverage: Coverage, wanted: string | null | undefined, ok: (v: unknown) => boolean): ChargeType | null =>
  coverage === 'Warranty' ? 'Free (Warranty)' : coverage === 'AMC' ? 'Free (AMC)' : ok(wanted) ? (wanted as ChargeType) : null;

// ---- Create ------------------------------------------------------------------------------

const id = z.union([z.number(), z.string()]).nullable().optional();
const createSchema = z.object({
  ticketId: id,
  parentCallId: id,
  callType: z.string().default(''),
  customerId: id,
  siteId: id,
  contactId: id,
  categoryId: id,
  subject: z.string().default(''),
  description: z.string().default(''),
  priority: z.string().default(''),
  estHours: id,
});
const intId = (v: unknown) => {
  const n = v === undefined || v === null || v === '' ? NaN : Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export async function createCall(db: Db, raw: unknown, ctx: CallCtx) {
  const parsed = createSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};

  if (!(await isOption(db, 'callTypes', i.callType))) f.callType = 'Choose the call type.';
  const ticketId = intId(i.ticketId);
  const [ticket] = ticketId ? await db.select().from(tickets).where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt))).limit(1) : [];
  if (ticketId && !ticket) f.ticketId = 'Work Order not found.';
  if (ticket && ['Resolved', 'Closed', 'Cancelled'].includes(ticket.status)) f.ticketId = `${ticket.ticketNo} is ${ticket.status}. Reopen it to plan another visit.`;
  if (i.callType === 'Complaint' && !ticketId) f.ticketId = 'A complaint visit comes from a work order. Open the work order and use "Plan a visit".';

  // From the ticket, or chosen
  const customerId = ticket?.customerId ?? intId(i.customerId);
  const siteId = ticket?.siteId ?? intId(i.siteId);
  const categoryId = ticket?.categoryId ?? intId(i.categoryId);
  const [customer] = customerId ? await db.select().from(customers).where(and(eq(customers.id, customerId), isNull(customers.deletedAt))).limit(1) : [];
  if (!customer) f.customerId = 'Choose the customer.';
  const [site] = siteId && customer ? await db.select().from(sites).where(and(eq(sites.id, siteId), eq(sites.customerId, customer.id), isNull(sites.deletedAt))).limit(1) : [];
  if (!site) f.siteId = "Choose one of this customer's sites.";
  else if (site.status !== 'Active') f.siteId = 'This site is Inactive.';
  const contactId = intId(i.contactId) ?? ticket?.contactId ?? null;
  if (contactId && customer) {
    const [ct] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.customerId, customer.id), isNull(contacts.deletedAt))).limit(1);
    if (!ct) f.contactId = "Choose one of this customer's contacts.";
  }
  const [category] = categoryId ? await db.select().from(ticketCategories).where(and(eq(ticketCategories.id, categoryId), isNull(ticketCategories.parentId), isNull(ticketCategories.deletedAt))).limit(1) : [];
  if (!category) f.categoryId = 'Choose a category.';

  const subject = (i.subject.trim() || ticket?.subject || '').replace(/\s+/g, ' ');
  if (!subject) f.subject = 'Subject is required.';
  else if (subject.length > 120) f.subject = 'At most 120 characters.';
  const description = i.description.trim() || ticket?.description || '';
  const priority = (i.priority || ticket?.priority || '') as Priority;
  if (!(PRIORITIES as readonly string[]).includes(priority)) f.priority = 'Choose P1, P2, P3 or P4.';
  const estHours = i.estHours === null || i.estHours === undefined || i.estHours === '' ? category?.estHours ?? null : Number(i.estHours);
  if (estHours !== null && (!Number.isFinite(estHours) || estHours <= 0 || estHours > 200)) f.estHours = 'Hours: more than 0, up to 200.';

  const parentCallId = intId(i.parentCallId);
  if (parentCallId) {
    const [p] = await db.select().from(serviceCalls).where(and(eq(serviceCalls.id, parentCallId), isNull(serviceCalls.deletedAt))).limit(1);
    if (!p) f.parentCallId = 'Earlier call not found.';
    else if (p.siteId !== siteId) f.parentCallId = 'A follow-up must be for the same site.';
  }
  if (Object.keys(f).length) throw invalid(f);

  // Coverage: the ticket's; else worked out for the site and category
  let coverage: Coverage;
  let amcId: number | null;
  let chargeType: ChargeType;
  if (ticket) {
    coverage = ticket.coverage;
    amcId = ticket.amcId;
    chargeType = ticket.chargeType;
  } else {
    const cov = await coverageFor(db, { customerId: customer!.id, siteId: site!.id, categoryId: category!.id, assetIds: [] }, ctx.today);
    coverage = i.callType === 'Warranty' ? 'Warranty' : cov.autoCoverage;
    amcId = cov.amcId;
    chargeType = chargeForCoverage(coverage, 'Visit charge', () => true)!;
  }
  const free = coverage !== 'Chargeable';
  const taxRate = await defaultTaxRate(db);

  return db.transaction(async (tx) => {
    const [c] = await tx
      .insert(serviceCalls)
      .values({
        callNo: await nextCallNo(tx, ctx.today),
        trackToken: newTrackToken(), // customer's live-tracking link, made with the call
        ticketId: ticket?.id ?? null,
        parentCallId,
        callType: i.callType,
        customerId: customer!.id,
        siteId: site!.id,
        contactId,
        categoryId: category!.id,
        subject,
        description,
        priority,
        coverage,
        amcId,
        chargeType,
        taxRate,
        estHours,
        approvalStatus: free ? 'Not needed' : 'Pending',
        invoiceStatus: free ? 'Not billable' : 'Not invoiced',
        paymentStatus: free ? 'Not applicable' : 'Unpaid',
        coordinatorId: ctx.userId,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })
      .returning();
    const call = c!;
    // A chargeable ticket's service charge becomes the first estimate line
    if (!free && ticket?.serviceCharge) {
      await tx.insert(serviceChargeLines).values({ callId: call.id, lineType: 'Visit charge', description: 'From the work order', qty: 1, rate: ticket.serviceCharge, amount: ticket.serviceCharge });
      await tx.update(serviceCalls).set({ estimatedTotal: totalsOf([{ lineType: 'Visit charge', qty: 1, rate: ticket.serviceCharge, amount: ticket.serviceCharge }], taxRate).total }).where(eq(serviceCalls.id, call.id));
    }
    await log(tx, call, 'System', `Call created (${i.callType}). ${coverage}${free ? '' : ' – customer approval of the charge is needed before work starts'}.`, ctx.userId);
    if (ticket) {
      await tx.insert(ticketActivities).values({ ticketId: ticket.id, activityType: 'System', message: `Site visit planned: ${call.callNo}.`, userId: ctx.userId });
      if (['New', 'Acknowledged', 'In Progress'].includes(ticket.status)) {
        await tx.update(tickets).set({ status: 'Visit Required', firstResponseAt: ticket.firstResponseAt ?? new Date(), updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(tickets.id, ticket.id));
        await tx.insert(ticketActivities).values({ ticketId: ticket.id, activityType: 'Status change', message: `Status: ${ticket.status} → Visit Required (visit ${call.callNo} planned).`, userId: ctx.userId });
      }
    }
    return (await getCall(tx, call.id))!;
  });
}

// ---- Edit details --------------------------------------------------------------------------

const updateSchema = z.object({
  subject: z.string().default(''),
  description: z.string().default(''),
  contactId: id,
  priority: z.string().default(''),
  estHours: id,
  materialStatus: z.string().default('Not required'),
  materialNotes: z.string().default(''),
  coordinatorId: id,
  erpnextVisitRef: z.string().default(''),
});

export async function updateCall(db: Db, callId: number, raw: unknown, ctx: CallCtx) {
  const c = await getCall(db, callId);
  await guard(db, ctx, c, 'write');
  if (c.status === 'Cancelled') throw new HttpError(409, 'A Cancelled call cannot be edited.');
  const parsed = updateSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  const subject = i.subject.trim().replace(/\s+/g, ' ');
  if (!subject) f.subject = 'Subject is required.';
  else if (subject.length > 120) f.subject = 'At most 120 characters.';
  if (!(PRIORITIES as readonly string[]).includes(i.priority)) f.priority = 'Choose P1, P2, P3 or P4.';
  if (!(MATERIAL_STATUSES as readonly string[]).includes(i.materialStatus)) f.materialStatus = 'Choose a material status.';
  if ((i.materialStatus === 'Required' || i.materialStatus === 'Pending') && i.materialNotes.trim().length < 3) f.materialNotes = 'Write which material is needed.';
  const contactId = intId(i.contactId);
  if (contactId) {
    const [ct] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.customerId, c.customerId), isNull(contacts.deletedAt))).limit(1);
    if (!ct) f.contactId = "Choose one of this customer's contacts.";
  }
  const estHours = i.estHours === null || i.estHours === undefined || i.estHours === '' ? null : Number(i.estHours);
  if (estHours !== null && (!Number.isFinite(estHours) || estHours <= 0 || estHours > 200)) f.estHours = 'Hours: more than 0, up to 200.';
  const coordinatorId = intId(i.coordinatorId);
  if (coordinatorId) {
    const [u] = await db.select().from(users).where(eq(users.id, coordinatorId)).limit(1);
    if (!u || (!u.isActive && coordinatorId !== c.coordinatorId)) f.coordinatorId = 'Choose an active user.';
  }
  if (i.erpnextVisitRef.length > 140) f.erpnextVisitRef = 'At most 140 characters.';
  if (Object.keys(f).length) throw invalid(f);

  const changes: string[] = [];
  if (subject !== c.subject) changes.push(`Subject: ${subject}`);
  if (i.description.trim() !== c.description) changes.push('Job details changed');
  if (i.priority !== c.priority) changes.push(`Priority ${c.priority} → ${i.priority}`);
  if (i.materialStatus !== c.materialStatus || i.materialNotes.trim() !== c.materialNotes) changes.push(`Material: ${i.materialStatus}${i.materialNotes.trim() ? ` (${i.materialNotes.trim()})` : ''}`);
  if (contactId !== c.contactId) changes.push('Contact person changed');
  const saved = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(serviceCalls)
      .set({ subject, description: i.description.trim(), contactId, priority: i.priority as Priority, estHours, materialStatus: i.materialStatus, materialNotes: i.materialNotes.trim(), coordinatorId, erpnextVisitRef: i.erpnextVisitRef.trim(), updatedBy: ctx.userId, updatedAt: new Date() })
      .where(eq(serviceCalls.id, callId))
      .returning();
    if (i.materialStatus !== c.materialStatus) await log(tx, c, 'Material', `Material: ${c.materialStatus} → ${i.materialStatus}${i.materialNotes.trim() ? ` (${i.materialNotes.trim()})` : ''}.`, ctx.userId, true);
    if (i.priority !== c.priority) await log(tx, c, 'System', `Priority ${c.priority} → ${i.priority}.`, ctx.userId);
    return row!;
  });
  if (changes.length) await notifyTeam(db, saved, 'call.updated', `Job updated: ${c.callNo}`, changes.join('. ') + '.', ctx.userId, false);
  return saved;
}

// ---- Scheduling and dispatch ---------------------------------------------------------------

const scheduleSchema = z.object({
  scheduledDate: z.string().nullable().optional(),
  slotStart: z.string().nullable().optional(),
  slotEnd: z.string().nullable().optional(),
  leadEngineerId: id,
  helperIds: z.array(z.union([z.number(), z.string()])).max(10).default([]),
  overbookReason: z.string().default(''),
  /** Why an engineer the recommendation does not qualify (no skill match) is assigned anyway. */
  skillOverrideReason: z.string().default(''),
  confirmWarnings: z.boolean().default(false),
  // Needed when a visit that already had a date moves (who asked, why)
  requestedBy: z.string().default(''),
  reason: z.string().default(''),
});

type Warning = { kind: 'conflict' | 'holiday' | 'leave'; message: string };

/** How many calls each engineer has on a date (not cancelled), leaving out one call. */
export async function loads(db: Db | Tx, date: string, engineerIds: number[], exceptCallId?: number) {
  if (!engineerIds.length) return new Map<number, { n: number; slots: { callNo: string; start: string | null; end: string | null }[] }>();
  const rows = await db
    .select({ engineerId: callEngineers.engineerId, callNo: serviceCalls.callNo, start: serviceCalls.slotStart, end: serviceCalls.slotEnd })
    .from(callEngineers)
    .innerJoin(serviceCalls, eq(serviceCalls.id, callEngineers.callId))
    .where(and(inArray(callEngineers.engineerId, engineerIds), eq(serviceCalls.scheduledDate, date), ne(serviceCalls.status, 'Cancelled'), isNull(serviceCalls.deletedAt), exceptCallId ? ne(serviceCalls.id, exceptCallId) : sql`true`));
  const m = new Map<number, { n: number; slots: { callNo: string; start: string | null; end: string | null }[] }>();
  for (const id of engineerIds) m.set(id, { n: 0, slots: [] });
  for (const r of rows) {
    const e = m.get(r.engineerId)!;
    e.n++;
    e.slots.push({ callNo: r.callNo, start: r.start, end: r.end });
  }
  return m;
}

export async function scheduleCall(db: Db, callId: number, raw: unknown, ctx: CallCtx) {
  const c = await getCall(db, callId);
  await guard(db, ctx, c, 'assign');
  if (c.status === 'Completed' || c.status === 'Cancelled') throw new HttpError(409, `A ${c.status} call cannot be rescheduled.`);
  const parsed = scheduleSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;

  // Clearing the schedule: back to the queue
  if (!i.scheduledDate && !intId(i.leadEngineerId)) {
    if (c.status !== 'Scheduled' && c.status !== 'Pending Assignment') throw new HttpError(409, `A call that is ${c.status} keeps its schedule.`);
    const oldUsers = await engineerUsers(db, (await engineersOf(db, [callId])).map((e) => e.engineerId));
    const row = await db.transaction(async (tx) => {
      const [r] = await tx.update(serviceCalls).set({ scheduledDate: null, slotStart: null, slotEnd: null, status: 'Pending Assignment', updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(serviceCalls.id, callId)).returning();
      await tx.delete(callEngineers).where(eq(callEngineers.callId, callId));
      await log(tx, c, 'Scheduling', 'Schedule and engineers removed; back to Pending Assignment.', ctx.userId, true);
      return r!;
    });
    await notify(db, [...oldUsers.values()], { kind: 'call.removed', title: `Job removed: ${c.callNo}`, body: `You are no longer on this job (${await placeText(db, c)}).`, link: `/calls/${c.id}`, refModule: 'Call', refId: c.id }, ctx.userId);
    return row;
  }

  const f: Record<string, string> = {};
  const date = i.scheduledDate ?? '';
  if (!validDate(date)) f.scheduledDate = 'Choose a date.';
  else if (date < ctx.today && date !== c.scheduledDate) f.scheduledDate = 'The date is in the past.';
  const start = i.slotStart || null;
  const end = i.slotEnd || null;
  if ((start && !end) || (!start && end)) f.slotStart = 'Give both start and end, or neither (whole day).';
  else if (start && (!TIME_RE.test(start) || !TIME_RE.test(end!))) f.slotStart = 'Use HH:MM, e.g. 10:30.';
  else if (start && end! <= start) f.slotEnd = 'End must be after start.';

  const leadId = intId(i.leadEngineerId);
  const helperIds = [...new Set(i.helperIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))].filter((h) => h !== leadId);
  if (!leadId) f.leadEngineerId = 'Choose the lead engineer.';
  const allIds = leadId ? [leadId, ...helperIds] : helperIds;
  const team = allIds.length ? await db.select().from(engineers).where(and(inArray(engineers.id, allIds), isNull(engineers.deletedAt))) : [];
  if (team.length !== allIds.length) f.leadEngineerId = 'Choose engineers from the list.';
  const notActive = team.filter((e) => e.status !== 'Active');
  if (notActive.length) f.leadEngineerId = `${notActive.map((e) => `${e.engineerName} (${e.status})`).join(', ')} cannot be assigned.`;
  // Reschedule: the date or time of a planned visit changes, or work was left pending
  const newSlot = start ? `${start}–${end}` : '';
  const oldSlot = c.slotStart ? `${c.slotStart}–${c.slotEnd}` : '';
  const isReschedule = c.status === 'Reschedule Required' || (c.scheduledDate !== null && (c.scheduledDate !== date || oldSlot !== newSlot));
  const reason = i.reason.trim();
  if (isReschedule && !f.scheduledDate) {
    if (!(RESCHEDULE_BY as readonly string[]).includes(i.requestedBy)) f.requestedBy = 'Who asked for the new date: Customer, Engineer or Office?';
    if (reason.length < 5) f.reason = 'Write why the visit is rescheduled.';
  }
  const lead = team.find((e) => e.id === leadId);
  if (lead && helperIds.length && !lead.canLead) f.leadEngineerId = `${lead.engineerName} is not set as "Can lead a job". Choose another lead.`;
  if (Object.keys(f).length) throw invalid(f);

  // Day capacity
  const load = await loads(db, date, allIds, callId);
  const full = team.filter((e) => (load.get(e.id)?.n ?? 0) + 1 > e.maxJobsPerDay);
  let overbookNote = '';
  if (full.length) {
    const text = full.map((e) => `${e.engineerName} already has ${load.get(e.id)!.n} of ${e.maxJobsPerDay} jobs on ${fmtDate(date)}`).join('; ');
    if (!(await canOnCall(db, ctx, c, 'overbook'))) throw new HttpError(409, `${text}. Choose another engineer or day, or ask someone with the Overbook permission.`, { overbook: text });
    if (i.overbookReason.trim().length < 5) throw invalid({ overbookReason: `${text}. Give a reason to overbook.` });
    overbookNote = ` Overbooked (${text}). Reason: ${i.overbookReason.trim()}`;
  }

  // Skills: an engineer the recommendation does not qualify (no matching skill) needs the Override right, and a reason
  // (Settings → Engineer Recommendation). Categories with no skill linked can't be checked and don't block.
  const subcategoryId = c.ticketId ? ((await db.select({ s: tickets.subcategoryId }).from(tickets).where(eq(tickets.id, c.ticketId)).limit(1))[0]?.s ?? null) : null;
  const rec = await recommend(db, { siteId: c.siteId, categoryId: c.categoryId, subcategoryId, date, slotStart: start, slotEnd: end, exceptCallId: callId, today: ctx.today });
  const recOf = (id: number) => rec.engineers.find((r) => r.id === id);
  const alreadyOn = new Set((await engineersOf(db, [callId])).map((e) => e.engineerId));
  const unqualified = rec.enabled ? team.filter((e) => !alreadyOn.has(e.id) && recOf(e.id) && !recOf(e.id)!.qualified && recOf(e.id)!.match !== 'Unknown') : [];
  let skillNote = '';
  if (unqualified.length) {
    const text = unqualified.map((e) => `${e.engineerName}: ${recOf(e.id)!.cautions.find((x) => /skill/i.test(x)) ?? recOf(e.id)!.matchLabel}`).join(' ');
    if (!rec.settings.allowOverride) throw new HttpError(409, `${text} Assigning engineers without the skill is switched off (Settings → Engineer Recommendation).`, { skillOverride: text });
    if (!(await canOnCall(db, ctx, c, 'override'))) throw new HttpError(409, `${text} Choose a qualified engineer, or ask someone with the "Override skill recommendation" permission.`, { skillOverride: text });
    if (rec.settings.requireReason && i.skillOverrideReason.trim().length < 5) throw invalid({ skillOverrideReason: `${text} Give a reason to assign anyway.` });
    skillNote = ` Skill recommendation overridden (${unqualified.map((e) => e.engineerName).join(', ')})${i.skillOverrideReason.trim() ? `. Reason: ${i.skillOverrideReason.trim()}` : ''}.`;
  }

  // Warnings the coordinator must confirm
  const warnings: Warning[] = [];
  if (start) {
    for (const e of team) {
      for (const s of load.get(e.id)?.slots ?? []) {
        if (s.start && s.end && s.start < end! && start < s.end) warnings.push({ kind: 'conflict', message: `${e.engineerName} has ${s.callNo} at ${s.start}–${s.end}.` });
      }
    }
  }
  const cal = await loadCalendar(db, ctx.timezone);
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (cal.holidays.has(date)) warnings.push({ kind: 'holiday', message: `${fmtDate(date)} is a holiday.` });
  else if (!cal.days.find((d) => d.dayOfWeek === dow)?.isWorking) warnings.push({ kind: 'holiday', message: `${fmtDate(date)} is not a working day.` });
  if (warnings.length && !i.confirmWarnings) throw new HttpError(409, 'Please check before scheduling:', undefined, { warnings });

  const before = slotText(c);
  const oldTeam = await engineersOf(db, [callId]);
  const saved = await db.transaction(async (tx) => {
    const status: CallStatus = c.status === 'Pending Assignment' || c.status === 'Reschedule Required' ? 'Scheduled' : c.status;
    if (isReschedule) {
      await tx.insert(callReschedules).values({ callId, fromDate: c.scheduledDate, fromSlot: oldSlot, toDate: date, toSlot: newSlot, requestedBy: i.requestedBy, reason, userId: ctx.userId });
    }
    const [row] = await tx.update(serviceCalls).set({ scheduledDate: date, slotStart: start, slotEnd: end, status, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(serviceCalls.id, callId)).returning();
    // Engineers who stay keep when they were first assigned and their trip times (for performance figures)
    const kept = new Map((await tx.select().from(callEngineers).where(eq(callEngineers.callId, callId))).map((r) => [r.engineerId, r]));
    await tx.delete(callEngineers).where(eq(callEngineers.callId, callId));
    await tx.insert(callEngineers).values(
      allIds.map((engineerId) => {
        const old = kept.get(engineerId);
        return { callId, engineerId, isLead: engineerId === leadId, ...(old ? { assignedAt: old.assignedAt, onTheWayAt: old.onTheWayAt, reachedAt: old.reachedAt, reachedDistanceM: old.reachedDistanceM } : {}) };
      }),
    );
    const names = `${lead!.engineerName}${helperIds.length ? ` with ${team.filter((e) => e.id !== leadId).map((e) => e.engineerName).join(', ')}` : ''}`;
    const after = slotText({ scheduledDate: date, slotStart: start, slotEnd: end });
    const wasPlanned = c.scheduledDate !== null;
    const teamChanged = oldTeam.map((e) => e.engineerId).sort().join() !== [...allIds].sort().join() || oldTeam.find((e) => e.isLead)?.engineerId !== leadId;
    const message = !wasPlanned
      ? `Scheduled for ${after}, ${names}.`
      : `${isReschedule ? `Rescheduled from ${before} to ${after} (asked by ${i.requestedBy}: ${reason}). ` : ''}${teamChanged ? `Engineers: ${names}.` : ''}`.trim();
    // Assignment audit: how each engineer ranked at this moment
    const fresh = allIds.filter((x) => !alreadyOn.has(x) || !oldTeam.length || teamChanged);
    if (fresh.length)
      await tx.insert(assignmentAudits).values(
        fresh.map((engineerId) => {
          const r = recOf(engineerId);
          return {
            callId,
            ticketId: c.ticketId,
            engineerId,
            isLead: engineerId === leadId,
            rank: r?.rank ?? null,
            score: rec.enabled ? (r?.score ?? null) : null,
            match: r?.match ?? '',
            availability: r?.availability ?? '',
            reasons: [...(r?.reasons ?? []), ...(r?.cautions ?? [])],
            overrideReason: unqualified.some((u) => u.id === engineerId) ? i.skillOverrideReason.trim() || '(no reason required)' : '',
            assignedBy: ctx.userId,
          };
        }),
      );
    await log(tx, c, 'Scheduling', `${message || 'Schedule saved (no change).'}${overbookNote}${skillNote}${warnings.length ? ` Confirmed: ${warnings.map((w) => w.message).join(' ')}` : ''}`, ctx.userId, true);
    return row!;
  });

  // Tell the engineers: new job, removed, or rescheduled
  const after = slotText({ scheduledDate: date, slotStart: start, slotEnd: end });
  const place = await placeText(db, c);
  const users = await engineerUsers(db, [...new Set([...allIds, ...oldTeam.map((e) => e.engineerId)])]);
  const oldIds = new Set(oldTeam.map((e) => e.engineerId));
  const base = { link: `/calls/${c.id}`, refModule: 'Call', refId: c.id };
  for (const e of team) {
    const role = e.id === leadId ? 'lead engineer' : 'helper';
    if (!oldIds.has(e.id)) {
      await notify(db, [users.get(e.id)], { ...base, kind: 'call.assigned', title: `New job: ${c.callNo} (${c.priority})`, body: `${after} · ${place} · ${c.subject}. You are the ${role}.` }, ctx.userId);
    } else if (before !== after || isReschedule) {
      await notify(db, [users.get(e.id)], { ...base, kind: 'call.rescheduled', title: `Job rescheduled: ${c.callNo}`, body: `Now ${after}${before !== after ? ` (was ${before})` : ''} · ${place}.${reason ? ` Reason: ${reason}` : ''}` }, ctx.userId);
    } else if ((oldTeam.find((o) => o.engineerId === e.id)?.isLead ?? false) !== (e.id === leadId)) {
      await notify(db, [users.get(e.id)], { ...base, kind: 'call.updated', title: `Job updated: ${c.callNo}`, body: `You are now the ${role} · ${after} · ${place}.` }, ctx.userId);
    }
  }
  const removed = oldTeam.filter((o) => !allIds.includes(o.engineerId)).map((o) => users.get(o.engineerId));
  await notify(db, removed, { ...base, kind: 'call.removed', title: `Job removed: ${c.callNo}`, body: `You are no longer on this job (${place}, ${before}).` }, ctx.userId);
  return saved;
}

// ---- Leave for today (work pending) ----------------------------------------------------

const leaveSchema = z.object({
  workDone: z.string().default(''),
  pendingWork: z.string().default(''),
  reason: z.string().default(''),
  note: z.string().default(''),
});

/**
 * The visit could not be finished today: the engineer (or coordinator) records what
 * was done and what is pending. The call waits in "Reschedule Required" until the
 * coordinator gives a new date. The day is kept in the visit log; travel claims stay.
 */
export async function leaveCall(db: Db, callId: number, raw: unknown, ctx: CallCtx) {
  const c = await getCall(db, callId);
  await guard(db, ctx, c, 'complete');
  const parsed = leaveSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const team = await db
    .select({ engineerId: callEngineers.engineerId, name: engineers.engineerName, reachedAt: callEngineers.reachedAt, userId: engineers.userId })
    .from(callEngineers)
    .innerJoin(engineers, eq(engineers.id, callEngineers.engineerId))
    .where(eq(callEngineers.callId, callId))
    .orderBy(desc(callEngineers.isLead), asc(engineers.engineerName));
  const reached = team.filter((t) => t.reachedAt);
  if (!(c.status === 'In Progress' || (c.status === 'Scheduled' && reached.length))) {
    throw new HttpError(409, c.status === 'Scheduled' ? 'Press "Reached site" or start the work first. To move a visit that has not started, use Reschedule.' : `A ${c.status} call cannot be left for another day.`);
  }
  const f: Record<string, string> = {};
  if (!(LEAVE_REASONS as readonly string[]).includes(i.reason)) f.reason = 'Why is the work not finished today?';
  if (i.pendingWork.trim().length < 5) f.pendingWork = 'Write what is still to be done.';
  if (c.status === 'In Progress' && i.workDone.trim().length < 5) f.workDone = 'Write what was done today.';
  if (i.workDone.length > 4000 || i.pendingWork.length > 4000 || i.note.length > 2000) f.form = 'Text is too long.';
  if (Object.keys(f).length) throw invalid(f);

  const firstReach = reached.map((t) => t.reachedAt!.getTime()).sort()[0];
  const row = await db.transaction(async (tx) => {
    await tx.insert(callVisitDays).values({
      callId,
      visitDate: c.scheduledDate ?? ctx.today,
      engineerNames: team.map((t) => t.name).join(', '),
      reachedAt: firstReach ? new Date(firstReach) : null,
      workDone: i.workDone.trim(),
      pendingWork: i.pendingWork.trim(),
      reason: i.reason,
      note: i.note.trim(),
      userId: ctx.userId,
    });
    const [r] = await tx.update(serviceCalls).set({ status: 'Reschedule Required', updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(serviceCalls.id, callId)).returning();
    // Next visit starts a new trip
    await tx.update(callEngineers).set({ onTheWayAt: null, reachedAt: null, reachedDistanceM: null }).where(eq(callEngineers.callId, callId));
    await log(
      tx,
      c,
      'Status change',
      `Left for today, work pending (${i.reason}). Done: ${i.workDone.trim() || '—'}. Pending: ${i.pendingWork.trim()}.${i.note.trim() ? ` Note: ${i.note.trim()}` : ''} Needs a new date.`,
      ctx.userId,
      true,
    );
    return r!;
  });
  await notify(db, [c.coordinatorId, c.createdBy], {
    kind: 'call.reschedule',
    title: `Reschedule needed: ${c.callNo}`,
    body: `${await placeText(db, c)} · ${i.reason}. Pending: ${i.pendingWork.trim().slice(0, 140)}`,
    link: `/calls/${c.id}`,
    refModule: 'Call',
    refId: c.id,
  }, ctx.userId);
  return row;
}

/** Engineers ranked for a call on a date (Call Planner / visit page): the recommendation engine. */
export async function suggestEngineers(db: Db, callId: number, date: string, ctx: CallCtx, slot: { slotStart?: string | null; slotEnd?: string | null } = {}) {
  const c = await getCall(db, callId);
  await guard(db, ctx, c, 'read');
  if (!validDate(date)) throw invalid({ date: 'Choose a date.' });
  const subcategoryId = c.ticketId ? ((await db.select({ s: tickets.subcategoryId }).from(tickets).where(eq(tickets.id, c.ticketId)).limit(1))[0]?.s ?? null) : null;
  return suggestFor(db, { siteId: c.siteId, categoryId: c.categoryId, subcategoryId, date, exceptCallId: callId, today: ctx.today, ...slot });
}

/** Ranked engineers (see recommend.service.ts). */
export async function suggestFor(db: Db, p: { siteId: number; categoryId: number; subcategoryId?: number | null; date: string; exceptCallId?: number; today?: string; slotStart?: string | null; slotEnd?: string | null }) {
  const r = await recommend(db, { ...p, today: p.today ?? p.date });
  return r.engineers;
}

// ---- Status --------------------------------------------------------------------------------

const statusSchema = z.object({ status: z.string(), note: z.string().default(''), workDone: z.string().default(''), actualCharge: id });

export async function changeCallStatus(db: Db, callId: number, raw: unknown, ctx: CallCtx) {
  const parsed = statusSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ status: 'Choose a status.' });
  const i = parsed.data;
  const c = await getCall(db, callId);
  const to = i.status as CallStatus;
  if (!(CALL_STATUSES as readonly string[]).includes(to)) throw invalid({ status: 'Choose a status.' });
  if (!allowedCallMoves(c.status).includes(to)) {
    throw new HttpError(409, c.status === 'Cancelled' ? 'A Cancelled call cannot be changed.' : to === 'Scheduled' && c.status === 'Pending Assignment' ? 'Use Schedule / assign to give a date and engineer.' : `A call can't move from ${c.status} to ${to}.`);
  }
  await guard(db, ctx, c, actionForCallMove(c.status, to));
  const now = ctx.now ?? new Date();
  const note = i.note.trim();
  const f: Record<string, string> = {};
  const set: Partial<typeof serviceCalls.$inferInsert> = { status: to, updatedBy: ctx.userId, updatedAt: now };
  let message = `Status: ${c.status} → ${to}.`;

  if (to === 'Cancelled') {
    if (note.length < 5) f.note = 'Write why the call is cancelled.';
    set.cancelReason = note;
  }
  if (to === 'Scheduled' && !c.scheduledDate) throw new HttpError(409, 'Give the call a date and engineer first (Schedule / assign).');
  if (to === 'In Progress') {
    if (c.coverage === 'Chargeable' && c.approvalStatus !== 'Approved') {
      throw new HttpError(409, 'This is a chargeable call: record the customer\'s approval of the charge before work starts.');
    }
    if (!c.scheduledDate) throw new HttpError(409, 'Schedule the call first.');
    if (c.status === 'Completed') {
      if (!c.completedAt || now.getTime() - c.completedAt.getTime() > REOPEN_DAYS * 86_400_000) throw new HttpError(409, `Completed more than ${REOPEN_DAYS} days ago. Plan a follow-up visit instead.`);
      if (note.length < 5) f.note = 'Write why the work is reopened.';
      set.completedAt = null;
      set.completedBy = null;
      message = 'Reopened (Completed → In Progress).';
    }
    set.startedAt = c.startedAt ?? now;
  }
  if (to === 'Awaiting Material' && c.materialStatus === 'Not required') set.materialStatus = 'Pending';
  if (to === 'Awaiting Approval' && c.coverage === 'Chargeable') set.approvalStatus = 'Pending';
  if (to === 'Completed') {
    const workDone = i.workDone.trim();
    if (workDone.length < 5) f.workDone = 'Write what was done on site.';
    set.workDone = workDone;
    set.completedAt = now;
    set.completedBy = ctx.userId;
    if (c.coverage === 'Chargeable') {
      const actual = i.actualCharge === null || i.actualCharge === undefined || i.actualCharge === '' ? NaN : Number(i.actualCharge);
      if (!Number.isFinite(actual) || actual < 0) f.actualCharge = 'Enter the actual charge (₹) for this chargeable visit.';
      else set.actualCharge = r2(actual);
    }
    message += ` Work done: ${workDone}`;
  }
  if (Object.keys(f).length) throw invalid(f);

  const row = await db.transaction(async (tx) => {
    const [r] = await tx.update(serviceCalls).set(set).where(eq(serviceCalls.id, callId)).returning();
    await log(tx, c, 'Status change', note && to !== 'Completed' ? `${message} ${to === 'Cancelled' || message.startsWith('Reopened') ? 'Reason' : 'Note'}: ${note}` : message, ctx.userId, true);
    return r!;
  });
  const [actor] = await db.select({ name: users.fullName, username: users.username }).from(users).where(eq(users.id, ctx.userId)).limit(1);
  const who = actor ? actor.name || actor.username : 'someone';
  if (to === 'Cancelled') await notifyTeam(db, c, 'call.cancelled', `Job cancelled: ${c.callNo}`, `${await placeText(db, c)}. Reason: ${note}`, ctx.userId);
  else await notifyTeam(db, c, 'call.status', `${c.callNo}: ${to}`, `${message.replace(/^Status: /, '')} By ${who}.${note && to !== 'Completed' ? ` ${note}` : ''}`, ctx.userId);
  return row;
}

// ---- Charges, approval, billing ------------------------------------------------------------------

const chargesSchema = z.object({
  chargeType: z.string().nullable().optional(),
  taxRate: z.union([z.number(), z.string()]),
  lines: z.array(z.object({ lineType: z.string(), description: z.string().default(''), qty: z.union([z.number(), z.string()]).default(1), rate: z.union([z.number(), z.string()]) })).max(50).default([]),
  coverage: z.string().nullable().optional(),
  coverageReason: z.string().default(''),
});

export async function saveCharges(db: Db, callId: number, raw: unknown, ctx: CallCtx) {
  const c = await getCall(db, callId);
  await guard(db, ctx, c, 'charges');
  if (c.status === 'Cancelled') throw new HttpError(409, 'A Cancelled call has no charges to change.');
  if (c.invoiceStatus === 'Invoiced') throw new HttpError(409, 'Already invoiced: the estimate is locked.');
  const parsed = chargesSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  const okOption = await optionChecker(db);
  const oldLineTypes = new Set((await db.select({ t: serviceChargeLines.lineType }).from(serviceChargeLines).where(eq(serviceChargeLines.callId, c.id))).map((r) => r.t));

  // Coverage override, with a reason, like on the ticket
  let coverage = c.coverage;
  let overrideNote = '';
  if (i.coverage && i.coverage !== c.coverage) {
    if (!['Warranty', 'AMC', 'Chargeable'].includes(i.coverage)) f.coverage = 'Choose Warranty, AMC or Chargeable.';
    else if (i.coverageReason.trim().length < 5) f.coverageReason = `Give a reason to change coverage from ${c.coverage} to ${i.coverage}.`;
    else {
      overrideNote = `Coverage changed from ${c.coverage} to ${i.coverage}. Reason: ${i.coverageReason.trim()}`;
      coverage = i.coverage as Coverage;
    }
  }
  const chargeType = chargeForCoverage(coverage, i.chargeType, (v) => okOption('chargeTypes', v, c.chargeType));
  if (!chargeType) f.chargeType = 'Chargeable: choose the charge type.';

  const taxRate = Number(i.taxRate);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 50) f.taxRate = 'GST rate: 0 to 50 %.';
  const lines = i.lines.map((l, n) => {
    const qty = Number(l.qty);
    const rate = Number(l.rate);
    if (!okOption('chargeLineTypes', l.lineType, oldLineTypes.has(l.lineType) ? l.lineType : null)) f[`lines.${n}.lineType`] = 'Choose the charge type.';
    if (!Number.isFinite(qty) || qty <= 0 || qty > 10000) f[`lines.${n}.qty`] = 'Qty more than 0.';
    if (!Number.isFinite(rate) || rate < 0 || rate > 1e8 || Math.round(rate * 100) !== rate * 100) f[`lines.${n}.rate`] = 'Rate in ₹ (up to 2 decimals).';
    if (l.description.length > 200) f[`lines.${n}.description`] = 'At most 200 characters.';
    return { lineType: l.lineType, description: l.description.trim(), qty, rate, amount: r2(qty * rate), sortOrder: n };
  });
  if (Object.keys(f).length) throw invalid(f);
  const totals = totalsOf(lines, taxRate);
  if (totals.taxable < 0) throw invalid({ lines: 'The discount is larger than the charges.' });
  if (coverage === 'Chargeable' && totals.total <= 0) throw invalid({ lines: 'A chargeable call needs at least one charge line.' });

  const free = coverage !== 'Chargeable';
  const changed = totals.total !== c.estimatedTotal || coverage !== c.coverage;
  let approvalStatus = c.approvalStatus;
  let approvalNote = '';
  if (free) approvalStatus = 'Not needed';
  else if (c.approvalStatus === 'Not needed' || (changed && c.approvalStatus === 'Approved')) {
    approvalStatus = 'Pending';
    if (c.approvalStatus === 'Approved') approvalNote = ' The estimate changed after approval: customer approval is needed again.';
  }

  return db.transaction(async (tx) => {
    await tx.delete(serviceChargeLines).where(eq(serviceChargeLines.callId, callId));
    if (lines.length) await tx.insert(serviceChargeLines).values(lines.map((l) => ({ ...l, callId })));
    const [row] = await tx
      .update(serviceCalls)
      .set({
        coverage,
        chargeType: chargeType!,
        taxRate,
        estimatedTotal: totals.total,
        approvalStatus,
        ...(free ? { invoiceStatus: 'Not billable', paymentStatus: 'Not applicable' } : c.invoiceStatus === 'Not billable' ? { invoiceStatus: 'Not invoiced', paymentStatus: 'Unpaid' } : {}),
        updatedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(eq(serviceCalls.id, callId))
      .returning();
    if (overrideNote) await log(tx, c, 'Charges', overrideNote, ctx.userId, true);
    if (changed || lines.length) await log(tx, c, 'Charges', `Estimate: ₹${totals.total.toFixed(2)} (taxable ₹${totals.taxable.toFixed(2)} + GST ${taxRate}% ₹${totals.tax.toFixed(2)}), ${chargeType}.${approvalNote}`, ctx.userId, true);
    return row!;
  });
}

const approvalSchema = z.object({ status: z.string(), approvedByName: z.string().default(''), method: z.string().default(''), approvedAmount: id, note: z.string().default('') });

export async function recordApproval(db: Db, callId: number, raw: unknown, ctx: CallCtx) {
  const c = await getCall(db, callId);
  await guard(db, ctx, c, 'approve');
  if (c.coverage !== 'Chargeable') throw new HttpError(409, `This call is free (${c.coverage}): no approval is needed.`);
  if (c.status === 'Cancelled') throw new HttpError(409, 'The call is Cancelled.');
  const parsed = approvalSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ status: 'Choose Approved or Rejected.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  if (i.status !== 'Approved' && i.status !== 'Rejected') f.status = 'Choose Approved or Rejected.';
  const name = i.approvedByName.trim();
  if (name.length < 2) f.approvedByName = 'Who at the customer gave the answer?';
  if (!(await isOption(db, 'approvalMethods', i.method, c.approvalMethod))) f.method = 'How did they answer?';
  const amount = i.approvedAmount === null || i.approvedAmount === undefined || i.approvedAmount === '' ? c.estimatedTotal : Number(i.approvedAmount);
  if (i.status === 'Approved' && (!Number.isFinite(amount) || amount <= 0)) f.approvedAmount = 'Enter the approved amount.';
  if (i.status === 'Rejected' && i.note.trim().length < 5) f.note = 'Write what the customer said.';
  if (c.estimatedTotal <= 0 && i.status === 'Approved') f.approvedAmount = 'Make the estimate first (Charges).';
  if (Object.keys(f).length) throw invalid(f);
  const now = ctx.now ?? new Date();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(serviceCalls)
      .set({
        approvalStatus: i.status,
        approvedByName: name,
        approvalMethod: i.method,
        approvedAt: now,
        approvedAmount: i.status === 'Approved' ? r2(amount) : null,
        approvalNote: i.note.trim(),
        // Waiting for approval is over: back to the schedule (or the queue)
        ...(c.status === 'Awaiting Approval' && i.status === 'Approved' ? { status: c.scheduledDate ? 'Scheduled' : 'Pending Assignment' } : {}),
        updatedBy: ctx.userId,
        updatedAt: now,
      })
      .where(eq(serviceCalls.id, callId))
      .returning();
    await log(tx, c, 'Approval', `Customer ${i.status.toLowerCase()} the charge${i.status === 'Approved' ? ` of ₹${r2(amount).toFixed(2)}` : ''} (${name}, ${i.method}).${i.note.trim() ? ` ${i.note.trim()}` : ''} Attach any written proof in Attachments.`, ctx.userId, true);
    return row!;
  }).then(async (row) => {
    await notifyTeam(db, row, 'call.approval', `${c.callNo}: customer ${i.status.toLowerCase()}`, i.status === 'Approved' ? `The charge is approved (${name}). Work can start.` : `The customer rejected the charge. ${i.note.trim()}`, ctx.userId);
    return row;
  });
}

const billingSchema = z.object({ actualCharge: id, invoiceStatus: z.string(), invoiceRef: z.string().default(''), paymentStatus: z.string() });

export async function saveBilling(db: Db, callId: number, raw: unknown, ctx: CallCtx) {
  const c = await getCall(db, callId);
  await guard(db, ctx, c, 'billing');
  const parsed = billingSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  if (!(INVOICE_STATUSES as readonly string[]).includes(i.invoiceStatus)) f.invoiceStatus = 'Choose an invoice status.';
  if (!(PAYMENT_STATUSES as readonly string[]).includes(i.paymentStatus)) f.paymentStatus = 'Choose a payment status.';
  const actual = i.actualCharge === null || i.actualCharge === undefined || i.actualCharge === '' ? null : Number(i.actualCharge);
  if (actual !== null && (!Number.isFinite(actual) || actual < 0)) f.actualCharge = 'Enter the amount in ₹.';
  const invoiceRef = i.invoiceRef.trim();
  if (i.invoiceStatus === 'Invoiced') {
    if (!invoiceRef) f.invoiceRef = 'Enter the ERPNext Sales Invoice number.';
    if (actual === null) f.actualCharge = 'Enter the actual (invoiced) charge.';
    if (c.status !== 'Completed') f.invoiceStatus = 'Invoice only after the visit is Completed.';
  }
  if (c.coverage !== 'Chargeable' && i.invoiceStatus === 'Invoiced') f.invoiceStatus = `This call is free (${c.coverage}). Change the coverage first if it is billable.`;
  if ((i.paymentStatus === 'Paid' || i.paymentStatus === 'Part paid') && i.invoiceStatus !== 'Invoiced') f.paymentStatus = 'Payment comes after the invoice.';
  if (invoiceRef.length > 140) f.invoiceRef = 'At most 140 characters.';
  if (Object.keys(f).length) throw invalid(f);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(serviceCalls)
      .set({ actualCharge: actual === null ? null : r2(actual), invoiceStatus: i.invoiceStatus, invoiceRef, paymentStatus: i.paymentStatus, updatedBy: ctx.userId, updatedAt: new Date() })
      .where(eq(serviceCalls.id, callId))
      .returning();
    await log(tx, c, 'Billing', `Billing: ${i.invoiceStatus}${invoiceRef ? ` (${invoiceRef})` : ''}, ${i.paymentStatus}${actual !== null ? `, actual ₹${r2(actual).toFixed(2)}` : ''}.`, ctx.userId);
    return row!;
  });
}

export async function addCallNote(db: Db, callId: number, raw: unknown, ctx: CallCtx) {
  const c = await getCall(db, callId);
  await guard(db, ctx, c, 'write');
  const message = String((raw as { message?: unknown })?.message ?? '').trim();
  if (!message) throw invalid({ message: 'Write the note.' });
  if (message.length > 5000) throw invalid({ message: 'At most 5000 characters.' });
  const [row] = await db.insert(callActivities).values({ callId, activityType: 'Note', message, userId: ctx.userId }).returning();
  await notifyTeam(db, c, 'call.note', `Note on ${c.callNo}`, message, ctx.userId);
  return row!;
}

// ---- Rate card --------------------------------------------------------------------------------

export async function listRates(db: Db) {
  const rows = await db.select().from(chargeRates).orderBy(asc(chargeRates.lineType), asc(chargeRates.name));
  return { rates: rows, defaultTaxRate: await defaultTaxRate(db) };
}

const rateSchema = z.object({ lineType: z.string(), name: z.string().default(''), unit: z.string().default('per visit'), rate: z.union([z.number(), z.string()]), isActive: z.boolean().default(true) });

export async function saveRate(db: Db, raw: unknown, rateId?: number) {
  const parsed = rateSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  const name = i.name.trim().replace(/\s+/g, ' ');
  const [old] = rateId ? await db.select().from(chargeRates).where(eq(chargeRates.id, rateId)).limit(1) : [];
  const okOption = await optionChecker(db);
  if (!okOption('chargeLineTypes', i.lineType, old?.lineType)) f.lineType = 'Choose the charge type.';
  if (name.length < 2 || name.length > 100) f.name = 'Name must be 2 to 100 characters.';
  const rate = Number(i.rate);
  if (!Number.isFinite(rate) || rate < 0 || Math.round(rate * 100) !== rate * 100) f.rate = 'Rate in ₹ (up to 2 decimals).';
  if (!okOption('rateUnits', i.unit, old?.unit)) f.unit = 'Choose a unit.';
  if (!f.name) {
    const [dup] = await db.select({ id: chargeRates.id }).from(chargeRates).where(and(sql`lower(${chargeRates.name}) = lower(${name})`, rateId ? ne(chargeRates.id, rateId) : sql`true`)).limit(1);
    if (dup) f.name = `"${name}" already exists.`;
  }
  if (Object.keys(f).length) throw invalid(f);
  const values = { lineType: i.lineType, name, unit: i.unit, rate: r2(rate), isActive: i.isActive };
  if (rateId) {
    const [row] = await db.update(chargeRates).set({ ...values, updatedAt: new Date() }).where(eq(chargeRates.id, rateId)).returning();
    if (!row) throw notFound('Rate');
    return row;
  }
  const [row] = await db.insert(chargeRates).values(values).returning();
  return row!;
}

export async function saveDefaultTaxRate(db: Db, raw: unknown) {
  const n = Number((raw as { defaultTaxRate?: unknown })?.defaultTaxRate);
  if (!Number.isFinite(n) || n < 0 || n > 50) throw invalid({ defaultTaxRate: 'GST rate: 0 to 50 %.' });
  await db.insert(appSettings).values({ key: 'default_tax_rate', value: String(n) }).onConflictDoUpdate({ target: appSettings.key, set: { value: String(n), updatedAt: new Date() } });
  return { defaultTaxRate: n };
}

export { APPROVAL_METHODS, CALL_STATUSES, CALL_TYPES, CHARGE_LINE_TYPES, INVOICE_STATUSES, MATERIAL_STATUSES, PAYMENT_STATUSES };
