/**
 * Home dashboards (choose one at the top of the Home page):
 *  Home · Service Calls · Tickets · AMC · Engineers
 * Users who may read only their own tickets / calls see only their own numbers.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Access } from '../auth/permissions.js';
import { can, level } from '../auth/permissions.js';
import type { Db } from '../db/client.js';
import { HttpError, invalid } from '../lib/errors.js';
import { todayIn } from '../assets/assets.service.js';

type Viewer = { userId: number; access: Access };
type Ctx = Viewer & { timezone: string };

export const DASHBOARDS = [
  { key: 'home', label: 'Home', needs: ['Service Call', 'Ticket'] as const },
  { key: 'calls', label: 'Service Calls', needs: ['Service Call'] as const },
  { key: 'tickets', label: 'Tickets', needs: ['Ticket'] as const },
  { key: 'amc', label: 'AMC', needs: ['AMC Contract'] as const },
  { key: 'engineers', label: 'Engineers', needs: ['Engineer'] as const },
];

export function dashboardsFor(access: Access) {
  return DASHBOARDS.filter((d) => d.needs.some((n) => can(access, n, 'read'))).map(({ key, label }) => ({ key, label }));
}

const rows = async <T>(db: Db, q: SQL) => (await db.execute(q)).rows as T[];
const one = async <T>(db: Db, q: SQL) => (await rows<T>(db, q))[0]!;

/** Own-level readers see only what is theirs. */
function ticketScope(v: Viewer): SQL {
  if (!can(v.access, 'Ticket', 'read')) return sql`false`;
  return level(v.access, 'Ticket', 'read') === 'own' ? sql`(t.agent_id = ${v.userId} or t.created_by = ${v.userId})` : sql`true`;
}
function callScope(v: Viewer): SQL {
  if (!can(v.access, 'Service Call', 'read')) return sql`false`;
  return level(v.access, 'Service Call', 'read') === 'own'
    ? sql`(c.coordinator_id = ${v.userId} or c.created_by = ${v.userId} or exists (select 1 from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = c.id and e.user_id = ${v.userId}))`
    : sql`true`;
}

function monthRange(month: string | undefined, tz: string) {
  const m = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : todayIn(tz).slice(0, 7);
  const [y, mm] = m.split('-').map(Number) as [number, number];
  const next = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
  return { month: m, from: `${m}-01`, to: `${next}-01` };
}
const inMonth = (col: SQL, tz: string, r: { from: string; to: string }) => sql`(${col} at time zone ${tz})::date >= ${r.from}::date and (${col} at time zone ${tz})::date < ${r.to}::date`;

const OPEN_CALL = sql`c.status in ('Pending Assignment','Scheduled','In Progress','Reschedule Required','Awaiting Material','Awaiting Approval')`;
const OPEN_TICKET = sql`t.status not in ('Resolved','Closed','Cancelled')`;

// ---- Home (default) ------------------------------------------------------------------------

