/**
 * Home command centre: one screen for the day's operations. Every number comes from the records,
 * each card links to the list behind it, and the filters apply to work orders and visits alike.
 * Money: only what was recorded (estimated, approved, invoiced, paid). Nothing is shown as
 * collected unless its payment status is Paid.
 */
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Access } from '../auth/permissions.js';
import { can, level } from '../auth/permissions.js';
import type { Db } from '../db/client.js';
import { invalid } from '../lib/errors.js';
import { todayIn } from '../assets/assets.service.js';

type Ctx = { userId: number; access: Access; timezone: string };
const rows = async <T>(db: Db, q: SQL) => (await db.execute(q)).rows as T[];
const one = async <T>(db: Db, q: SQL) => (await rows<T>(db, q))[0]!;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const filterSchema = z.object({
  from: z.string().regex(DAY).optional(),
  to: z.string().regex(DAY).optional(),
  customerId: z.coerce.number().int().positive().optional(),
  engineerId: z.coerce.number().int().positive().optional(),
  priority: z.enum(['P1', 'P2', 'P3', 'P4']).optional(),
  status: z.string().max(40).optional(),
  callType: z.string().max(40).optional(),
});
export type CommandFilters = z.infer<typeof filterSchema>;

const OPEN_TICKET = sql`t.status not in ('Resolved','Closed','Cancelled')`;
const OPEN_CALL = sql`c.status in ('Pending Assignment','Scheduled','In Progress','Reschedule Required','Awaiting Material','Awaiting Approval')`;
const AMOUNT = sql`coalesce(c.actual_charge, c.approved_amount, c.estimated_total, 0)`;