export async function homeDashboard(db: Db, ctx: Ctx, monthRaw?: string) {
  const tz = ctx.timezone;
  const r = monthRange(monthRaw, tz);
  const today = todayIn(tz);
  const cs = callScope(ctx);
  const ts = ticketScope(ctx);

  const cards = await one<Record<string, number>>(
    db,
    sql`select
      (select count(*)::int from service_calls c where c.deleted_at is null and ${cs} and ${inMonth(sql`c.created_at`, tz, r)}) as "callsInMonth",
      (select count(*)::int from service_calls c where c.deleted_at is null and ${cs} and c.status = 'Completed' and ${inMonth(sql`c.completed_at`, tz, r)}) as "completedInMonth",
      (select count(*)::int from service_calls c where c.deleted_at is null and ${cs} and ${OPEN_CALL}) as "openCalls",
      (select count(*)::int from service_calls c where c.deleted_at is null and ${cs} and c.status in ('Pending Assignment','Reschedule Required')) as "needDate",
      (select count(*)::int from service_calls c where c.deleted_at is null and ${cs} and c.scheduled_date = ${today}::date and c.status not in ('Cancelled')) as "visitsToday",
      (select count(*)::int from tickets t where t.deleted_at is null and ${ts} and ${inMonth(sql`t.created_at`, tz, r)}) as "ticketsInMonth",
      (select count(*)::int from tickets t where t.deleted_at is null and ${ts} and t.status = 'New') as "ticketsNew",
      (select count(*)::int from tickets t where t.deleted_at is null and ${ts} and ${OPEN_TICKET}) as "ticketsOpen",
      (select count(*)::int from tickets t where t.deleted_at is null and ${ts} and ${OPEN_TICKET} and t.sla_status = 'Breached') as "slaBreached"`,
  );

  // Last 6 months: calls logged vs completed
  const trend = await rows<{ month: string; logged: number; completed: number }>(
    db,
    sql`with m as (select to_char(d, 'YYYY-MM') as month from generate_series(${r.from}::date - interval '5 months', ${r.from}::date, interval '1 month') d)
      select m.month,
        (select count(*)::int from service_calls c where c.deleted_at is null and ${cs} and to_char(c.created_at at time zone ${tz}, 'YYYY-MM') = m.month) as logged,
        (select count(*)::int from service_calls c where c.deleted_at is null and ${cs} and c.status = 'Completed' and to_char(c.completed_at at time zone ${tz}, 'YYYY-MM') = m.month) as completed
      from m order by m.month`,
  );

  // Open work with customer details: new tickets + calls waiting / open
  const openWork = await rows<Record<string, unknown>>(
    db,
    sql`(select 'Ticket' as kind, t.id, t.ticket_no as no, t.status, t.priority, t.subject, t.created_at as "createdAt", null::date as "scheduledDate",
          cu.customer_name as "customerName", s.site_name as "siteName", s.city, ct.contact_name as "contactName", ct.mobile as "contactMobile", u.full_name as "ownerName"
        from tickets t join customers cu on cu.id = t.customer_id join sites s on s.id = t.site_id left join contacts ct on ct.id = t.contact_id left join users u on u.id = t.agent_id
        where t.deleted_at is null and ${ts} and ${OPEN_TICKET})
      union all
      (select 'Call', c.id, c.call_no, c.status, c.priority, c.subject, c.created_at, c.scheduled_date,
          cu.customer_name, s.site_name, s.city, ct.contact_name, ct.mobile,
          (select string_agg(e.engineer_name, ', ' order by ce.is_lead desc) from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = c.id)
        from service_calls c join customers cu on cu.id = c.customer_id join sites s on s.id = c.site_id left join contacts ct on ct.id = c.contact_id
        where c.deleted_at is null and ${cs} and ${OPEN_CALL})
      order by "createdAt" desc limit 300`,
  );

  // Calls completed by each engineer this month (lead or helper)
  const byEngineer = can(ctx.access, 'Service Call', 'read')
    ? await rows<Record<string, unknown>>(
        db,
        sql`select e.id, e.engineer_name as name, z.name as zone,
          count(distinct c.id) filter (where c.status = 'Completed' and ${inMonth(sql`c.completed_at`, tz, r)})::int as completed,
          count(distinct c.id) filter (where c.status = 'Completed' and ${inMonth(sql`c.completed_at`, tz, r)} and ce.is_lead)::int as "asLead",
          count(distinct c.id) filter (where ${OPEN_CALL})::int as open,
          count(distinct c.id) filter (where c.scheduled_date = ${today}::date and c.status <> 'Cancelled')::int as today
        from engineers e join zones z on z.id = e.base_zone_id
        left join call_engineers ce on ce.engineer_id = e.id
        left join service_calls c on c.id = ce.call_id and c.deleted_at is null and ${cs}
        where e.deleted_at is null and e.status <> 'Left'
        group by e.id, e.engineer_name, z.name
        order by completed desc, e.engineer_name`,
      )
    : [];

  return { month: r.month, cards, trend, openWork, byEngineer, canTickets: can(ctx.access, 'Ticket', 'read'), canCalls: can(ctx.access, 'Service Call', 'read') };
}

// ---- Service Calls (appointments) ----------------------------------------------------------