export async function commandCentre(db: Db, ctx: Ctx, raw: Record<string, unknown>) {
  const clean = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== '' && v !== undefined));
  const p = filterSchema.safeParse(clean);
  if (!p.success) throw invalid({ filters: 'Check the filters.' });
  const f = p.data;
  const tz = ctx.timezone;
  const today = todayIn(tz);
  const from = f.from ?? `${today.slice(0, 7)}-01`;
  const to = f.to ?? today;
  if (from > to) throw invalid({ from: 'From is after To.' });

  const canT = can(ctx.access, 'Ticket', 'read');
  const canC = can(ctx.access, 'Service Call', 'read');
  // Own-level readers see only their own work
  const tOwn = canT && level(ctx.access, 'Ticket', 'read') === 'own' ? sql`and (t.agent_id = ${ctx.userId} or t.created_by = ${ctx.userId})` : sql``;
  const cOwn =
    canC && level(ctx.access, 'Service Call', 'read') === 'own'
      ? sql`and (c.coordinator_id = ${ctx.userId} or c.created_by = ${ctx.userId} or exists (select 1 from call_engineers ce0 join engineers e0 on e0.id = ce0.engineer_id where ce0.call_id = c.id and e0.user_id = ${ctx.userId}))`
      : sql``;
  // Filters
  const tF = sql`t.deleted_at is null and ${canT ? sql`true` : sql`false`} ${tOwn}
    ${f.customerId ? sql`and t.customer_id = ${f.customerId}` : sql``}
    ${f.priority ? sql`and t.priority = ${f.priority}` : sql``}
    ${f.status ? sql`and t.status = ${f.status}` : sql``}
    ${f.engineerId ? sql`and exists (select 1 from service_calls c2 join call_engineers ce2 on ce2.call_id = c2.id where c2.ticket_id = t.id and c2.deleted_at is null and ce2.engineer_id = ${f.engineerId})` : sql``}
    ${f.callType ? sql`and exists (select 1 from service_calls c3 where c3.ticket_id = t.id and c3.deleted_at is null and c3.call_type = ${f.callType})` : sql``}`;
  const cF = sql`c.deleted_at is null and ${canC ? sql`true` : sql`false`} ${cOwn}
    ${f.customerId ? sql`and c.customer_id = ${f.customerId}` : sql``}
    ${f.priority ? sql`and c.priority = ${f.priority}` : sql``}
    ${f.callType ? sql`and c.call_type = ${f.callType}` : sql``}
    ${f.engineerId ? sql`and exists (select 1 from call_engineers ce1 where ce1.call_id = c.id and ce1.engineer_id = ${f.engineerId})` : sql``}`;
  const inRange = (col: SQL) => sql`(${col} at time zone ${tz})::date between ${from}::date and ${to}::date`;

  const cards = await one<Record<string, number>>(
    db,
    sql`select
      (select count(*)::int from tickets t where ${tF} and ${inRange(sql`t.created_at`)}) as total,
      (select count(*)::int from tickets t where ${tF} and t.status = 'New') as "new",
      (select count(*)::int from tickets t where ${tF} and ${OPEN_TICKET}) as open,
      (select count(*)::int from tickets t where ${tF} and ${OPEN_TICKET} and t.resolution_due_at < now()) as overdue,
      (select count(*)::int from tickets t where ${tF} and ${OPEN_TICKET} and (t.resolution_due_at < now() or (t.first_response_at is null and t.response_due_at < now()))) as "slaBreached",
      (select count(*)::int from tickets t where ${tF} and ${OPEN_TICKET} and t.coverage = 'Chargeable') as chargeable,
      (select count(*)::int from service_calls c where ${cF} and c.status = 'Scheduled' and c.scheduled_date >= ${today}::date) as scheduled,
      (select count(*)::int from service_calls c where ${cF} and c.status = 'In Progress') as "inProgress",
      (select count(*)::int from service_calls c where ${cF} and c.status = 'Completed' and (c.completed_at at time zone ${tz})::date = ${today}::date) as "completedToday",
      (select count(*)::int from service_calls c where ${cF} and ${OPEN_CALL} and c.scheduled_date < ${today}::date) as "overdueVisits",
      (select count(*)::int from service_calls c where ${cF} and c.approval_status = 'Pending' and c.status <> 'Cancelled') as "pendingApproval",
      (select count(*)::int from service_calls c where ${cF} and c.status = 'Completed' and c.invoice_status = 'Not invoiced' and ${AMOUNT} > 0) as "pendingCharges"`,
  );

  // Work orders logged vs resolved: daily (14 days), weekly (8 weeks), monthly (6 months), ending at "to"
  const series = (unit: 'day' | 'week' | 'month', n: number, fmt: string) =>
    rows<{ label: string; start: string; logged: number; resolved: number }>(
      db,
      sql`with b as (
          select d::date as s, (d + ${sql.raw(`interval '1 ${unit}'`)})::date as e
          from generate_series(date_trunc(${unit}, ${to}::date) - ${sql.raw(`interval '${n - 1} ${unit}'`)}, date_trunc(${unit}, ${to}::date), ${sql.raw(`interval '1 ${unit}'`)}) d)
        select to_char(b.s, ${fmt}) as label, to_char(b.s, 'YYYY-MM-DD') as start,
          (select count(*)::int from tickets t where ${tF} and (t.created_at at time zone ${tz})::date >= b.s and (t.created_at at time zone ${tz})::date < b.e) as logged,
          (select count(*)::int from tickets t where ${tF} and t.resolved_at is not null and (t.resolved_at at time zone ${tz})::date >= b.s and (t.resolved_at at time zone ${tz})::date < b.e) as resolved
        from b order by b.s`,
    );
  const [daily, weekly, monthly] = await Promise.all([series('day', 14, 'DD Mon'), series('week', 8, 'DD Mon'), series('month', 6, 'Mon YY')]);

  const byStatus = await rows<{ status: string; n: number }>(db, sql`select t.status, count(*)::int as n from tickets t where ${tF} and ${OPEN_TICKET} group by t.status order by n desc`);
  const byPriority = await rows<{ priority: string; n: number }>(db, sql`select t.priority, count(*)::int as n from tickets t where ${tF} and ${OPEN_TICKET} group by t.priority order by t.priority`);

  // Engineers right now
  const eng = can(ctx.access, 'Engineer', 'read')
    ? await one<Record<string, number>>(
        db,
        sql`with today_jobs as (
            select ce.engineer_id, count(distinct c.id)::int as n
            from call_engineers ce join service_calls c on c.id = ce.call_id
            where c.deleted_at is null and c.scheduled_date = ${today}::date and c.status <> 'Cancelled' group by ce.engineer_id)
          select
            (select count(*)::int from engineers e left join today_jobs j on j.engineer_id = e.id where e.deleted_at is null and e.status = 'Active' and coalesce(j.n, 0) < e.max_jobs_per_day) as available,
            (select count(distinct ce.engineer_id)::int from call_engineers ce join service_calls c on c.id = ce.call_id
              where c.deleted_at is null and c.status = 'In Progress' and ce.reached_at is not null) as "onSite",
            (select count(distinct ce.engineer_id)::int from call_engineers ce join service_calls c on c.id = ce.call_id
              where c.deleted_at is null and c.status in ('Scheduled','In Progress') and ce.on_the_way_at is not null and ce.reached_at is null and (ce.on_the_way_at at time zone ${tz})::date = ${today}::date) as travelling,
            (select count(*)::int from engineers e where e.deleted_at is null and e.status = 'On leave') as "onLeave",
            (select coalesce(sum(n), 0)::int from today_jobs) as "assignedToday",
            (select count(distinct ce.engineer_id)::int from call_engineers ce join service_calls c on c.id = ce.call_id
              where c.deleted_at is null and c.status = 'Completed' and (c.completed_at at time zone ${tz})::date = ${today}::date) as "completedToday"`,
      )
    : null;

  // Money (visits in the date range, by visit date or log date)
  const money = canC
    ? await one<Record<string, number>>(
        db,
        sql`select
          coalesce(sum(c.estimated_total) filter (where c.status <> 'Cancelled'), 0)::float as estimated,
          coalesce(sum(c.approved_amount) filter (where c.approval_status = 'Approved' and c.status <> 'Cancelled'), 0)::float as approved,
          coalesce(sum(${AMOUNT}) filter (where c.invoice_status = 'Invoiced'), 0)::float as invoiced,
          coalesce(sum(${AMOUNT}) filter (where c.payment_status = 'Paid'), 0)::float as collected,
          count(*) filter (where c.payment_status = 'Part paid')::int as "partPaid",
          coalesce(sum(${AMOUNT}) filter (where c.status = 'Completed' and c.invoice_status = 'Not invoiced'), 0)::float as "pendingInvoice"
        from service_calls c where ${cF} and ${inRange(sql`coalesce(c.scheduled_date::timestamp at time zone ${tz}, c.created_at)`)}`,
      )
    : null;

  // Activity lists
  const recent = canT
    ? await rows<Record<string, unknown>>(
        db,
        sql`select t.id, t.ticket_no as no, t.subject, t.status, t.priority, t.created_at as "createdAt", cu.customer_name as customer, s.site_name as site
          from tickets t join customers cu on cu.id = t.customer_id join sites s on s.id = t.site_id where ${tF} order by t.created_at desc limit 8`,
      )
    : [];
  const upcoming = canC
    ? await rows<Record<string, unknown>>(
        db,
        sql`select c.id, c.call_no as no, c.subject, c.status, c.priority, c.scheduled_date as date, c.slot_start as start, cu.customer_name as customer, s.site_name as site,
            (select string_agg(e.engineer_name, ', ' order by ce.is_lead desc) from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = c.id) as engineers
          from service_calls c join customers cu on cu.id = c.customer_id join sites s on s.id = c.site_id
          where ${cF} and c.status in ('Scheduled','In Progress','Awaiting Material') and c.scheduled_date between ${today}::date and ${today}::date + 7
          order by c.scheduled_date, c.slot_start nulls last limit 8`,
      )
    : [];
  const overdue = canC
    ? await rows<Record<string, unknown>>(
        db,
        sql`select c.id, c.call_no as no, c.subject, c.status, c.priority, c.scheduled_date as date, cu.customer_name as customer, s.site_name as site
          from service_calls c join customers cu on cu.id = c.customer_id join sites s on s.id = c.site_id
          where ${cF} and ${OPEN_CALL} and c.scheduled_date < ${today}::date order by c.scheduled_date limit 8`,
      )
    : [];
  const approvals = {
    charges: canC ? (await one<{ n: number }>(db, sql`select count(*)::int as n from service_calls c where ${cF} and c.approval_status = 'Pending' and c.status <> 'Cancelled'`)).n : 0,
    travel: can(ctx.access, 'Travel Allowance', 'approve') ? (await one<{ n: number }>(db, sql`select count(*)::int as n from travel_claims where status = 'Pending'`)).n : 0,
  };
  const updated = await rows<Record<string, unknown>>(
    db,
    sql`select a.record_key as "key", a.record_id as id, a.action, a.message, a.created_at as at, u.full_name as "by",
        case a.record_key when 'ticket' then (select ticket_no || ' · ' || subject from tickets where id = a.record_id)
          when 'call' then (select call_no || ' · ' || subject from service_calls where id = a.record_id)
          when 'customer' then (select customer_name from customers where id = a.record_id)
          when 'site' then (select site_name from sites where id = a.record_id)
          when 'engineer' then (select engineer_name from engineers where id = a.record_id)
          else null end as title
      from record_activity a left join users u on u.id = a.user_id
      where a.record_key in (${sql.join(
        [canT ? 'ticket' : null, canC ? 'call' : null, can(ctx.access, 'Customer', 'read') ? 'customer' : null, can(ctx.access, 'Site', 'read') ? 'site' : null, can(ctx.access, 'Engineer', 'read') ? 'engineer' : null]
          .filter((x): x is string => !!x)
          .concat(['-'])
          .map((k) => sql`${k}`),
        sql`, `,
      )})
      order by a.created_at desc limit 8`,
  );
  const notices = await rows<Record<string, unknown>>(db, sql`select id, title, body, link, read_at as "readAt", created_at as at from notifications where user_id = ${ctx.userId} order by created_at desc limit 5`);

  return {
    today,
    from,
    to,
    filters: f,
    canTickets: canT,
    canCalls: canC,
    cards,
    trend: { daily, weekly, monthly },
    byStatus,
    byPriority,
    engineers: eng,
    money,
    recent,
    upcoming,
    overdue,
    approvals,
    updated,
    notices,
  };
}