export async function callsDashboard(db: Db, ctx: Ctx) {
  if (!can(ctx.access, 'Service Call', 'read')) throw new HttpError(403, 'No access to service calls.');
  const tz = ctx.timezone;
  const today = todayIn(tz);
  const cs = callScope(ctx);
  const byStatus = await rows<{ status: string; n: number }>(db, sql`select c.status, count(*)::int as n from service_calls c where c.deleted_at is null and ${cs} and ${OPEN_CALL} group by c.status`);
  const next7 = await rows<{ day: string; n: number }>(
    db,
    sql`select to_char(d, 'YYYY-MM-DD') as day, (select count(*)::int from service_calls c where c.deleted_at is null and ${cs} and c.scheduled_date = d::date and c.status <> 'Cancelled') as n
      from generate_series(${today}::date, ${today}::date + 6, interval '1 day') d order by d`,
  );
  const list = (where: SQL) =>
    rows<Record<string, unknown>>(
      db,
      sql`select c.id, c.call_no as no, c.status, c.priority, c.call_type as "callType", c.scheduled_date as "scheduledDate", c.slot_start as "slotStart", c.slot_end as "slotEnd",
          c.material_status as "materialStatus", c.approval_status as "approvalStatus",
          cu.customer_name as "customerName", s.site_name as "siteName", s.city, ct.contact_name as "contactName", ct.mobile as "contactMobile",
          (select string_agg(e.engineer_name, ', ' order by ce.is_lead desc) from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = c.id) as engineers,
          (select bool_or(ce.on_the_way_at is not null and ce.reached_at is null) from call_engineers ce where ce.call_id = c.id) as "onTheWay",
          (select bool_or(ce.reached_at is not null) from call_engineers ce where ce.call_id = c.id) as reached
        from service_calls c join customers cu on cu.id = c.customer_id join sites s on s.id = c.site_id left join contacts ct on ct.id = c.contact_id
        where c.deleted_at is null and ${cs} and ${where}
        order by c.scheduled_date nulls first, c.slot_start nulls last, c.id limit 200`,
    );
  return {
    today,
    byStatus,
    next7,
    todayVisits: await list(sql`c.scheduled_date = ${today}::date and c.status <> 'Cancelled'`),
    needDate: await list(sql`c.status in ('Pending Assignment', 'Reschedule Required')`),
    waiting: await list(sql`c.status in ('Awaiting Material', 'Awaiting Approval')`),
    overdue: await list(sql`c.scheduled_date < ${today}::date and c.status in ('Scheduled', 'In Progress')`),
  };
}

// ---- Tickets (requests) -------------------------------------------------------------------

export async function ticketsDashboard(db: Db, ctx: Ctx, monthRaw?: string) {
  if (!can(ctx.access, 'Ticket', 'read')) throw new HttpError(403, 'No access to tickets.');
  const tz = ctx.timezone;
  const r = monthRange(monthRaw, tz);
  const ts = ticketScope(ctx);
  const byStatus = await rows<{ status: string; n: number }>(db, sql`select t.status, count(*)::int as n from tickets t where t.deleted_at is null and ${ts} and ${OPEN_TICKET} group by t.status`);
  const byPriority = await rows<{ priority: string; n: number }>(db, sql`select t.priority, count(*)::int as n from tickets t where t.deleted_at is null and ${ts} and ${OPEN_TICKET} group by t.priority order by t.priority`);
  const byCategory = await rows<{ category: string; n: number }>(
    db,
    sql`select tc.category_name as category, count(*)::int as n from tickets t join ticket_categories tc on tc.id = t.category_id
      where t.deleted_at is null and ${ts} and ${inMonth(sql`t.created_at`, tz, r)} group by tc.category_name order by n desc limit 8`,
  );
  const bySource = await rows<{ source: string; n: number }>(db, sql`select t.source, count(*)::int as n from tickets t where t.deleted_at is null and ${ts} and ${inMonth(sql`t.created_at`, tz, r)} group by t.source order by n desc`);
  const month = await one<Record<string, number>>(
    db,
    sql`select count(*)::int as logged,
        count(*) filter (where t.status in ('Resolved','Closed'))::int as resolved,
        count(*) filter (where t.sla_status = 'Breached')::int as breached,
        round(avg(t.feedback_rating) filter (where t.feedback_rating is not null), 1)::float as rating
      from tickets t where t.deleted_at is null and ${ts} and ${inMonth(sql`t.created_at`, tz, r)}`,
  );
  const breached = await rows<Record<string, unknown>>(
    db,
    sql`select t.id, t.ticket_no as no, t.status, t.priority, t.subject, t.resolution_due_at as "dueAt", cu.customer_name as "customerName", s.city, u.full_name as "agentName"
      from tickets t join customers cu on cu.id = t.customer_id join sites s on s.id = t.site_id left join users u on u.id = t.agent_id
      where t.deleted_at is null and ${ts} and ${OPEN_TICKET} and t.sla_status in ('Breached','At risk') order by t.resolution_due_at nulls last limit 100`,
  );
  return { month: r.month, byStatus, byPriority, byCategory, bySource, totals: month, breached };
}

// ---- AMC: customer-wise ------------------------------------------------------------------------

export async function amcDashboard(db: Db, ctx: Ctx) {
  if (!can(ctx.access, 'AMC Contract', 'read')) throw new HttpError(403, 'No access to AMC contracts.');
  const today = todayIn(ctx.timezone);
  const list = await rows<Record<string, unknown> & { status: string; daysLeft: number; contractValue: number }>(
    db,
    sql`select a.id, a.contract_no as "contractNo", a.customer_id as "customerId", cu.customer_name as "customerName", a.contract_type as "contractType",
        to_char(a.start_date, 'YYYY-MM-DD') as "startDate", to_char(a.end_date, 'YYYY-MM-DD') as "endDate", a.contract_value::float as "contractValue",
        a.categories, a.pm_visits_per_year as "pmPerYear", a.parts_covered as "partsCovered",
        (a.end_date - ${today}::date)::int as "daysLeft",
        case when a.is_draft then 'Draft' when a.renewed_by_id is not null then 'Renewed' when a.start_date > ${today}::date then 'Upcoming'
             when a.end_date < ${today}::date then 'Expired' when a.end_date - ${today}::date <= a.renewal_alert_days then 'Expiring' else 'Active' end as status,
        (select count(*)::int from assets x where x.amc_id = a.id and x.deleted_at is null) as assets,
        (select count(*)::int from service_calls c where c.amc_id = a.id and c.deleted_at is null and c.call_type = 'Preventive Maintenance' and c.status = 'Completed') as "pmDone",
        (select count(*)::int from tickets t where t.amc_id = a.id and t.deleted_at is null and t.status not in ('Resolved','Closed','Cancelled')) as "openTickets",
        (select count(*)::int from tickets t where t.amc_id = a.id and t.deleted_at is null) as "allTickets"
      from amc_contracts a join customers cu on cu.id = a.customer_id
      where a.deleted_at is null
      order by cu.customer_name, a.end_date desc`,
  );
  const live = list.filter((c) => ['Active', 'Expiring'].includes(c.status));
  const cards = {
    active: live.length,
    expiring: list.filter((c) => c.status === 'Expiring').length,
    expired: list.filter((c) => c.status === 'Expired').length,
    upcoming: list.filter((c) => c.status === 'Upcoming').length,
    customers: new Set(live.map((c) => c.customerId)).size,
    value: Math.round(live.reduce((s, c) => s + Number(c.contractValue), 0)),
  };
  return { today, cards, contracts: list };
}

// ---- Engineers (technician view) -------------------------------------------------------------

export async function engineersDashboard(db: Db, ctx: Ctx, monthRaw?: string) {
  if (!can(ctx.access, 'Engineer', 'read')) throw new HttpError(403, 'No access to engineers.');
  const tz = ctx.timezone;
  const r = monthRange(monthRaw, tz);
  const today = todayIn(tz);
  const list = await rows<Record<string, unknown>>(
    db,
    sql`select e.id, e.engineer_name as name, e.designation, e.status, z.name as zone, e.max_jobs_per_day as "maxJobs",
        e.last_seen_at as "lastSeenAt", e.last_source as "lastSource",
        (select count(*)::int from call_engineers ce join service_calls c on c.id = ce.call_id where ce.engineer_id = e.id and c.deleted_at is null and c.scheduled_date = ${today}::date and c.status <> 'Cancelled') as today,
        (select count(*)::int from call_engineers ce join service_calls c on c.id = ce.call_id where ce.engineer_id = e.id and c.deleted_at is null and c.status = 'Completed' and ${inMonth(sql`c.completed_at`, tz, r)}) as completed,
        (select count(*)::int from call_engineers ce join service_calls c on c.id = ce.call_id where ce.engineer_id = e.id and c.deleted_at is null and ${OPEN_CALL}) as open,
        (select count(*)::int from call_visit_days v join call_engineers ce on ce.call_id = v.call_id where ce.engineer_id = e.id and ${sql`v.visit_date >= ${r.from}::date and v.visit_date < ${r.to}::date`}) as "leftPending",
        (select coalesce(sum(tc.round_trip_km), 0)::float from travel_claims tc where tc.engineer_id = e.id and tc.status <> 'Rejected' and tc.visit_date >= ${r.from}::date and tc.visit_date < ${r.to}::date) as km,
        (select coalesce(sum(tc.amount), 0)::float from travel_claims tc where tc.engineer_id = e.id and tc.status <> 'Rejected' and tc.visit_date >= ${r.from}::date and tc.visit_date < ${r.to}::date) as allowance,
        (select round(avg(t.feedback_rating), 1)::float from tickets t join service_calls c on c.ticket_id = t.id join call_engineers ce on ce.call_id = c.id
           where ce.engineer_id = e.id and t.feedback_rating is not null and ${inMonth(sql`t.feedback_at`, tz, r)}) as rating
      from engineers e join zones z on z.id = e.base_zone_id
      where e.deleted_at is null and e.status <> 'Left'
      order by completed desc, e.engineer_name`,
  );
  return { month: r.month, today, engineers: list };
}

export function checkKey(key: string) {
  if (!DASHBOARDS.some((d) => d.key === key)) throw invalid({ dashboard: 'Unknown dashboard.' });
}
