/**
 * Project 360° dashboard: every work order logged under an ERPNext Project, and what came of it.
 *
 * Counting rules
 *  - A work order counts once, however many visits or assignments it had.
 *  - Completed = the work order's status is Resolved / Closed (a completed visit alone does not count).
 *  - Engineer credit: "assigned" = on a (not cancelled) visit of the work order; "completed" = on a
 *    *completed* visit of a work order that is Resolved / Closed. The current engineer is never credited
 *    with work another engineer did. "Previously assigned" comes from the assignment history.
 *  - Lifetime totals ("All time / right now") are kept apart from the date-range figures.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { can } from '../auth/permissions.js';
import { avgOrNull, dateInRange, inRange, monthsOf, num, parseRange, qs, scopeFor, todayIn, type Chart, type ConnectionGroup, type DashCtx, type Dashboard360, type Kpi, type Metric } from '../dashboards/common.js';
import { buildTimeline, EVENT_TYPES } from '../dashboards/timeline.js';
import { repeatRules } from '../tickets/history.service.js';
import { guardProject, projectById } from './projects.service.js';

const DONE = sql`('Resolved', 'Closed')`;
const OPEN = sql`('New', 'Acknowledged')`;
const WAITING = sql`('Visit Required', 'On Hold: Customer', 'On Hold: Material')`;
type F = { customerId: number | null; engineerId: number | null; categoryId: number | null; siteId: number | null; status: string | null };
const idOf = (v: unknown) => (typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : null);
const filtersOf = (q: Record<string, unknown>): F => ({
  customerId: idOf(q.customerId),
  engineerId: idOf(q.engineerId),
  categoryId: idOf(q.categoryId),
  siteId: idOf(q.siteId),
  status: typeof q.status === 'string' && q.status && q.status.length <= 30 ? q.status : null,
});

/** Work orders (alias t) of the project the viewer may see, with the filters. */
function woWhere(name: string, scope: SQL, f: F, withStatus = true) {
  return sql`t.project_id = ${name} and t.deleted_at is null and ${scope}
    ${f.customerId ? sql`and t.customer_id = ${f.customerId}` : sql``}
    ${f.siteId ? sql`and t.site_id = ${f.siteId}` : sql``}
    ${f.categoryId ? sql`and (t.category_id = ${f.categoryId} or t.subcategory_id = ${f.categoryId})` : sql``}
    ${f.engineerId ? sql`and exists (select 1 from service_calls c2 join call_engineers ce2 on ce2.call_id = c2.id where c2.ticket_id = t.id and c2.deleted_at is null and ce2.engineer_id = ${f.engineerId})` : sql``}
    ${withStatus && f.status ? sql`and t.status = ${f.status}` : sql``}`;
}

async function setup(db: Db, id: number, q: Record<string, unknown>, ctx: DashCtx) {
  guardProject(ctx.access, 'report');
  const p = await projectById(db, id);
  const scope = scopeFor(ctx);
  const f = filtersOf(q);
  const T = scope.tickets ?? sql`false`;
  return { p, scope, f, T, W: woWhere(p.name, T, f), range: parseRange(q, ctx.timezone) };
}

export async function project360(db: Db, id: number, q: Record<string, unknown>, ctx: DashCtx): Promise<Dashboard360> {
  const { p, scope, f, T, W, range } = await setup(db, id, q, ctx);
  const tz = ctx.timezone;
  const a = ctx.access;
  const listQ = { projectId: p.name, customerId: f.customerId, categoryId: f.categoryId, engineerId: f.engineerId, siteId: f.siteId };
  const woList = (extra: Record<string, string | number | null>) => `/tickets?${qs({ ...listQ, ...extra })}`;
  const kpis: Kpi[] = [];
  const metrics: Metric[] = [];
  const charts: Chart[] = [];
  const connections: ConnectionGroup[] = [];
  const rules = await repeatRules(db);

  const period = async (from: string | null, to: string) =>
    (await db.execute(sql`
      select count(*) filter (where ${inRange(sql`t.created_at`, from, to, tz)})::int as created,
             count(*) filter (where t.status in ${DONE} and t.resolved_at is not null and ${inRange(sql`t.resolved_at`, from, to, tz)})::int as completed,
             count(*) filter (where t.status = 'Cancelled' and ${inRange(sql`t.created_at`, from, to, tz)})::int as cancelled,
             count(*) filter (where t.reopen_count > 0 and ${inRange(sql`t.created_at`, from, to, tz)})::int as reopened,
             avg(extract(epoch from (t.resolved_at - t.created_at)) / 3600 - t.sla_paused_minutes / 60.0)
               filter (where t.status in ${DONE} and t.resolved_at is not null and ${inRange(sql`t.resolved_at`, from, to, tz)}) as res_h,
             count(*) filter (where t.status in ${DONE} and t.resolved_at is not null and ${inRange(sql`t.resolved_at`, from, to, tz)})::int as res_n,
             avg(t.feedback_rating) filter (where t.feedback_at is not null and ${inRange(sql`t.feedback_at`, from, to, tz)}) as rating,
             count(*) filter (where t.feedback_at is not null and ${inRange(sql`t.feedback_at`, from, to, tz)})::int as rating_n,
             count(*) filter (where t.status <> 'Cancelled' and ${inRange(sql`t.created_at`, from, to, tz)} and exists (
               select 1 from tickets pt where pt.site_id = t.site_id and pt.id <> t.id and pt.deleted_at is null and pt.status <> 'Cancelled'
                 and ${rules.exactSub ? sql`pt.subcategory_id = t.subcategory_id` : sql`pt.category_id = t.category_id`}
                 and pt.created_at < t.created_at and pt.created_at >= t.created_at - make_interval(days => ${rules.days})))::int as repeats
      from tickets t where ${W}`)).rows[0] as Record<string, unknown>;
  const cur = await period(range.from, range.to);
  const prev = range.prevTo ? await period(range.prevFrom, range.prevTo) : null;
  const pv = (k: string) => (prev ? num(prev[k]) : null);
  const now = (await db.execute(sql`
    select count(*)::int as total,
           count(*) filter (where t.status in ${OPEN})::int as open,
           count(*) filter (where t.status = 'In Progress')::int as progress,
           count(*) filter (where t.status in ${WAITING})::int as waiting,
           count(*) filter (where t.status in ('On Hold: Customer', 'On Hold: Material'))::int as hold,
           count(*) filter (where t.status in ${DONE})::int as done,
           count(*) filter (where t.status = 'Cancelled')::int as cancelled
    from tickets t where ${W}`)).rows[0] as Record<string, unknown>;

  kpis.push(
    { key: 'wo', label: 'Work Orders', value: num(cur.created), prev: pv('created'), period: true, icon: 'clipboard', hint: 'Logged under this project in the period.', href: woList({ status: 'all', from: range.from, to: range.to }) },
    { key: 'woDone', label: 'Completed', value: num(cur.completed), prev: pv('completed'), period: true, upIsGood: true, tone: 'good', icon: 'check', hint: 'Resolved or Closed in the period.', href: woList({ status: 'closed' }) },
    { key: 'woCancelled', label: 'Cancelled', value: num(cur.cancelled), prev: pv('cancelled'), period: true, upIsGood: false, icon: 'x', hint: 'Logged in the period and cancelled.', href: woList({ status: 'Cancelled', from: range.from, to: range.to }) },
    { key: 'woAll', label: 'All work orders', value: num(now.total), period: false, icon: 'clipboard', hint: 'Every work order ever logged under this project.', href: woList({ status: 'all' }) },
    { key: 'woOpen', label: 'Open now', value: num(now.open), period: false, tone: 'info', icon: 'inbox', hint: 'New or Acknowledged.', href: woList({ status: 'open' }) },
    { key: 'woProgress', label: 'In progress', value: num(now.progress), period: false, tone: 'info', icon: 'truck', hint: 'Status In Progress.', href: woList({ status: 'In Progress' }) },
    { key: 'woPending', label: 'Pending now', value: num(now.waiting), period: false, tone: num(now.waiting) ? 'warn' : undefined, icon: 'pause', hint: 'Visit Required or On Hold (customer / material).', href: woList({ status: 'open' }) },
    { key: 'woDoneAll', label: 'Completed (all time)', value: num(now.done), period: false, tone: 'good', icon: 'check', hint: 'Resolved or Closed, all time.', href: woList({ status: 'closed' }) },
  );

  // Visits, engineers, reports
  const Cs = scope.calls;
  if (Cs) {
    const CW = sql`c.deleted_at is null and c.status <> 'Cancelled' and ${Cs} and exists (select 1 from tickets t where t.id = c.ticket_id and ${W})`;
    const v = async (from: string | null, to: string) =>
      (await db.execute(sql`
        select count(*)::int as visits,
               (select count(distinct ce.engineer_id)::int from call_engineers ce where ce.call_id in (
                  select c.id from service_calls c where ${CW} and c.scheduled_date is not null and ${dateInRange(sql`c.scheduled_date`, from, to)})) as engineers
        from service_calls c where ${CW} and c.scheduled_date is not null and ${dateInRange(sql`c.scheduled_date`, from, to)}`)).rows[0] as Record<string, unknown>;
    const vc = await v(range.from, range.to);
    const vp = range.prevTo ? await v(range.prevFrom, range.prevTo) : null;
    kpis.splice(3, 0,
      { key: 'visits', label: 'Service Visits', value: num(vc.visits), prev: vp ? num(vp.visits) : null, period: true, icon: 'truck', hint: 'Visits scheduled in the period (not cancelled).', href: `/planner?${qs({ view: 'list', status: 'all', projectId: p.name, from: range.from, to: range.to })}` },
      { key: 'engineers', label: 'Engineers involved', value: num(vc.engineers), prev: vp ? num(vp.engineers) : null, period: true, icon: 'check', hint: 'Different engineers on visits in the period.', href: '#project-engineers' },
    );
    const life = (await db.execute(sql`
      select count(*)::int as visits,
             count(*) filter (where c.call_type = 'Installation')::int as installs,
             count(*) filter (where c.call_type in ('Preventive Maintenance', 'AMC Visit'))::int as maint,
             count(*) filter (where c.parent_call_id is not null)::int as followups,
             (select count(distinct ce.engineer_id)::int from call_engineers ce where ce.call_id in (select c.id from service_calls c where ${CW})) as engineers,
             (select count(distinct ce.engineer_id)::int from call_engineers ce join service_calls c on c.id = ce.call_id where ${CW} and c.status = 'Completed') as completed_by
      from service_calls c where ${CW}`)).rows[0] as Record<string, unknown>;
    const prevAssigned = num((await db.execute(sql`
      select count(distinct aa.engineer_id)::int as n from assignment_audits aa join tickets t on t.id = aa.ticket_id
      where ${W} and not exists (select 1 from call_engineers ce where ce.call_id = aa.call_id and ce.engineer_id = aa.engineer_id)`)).rows[0]?.n);
    connections.push(
      {
        key: 'service',
        label: 'Service Management',
        items: [
          { key: 'wo', label: 'Work Orders', count: num(now.total), href: woList({ status: 'all' }), addHref: a.isAdmin || can(a, 'Ticket', 'create') ? `/tickets/new?${qs({ customerId: p.customerId, projectId: p.name })}` : undefined },
          { key: 'visits', label: 'Service Visits', count: num(life.visits), href: `/planner?${qs({ view: 'list', status: 'all', projectId: p.name })}` },
          { key: 'installs', label: 'Installation Visits', count: num(life.installs), href: `/planner?${qs({ view: 'list', status: 'all', projectId: p.name, callType: 'Installation' })}` },
          { key: 'maint', label: 'Maintenance / AMC Visits', count: num(life.maint), href: `/planner?${qs({ view: 'list', status: 'all', projectId: p.name, callType: 'Preventive Maintenance' })}` },
          { key: 'followups', label: 'Follow-up Visits', count: num(life.followups), href: `/planner?${qs({ view: 'list', status: 'all', projectId: p.name })}` },
        ],
      },
      {
        key: 'team',
        label: 'Engineering Team',
        items: [
          { key: 'engineers', label: 'Assigned Engineers', count: num(life.engineers), href: '#project-engineers' },
          { key: 'completedBy', label: 'Completed visits by', count: num(life.completed_by), href: '#project-engineers', hint: 'Engineers on at least one completed visit' },
          { key: 'reassigned', label: 'Previously assigned', count: prevAssigned, href: '#project-engineers', hint: 'Engineers once assigned (assignment history) who are no longer on that visit' },
        ],
      },
    );
  } else {
    connections.push({ key: 'service', label: 'Service Management', items: [{ key: 'wo', label: 'Work Orders', count: num(now.total), href: woList({ status: 'all' }) }] });
  }
  if (scope.reports) {
    const RW = sql`r.deleted_at is null and ${scope.reports} and exists (select 1 from tickets t where t.id = r.ticket_id and ${W})`;
    const rp = async (from: string | null, to: string) => num((await db.execute(sql`select count(*)::int as n from service_reports r where ${RW} and r.submitted_at is not null and ${inRange(sql`r.submitted_at`, from, to, tz)}`)).rows[0]?.n);
    kpis.splice(5, 0, { key: 'reports', label: 'Service Reports', value: await rp(range.from, range.to), prev: range.prevTo ? await rp(range.prevFrom, range.prevTo) : null, period: true, icon: 'file', hint: 'Submitted in the period.', href: `/service-reports?${qs({ projectId: p.name, status: 'all' })}` });
    const n = num((await db.execute(sql`select count(*) filter (where r.status <> 'Draft')::int as n from service_reports r where ${RW}`)).rows[0]?.n);
    connections[0]!.items.splice(2, 0, { key: 'reports', label: 'Service Reports', count: n, href: `/service-reports?${qs({ projectId: p.name, status: 'all' })}` });
  }

  // Customers, assets, feedback
  const cust = (await db.execute(sql`
    select count(distinct t.customer_id)::int as customers, count(distinct t.site_id)::int as sites, count(distinct t.floor_id)::int as floors,
           count(distinct t.contact_id)::int as contacts, min(t.customer_id) as one
    from tickets t where ${W}`)).rows[0] as Record<string, unknown>;
  const single = num(cust.customers) === 1 ? num(cust.one) : p.customerId;
  connections.push({
    key: 'customers',
    label: 'Customers',
    items: [
      { key: 'customers', label: 'Customers', count: num(cust.customers), href: single && num(cust.customers) <= 1 ? `/customers/${single}/dashboard` : '#project-customers' },
      { key: 'contacts', label: 'Customer Contacts', count: num(cust.contacts), href: single ? `/customers/${single}` : undefined },
      { key: 'sites', label: 'Customer Sites', count: num(cust.sites), href: single ? `/customers/${single}/sites` : undefined },
      { key: 'floors', label: 'Floors', count: num(cust.floors), hint: 'Floors named on the work orders' },
    ],
  });
  const assets = (await db.execute(sql`
    select (select count(distinct ta.asset_id)::int from ticket_assets ta join tickets t on t.id = ta.ticket_id where ${W}) as assets,
           (select count(distinct t.serial_no)::int from tickets t where ${W} and t.serial_no <> '') as serials,
           (select count(distinct t.amc_id)::int from tickets t where ${W} and t.amc_id is not null) as amc,
           (select count(distinct ta.asset_id)::int from ticket_assets ta join tickets t on t.id = ta.ticket_id join assets s on s.id = ta.asset_id where ${W} and s.warranty_end >= ${todayIn(tz)}::date) as warranty`)).rows[0] as Record<string, unknown>;
  kpis.push({ key: 'assets', label: 'Assets involved', value: num(assets.assets), period: false, icon: 'box', hint: 'Different assets linked to the project\'s work orders.', href: '#project-assets' });
  connections.push({
    key: 'assets',
    label: 'Equipment & Assets',
    items: [
      { key: 'assets', label: 'Assets', count: num(assets.assets), href: '#project-assets' },
      { key: 'serials', label: 'Serial Numbers', count: num(assets.serials), href: '#project-assets', hint: 'Serial numbers entered on the work orders' },
      { key: 'warranty', label: 'Under warranty', count: num(assets.warranty), href: '#project-assets' },
      { key: 'amc', label: 'AMC Contracts', count: num(assets.amc), href: single ? `/customers/${single}/amc` : undefined },
    ],
  });
  const act: ConnectionGroup = { key: 'activity', label: 'Feedback & Activities', items: [] };
  if (a.isAdmin || can(a, 'Customer Feedback', 'read')) {
    const fb = (await db.execute(sql`
      select count(*) filter (where f.submitted_at is not null)::int as received,
             count(*) filter (where f.submitted_at is null and f.status <> 'Revoked' and (f.expires_at is null or f.expires_at >= now()))::int as pending,
             count(*) filter (where f.submitted_at is not null and ${inRange(sql`f.submitted_at`, range.from, range.to, tz)})::int as period
      from feedback_requests f join tickets t on t.id = f.ticket_id where ${W}`)).rows[0] as Record<string, unknown>;
    kpis.push({ key: 'feedback', label: 'Feedback received', value: num(fb.period), period: true, upIsGood: true, icon: 'message', hint: 'Customer feedback answers received in the period.', href: `/feedback?${qs({ projectId: p.name, state: 'Received' })}` });
    act.items.push(
      { key: 'feedback', label: 'Customer Feedback', count: num(fb.received), href: `/feedback?${qs({ projectId: p.name, state: 'Received' })}` },
      { key: 'feedbackPending', label: 'Feedback awaited', count: num(fb.pending), href: `/feedback?${qs({ projectId: p.name, state: 'Pending' })}` },
    );
  }
  if (a.isAdmin || can(a, 'Communication', 'read')) {
    const n = num((await db.execute(sql`select count(*)::int as n from communications m join tickets t on t.id = m.ticket_id where ${W}`)).rows[0]?.n);
    act.items.push({ key: 'comms', label: 'Customer Interactions', count: n, hint: 'WhatsApp, email and calls logged on the project\'s work orders' });
  }
  act.items.push({
    key: 'comments',
    label: 'Internal Comments',
    count: num((await db.execute(sql`select count(*)::int as n from record_comments rc join tickets t on t.id = rc.record_id where rc.record_key = 'ticket' and rc.deleted_at is null and ${W}`)).rows[0]?.n),
  });
  if (Cs) {
    const fu = num((await db.execute(sql`
      select count(*)::int as n from service_reports r join tickets t on t.id = r.ticket_id
      where ${W} and r.deleted_at is null and r.status in ('Submitted', 'Verified') and r.follow_up_required
        and not exists (select 1 from service_calls n where n.parent_call_id = r.call_id and n.deleted_at is null and n.status <> 'Cancelled')`)).rows[0]?.n);
    act.items.push({ key: 'followups', label: 'Pending Follow-ups', count: fu, hint: 'Reports asking for a further visit not booked yet' });
  }
  connections.push(act);

  metrics.push(
    { key: 'resolution', label: 'Avg resolution time', value: avgOrNull(cur.res_h), prev: prev ? avgOrNull(prev.res_h) : null, unit: 'h', upIsGood: false, n: num(cur.res_n), hint: 'Logged → resolved, less time on hold with the customer.' },
    { key: 'rating', label: 'Customer rating', value: avgOrNull(cur.rating), prev: prev ? avgOrNull(prev.rating) : null, unit: '★', upIsGood: true, n: num(cur.rating_n), hint: 'Average feedback rating received in the period.' },
    { key: 'repeat', label: 'Repeat complaints', value: num(cur.repeats), prev: pv('repeats'), unit: '', upIsGood: false, hint: `Same site and ${rules.exactSub ? 'sub-category' : 'category'} as a work order in the ${rules.days} days before.` },
    { key: 'reopened', label: 'Reopened', value: num(cur.reopened), prev: pv('reopened'), unit: '', upIsGood: false, hint: 'Logged in the period and reopened at least once.' },
    { key: 'hold', label: 'On hold now', value: num(now.hold), unit: '', hint: 'On Hold: Customer or On Hold: Material today.' },
  );

  // Charts
  const first = range.from ?? (((await db.execute(sql`select min((t.created_at at time zone ${tz})::date)::text as d from tickets t where ${W}`)).rows[0]?.d as string | null) ?? range.to);
  const months = monthsOf(first, range.to);
  const monthArr = sql.raw(`array[${months.filter((m) => /^\d{4}-\d{2}$/.test(m)).map((m) => `'${m}'`).join(',')}]::text[]`);
  const trend = (await db.execute(sql`
    select m.month,
      (select count(*)::int from tickets t where ${W} and to_char(t.created_at at time zone ${tz}, 'YYYY-MM') = m.month) as created,
      (select count(*)::int from tickets t where ${W} and t.status in ${DONE} and t.resolved_at is not null and to_char(t.resolved_at at time zone ${tz}, 'YYYY-MM') = m.month) as completed,
      (select round(avg(extract(epoch from (t.resolved_at - t.created_at)) / 3600 - t.sla_paused_minutes / 60.0)::numeric, 1) from tickets t
         where ${W} and t.status in ${DONE} and t.resolved_at is not null and to_char(t.resolved_at at time zone ${tz}, 'YYYY-MM') = m.month) as res_h,
      (select count(*)::int from service_calls c join tickets t on t.id = c.ticket_id where ${W} and c.deleted_at is null and c.status <> 'Cancelled' and to_char(c.scheduled_date, 'YYYY-MM') = m.month) as visits,
      (select round(avg(t.feedback_rating)::numeric, 1) from tickets t where ${W} and t.feedback_at is not null and to_char(t.feedback_at at time zone ${tz}, 'YYYY-MM') = m.month) as rating
    from unnest(${monthArr}) as m(month)`)).rows as Record<string, unknown>[];
  charts.push(
    { key: 'woTrend', kind: 'bars', title: 'Work Orders per month', months, series: [{ key: 'created', label: 'Logged', values: trend.map((r) => num(r.created)) }, { key: 'completed', label: 'Completed', values: trend.map((r) => num(r.completed)) }] },
    { key: 'visitTrend', kind: 'bars', title: 'Service Visits per month', months, series: [{ key: 'visits', label: 'Visits', values: trend.map((r) => num(r.visits)) }] },
    { key: 'resTrend', kind: 'bars', title: 'Average resolution time (hours) per month', months, series: [{ key: 'res', label: 'Hours', values: trend.map((r) => (r.res_h === null ? 0 : Number(r.res_h))) }] },
    { key: 'ratingTrend', kind: 'bars', title: 'Customer rating per month (★)', months, series: [{ key: 'rating', label: 'Average ★', values: trend.map((r) => (r.rating === null ? 0 : Number(r.rating))) }] },
  );
  const rank = async (col: SQL) =>
    (await db.execute(sql`
      select k.id, k.category_name as label, count(*)::int as value from tickets t join ticket_categories k on k.id = ${col}
      where ${W} and ${inRange(sql`t.created_at`, range.from, range.to, tz)} group by k.id, k.category_name order by value desc, label limit 8`)).rows as { id: number; label: string; value: number }[];
  const engRank = (await db.execute(sql`
    select e.id, e.engineer_name as label, count(distinct t.id)::int as value
    from tickets t join service_calls c on c.ticket_id = t.id and c.deleted_at is null and c.status <> 'Cancelled'
    join call_engineers ce on ce.call_id = c.id join engineers e on e.id = ce.engineer_id
    where ${W} and ${inRange(sql`t.created_at`, range.from, range.to, tz)} group by e.id, e.engineer_name order by value desc, label limit 10`)).rows as { id: number; label: string; value: number }[];
  const assetRank = (await db.execute(sql`
    select s.id, coalesce(nullif(s.asset_code, ''), nullif(s.serial_no, ''), s.model_no) as label, count(*)::int as value
    from ticket_assets ta join tickets t on t.id = ta.ticket_id join assets s on s.id = ta.asset_id
    where ${W} and t.status <> 'Cancelled' and ${inRange(sql`t.created_at`, range.from, range.to, tz)}
    group by s.id, label having count(*) > 1 order by value desc limit 8`)).rows as { id: number; label: string; value: number }[];
  const status = (await db.execute(sql`select t.status as label, count(*)::int as value from tickets t where ${W} and ${inRange(sql`t.created_at`, range.from, range.to, tz)} group by 1 order by 2 desc`)).rows as { label: string; value: number }[];
  const doneVsPending = (await db.execute(sql`
    select case when t.status in ${DONE} then 'Completed' when t.status = 'Cancelled' then 'Cancelled' else 'Pending' end as label, count(*)::int as value
    from tickets t where ${W} and ${inRange(sql`t.created_at`, range.from, range.to, tz)} group by 1 order by 2 desc`)).rows as { label: string; value: number }[];
  charts.push(
    { key: 'donePending', kind: 'donut', title: 'Completed vs pending', rows: doneVsPending.map((r) => ({ label: r.label, value: num(r.value), href: woList({ status: r.label === 'Completed' ? 'closed' : r.label === 'Cancelled' ? 'Cancelled' : 'open' }) })) },
    { key: 'status', kind: 'donut', title: 'Work order status', rows: status.map((r) => ({ label: r.label, value: num(r.value), href: woList({ status: r.label }) })) },
    { key: 'engineers', kind: 'ranking', title: 'Work orders by engineer', rows: engRank.map((r) => ({ label: r.label, value: num(r.value), href: woList({ status: 'all', engineerId: r.id }) })) },
    { key: 'categories', kind: 'ranking', title: 'Work orders by category', rows: (await rank(sql`t.category_id`)).map((r) => ({ label: r.label, value: num(r.value), href: woList({ status: 'all', categoryId: r.id }) })) },
    { key: 'subcategories', kind: 'ranking', title: 'Work orders by sub-category', rows: (await rank(sql`t.subcategory_id`)).map((r) => ({ label: r.label, value: num(r.value), href: woList({ status: 'all', categoryId: r.id }) })) },
    { key: 'assetRepeat', kind: 'ranking', title: 'Assets with repeat complaints', rows: assetRank.map((r) => ({ label: r.label, value: num(r.value) })) },
  );

  // Filters: customers and engineers on this project, categories, status
  const custOpts = (await db.execute(sql`select distinct cu.id, cu.customer_name as name from tickets t join customers cu on cu.id = t.customer_id where t.project_id = ${p.name} and t.deleted_at is null and ${T} order by 2`)).rows as { id: number; name: string }[];
  const engOpts = (await db.execute(sql`
    select distinct e.id, e.engineer_name as name from tickets t join service_calls c on c.ticket_id = t.id join call_engineers ce on ce.call_id = c.id join engineers e on e.id = ce.engineer_id
    where t.project_id = ${p.name} and t.deleted_at is null and ${T} order by 2`)).rows as { id: number; name: string }[];
  const catOpts = (await db.execute(sql`
    select distinct k.id, coalesce(pk.category_name || ' › ', '') || k.category_name as name from tickets t join ticket_categories k on k.id in (t.category_id, t.subcategory_id)
    left join ticket_categories pk on pk.id = k.parent_id where t.project_id = ${p.name} and t.deleted_at is null and ${T} order by 2`)).rows as { id: number; name: string }[];
  const lastAct = (await db.execute(sql`select max(t.updated_at) as at from tickets t where t.project_id = ${p.name} and t.deleted_at is null and ${T}`)).rows[0]?.at as string | null;

  return {
    kind: 'project',
    header: {
      title: p.projectName,
      code: p.name,
      typeLabel: 'Project',
      status: p.status || 'Unknown',
      statusTone: p.status === 'Open' ? 'good' : p.status === 'Cancelled' ? 'bad' : p.status === 'Completed' ? 'muted' : 'warn',
      subtitle: [p.customerErpnextId && `Customer: ${p.customerErpnextId}`, p.expectedStart && `${p.expectedStart} → ${p.expectedEnd ?? '…'}`].filter(Boolean).join(' · '),
      lastActivityAt: lastAct ? new Date(lastAct).toISOString() : null,
    },
    range,
    filters: {
      customerId: custOpts.map((c) => ({ value: String(c.id), label: c.name })),
      engineerId: engOpts.map((e) => ({ value: String(e.id), label: e.name })),
      categoryId: catOpts.map((c) => ({ value: String(c.id), label: c.name })),
      status: ['New', 'Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material', 'Resolved', 'Closed', 'Cancelled'].map((s) => ({ value: s, label: s })),
    },
    kpis,
    connections,
    charts,
    metrics,
    timelineTypes: EVENT_TYPES,
    actions: [
      ...(a.isAdmin || can(a, 'Ticket', 'create') ? [{ label: '+ Work Order', href: `/tickets/new?${qs({ customerId: p.customerId, projectId: p.name })}`, primary: true }] : []),
      { label: 'Work Orders', href: woList({ status: 'all' }) },
      ...(p.customerId ? [{ label: 'Customer', href: `/customers/${p.customerId}/dashboard` }] : []),
    ],
    project: {
      id: p.id, name: p.name, projectName: p.projectName, status: p.status, customerId: p.customerId, customerErpnextId: p.customerErpnextId,
      expectedStart: p.expectedStart, expectedEnd: p.expectedEnd, actualStart: p.actualStart, actualEnd: p.actualEnd, percentComplete: p.percentComplete,
      projectType: p.projectType, priority: p.priority, company: p.company, department: p.department, salesOrder: p.salesOrder, notes: p.notes,
      lastSyncedAt: p.lastSyncedAt,
    },
  };
}

export async function projectTimeline(db: Db, id: number, q: Record<string, unknown>, ctx: DashCtx) {
  const { p, scope, W } = await setup(db, id, q, ctx);
  const has = sql`exists (select 1 from tickets t where`;
  return buildTimeline(
    db,
    {
      tickets: W,
      calls: scope.calls ? sql`c.deleted_at is null and ${scope.calls} and ${has} t.id = c.ticket_id and ${W})` : null,
      reports: scope.reports ? sql`r.deleted_at is null and ${scope.reports} and ${has} t.id = r.ticket_id and ${W})` : null,
      comms: sql`${has} t.id = m.ticket_id and ${W})`,
      commsHref: `/projects/${p.id}`,
      withCustomer: true,
    },
    q,
    ctx,
  );
}

// ---- Analysis tables ------------------------------------------------------------------------------

const RES_H = sql`round((extract(epoch from (t.resolved_at - t.created_at)) / 3600 - t.sla_paused_minutes / 60.0)::numeric, 1)`;
const PAGE = 20;

/** One table of the project analysis: work orders (paged), customers, engineers, categories or assets. Range = work orders logged in the date range. */
export async function projectAnalysis(db: Db, id: number, q: Record<string, unknown>, ctx: DashCtx) {
  const { p, W, range } = await setup(db, id, q, ctx);
  const tz = ctx.timezone;
  const RW = sql`${W} and ${inRange(sql`t.created_at`, range.from, range.to, tz)}`;
  const section = String(q.section ?? 'workorders');
  const rules = await repeatRules(db);
  const repeatOf = sql`exists (select 1 from tickets pt where pt.site_id = t.site_id and pt.id <> t.id and pt.deleted_at is null and pt.status <> 'Cancelled'
    and ${rules.exactSub ? sql`pt.subcategory_id = t.subcategory_id` : sql`pt.category_id = t.category_id`}
    and pt.created_at < t.created_at and pt.created_at >= t.created_at - make_interval(days => ${rules.days}))`;

  if (section === 'workorders') {
    const page = Math.max(1, Math.min(10_000, Number(q.page) || 1));
    const rows = (await db.execute(sql`
      select t.id, t.ticket_no as "ticketNo", t.created_at as "createdAt", cu.id as "customerId", cu.customer_name as "customer", si.site_name as site,
             fl.name as floor, k.category_name as category, sk.category_name as subcategory, t.serial_no as "serialNo", t.status,
             (select string_agg(coalesce(nullif(s.asset_code, ''), s.serial_no), ', ') from ticket_assets ta join assets s on s.id = ta.asset_id where ta.ticket_id = t.id) as assets,
             (select string_agg(distinct e.engineer_name, ', ') from service_calls c join call_engineers ce on ce.call_id = c.id join engineers e on e.id = ce.engineer_id
                where c.ticket_id = t.id and c.deleted_at is null and c.status <> 'Cancelled') as engineers,
             (select r.status from service_reports r where r.ticket_id = t.id and r.deleted_at is null order by r.id desc limit 1) as "reportStatus",
             case when t.status in ${DONE} then t.resolved_at end as "completedAt",
             case when t.status in ${DONE} and t.resolved_at is not null then ${RES_H} end as "resolutionHours"
      from tickets t join customers cu on cu.id = t.customer_id join sites si on si.id = t.site_id
      join ticket_categories k on k.id = t.category_id join ticket_categories sk on sk.id = t.subcategory_id
      left join site_floors fl on fl.id = t.floor_id
      where ${RW} order by t.created_at desc, t.id desc limit ${PAGE} offset ${(page - 1) * PAGE}`)).rows;
    const total = num((await db.execute(sql`select count(*)::int as n from tickets t where ${RW}`)).rows[0]?.n);
    return { section, rows, total, page, pageSize: PAGE };
  }
  if (section === 'customers') {
    const rows = (await db.execute(sql`
      select cu.id, cu.customer_name as name, count(*)::int as "workOrders",
             count(*) filter (where t.status in ${DONE})::int as completed,
             count(*) filter (where t.status not in ('Resolved', 'Closed', 'Cancelled'))::int as pending,
             (select count(*)::int from service_calls c where c.deleted_at is null and c.status <> 'Cancelled' and c.ticket_id = any(array_agg(t.id))) as visits,
             (select count(distinct ta.asset_id)::int from ticket_assets ta where ta.ticket_id = any(array_agg(t.id))) as assets,
             count(*) filter (where t.status <> 'Cancelled' and ${repeatOf})::int as repeats,
             round(avg(${RES_H}) filter (where t.status in ${DONE} and t.resolved_at is not null), 1) as "avgResolutionHours",
             round(avg(t.feedback_rating), 1) as rating
      from tickets t join customers cu on cu.id = t.customer_id where ${RW}
      group by cu.id, cu.customer_name order by "workOrders" desc, name`)).rows;
    return { section, rows };
  }
  if (section === 'engineers') {
    const rows = (await db.execute(sql`
      with work as (
        select distinct ce.engineer_id, t.id as ticket_id, t.status as ticket_status, c.id as call_id, c.status as call_status, c.parent_call_id, ce.is_lead,
               t.resolved_at, t.created_at, t.sla_paused_minutes
        from tickets t join service_calls c on c.ticket_id = t.id and c.deleted_at is null and c.status <> 'Cancelled'
        join call_engineers ce on ce.call_id = c.id where ${RW}
      )
      select e.id, e.engineer_name as name,
             count(distinct w.ticket_id)::int as assigned,
             count(distinct w.ticket_id) filter (where w.ticket_status in ${DONE} and w.call_status = 'Completed')::int as completed,
             count(distinct w.ticket_id) filter (where w.ticket_status not in ('Resolved', 'Closed', 'Cancelled') and w.call_status <> 'Completed')::int as pending,
             count(distinct w.ticket_id) filter (where w.ticket_status = 'In Progress')::int as "inProgress",
             count(distinct w.call_id)::int as visits,
             count(distinct w.call_id) filter (where w.parent_call_id is not null)::int as "repeatVisits",
             (select count(*)::int from service_reports r where r.deleted_at is null and r.status in ('Submitted', 'Verified') and r.call_id in (select w2.call_id from work w2 where w2.engineer_id = e.id and w2.is_lead)) as reports,
             round(avg(extract(epoch from (w.resolved_at - w.created_at)) / 3600 - w.sla_paused_minutes / 60.0) filter (where w.ticket_status in ${DONE} and w.call_status = 'Completed' and w.resolved_at is not null)::numeric, 1) as "avgResolutionHours",
             (select round(avg(r.rating), 1) from ticket_engineer_ratings r where r.engineer_id = e.id and r.ticket_id in (select w3.ticket_id from work w3)) as rating,
             (select count(distinct aa.ticket_id)::int from assignment_audits aa join tickets t on t.id = aa.ticket_id where aa.engineer_id = e.id and ${RW}
                and not exists (select 1 from call_engineers ce where ce.call_id = aa.call_id and ce.engineer_id = aa.engineer_id)) as "previouslyAssigned"
      from work w join engineers e on e.id = w.engineer_id
      group by e.id, e.engineer_name order by assigned desc, name`)).rows;
    return { section, rows, projectId: p.name };
  }
  if (section === 'categories') {
    const rows = (await db.execute(sql`
      select k.id as "categoryId", k.category_name as category, sk.id as "subcategoryId", sk.category_name as subcategory, count(*)::int as "workOrders",
             count(*) filter (where t.status in ${DONE})::int as completed,
             count(*) filter (where t.status not in ('Resolved', 'Closed', 'Cancelled'))::int as pending,
             round(avg(${RES_H}) filter (where t.status in ${DONE} and t.resolved_at is not null), 1) as "avgResolutionHours"
      from tickets t join ticket_categories k on k.id = t.category_id join ticket_categories sk on sk.id = t.subcategory_id
      where ${RW} group by k.id, k.category_name, sk.id, sk.category_name order by "workOrders" desc, category, subcategory`)).rows;
    return { section, rows };
  }
  if (section === 'assets') {
    const today = todayIn(tz);
    const rows = (await db.execute(sql`
      select s.id, s.customer_id as "customerId", coalesce(nullif(s.asset_code, ''), s.model_no) as name, s.erpnext_item_code as "itemCode", s.serial_no as "serialNo",
             cu.customer_name as customer, si.site_name as site, count(distinct t.id)::int as "workOrders",
             (array_agg(to_char(t.created_at at time zone ${tz}, 'YYYY-MM-DD') order by t.created_at desc))[1:5] as "serviceDates",
             max(t.created_at) as "lastService",
             case when s.warranty_end is null then 'Unknown' when s.warranty_end >= ${today}::date then 'Under warranty' else 'Expired' end as warranty,
             case when s.amc_id is null then 'No AMC' when exists (select 1 from amc_contracts m where m.id = s.amc_id and not m.is_draft and m.start_date <= ${today}::date and m.end_date >= ${today}::date and m.deleted_at is null) then 'AMC active' else 'AMC ended' end as amc
      from ticket_assets ta join tickets t on t.id = ta.ticket_id join assets s on s.id = ta.asset_id
      join customers cu on cu.id = s.customer_id left join sites si on si.id = s.site_id
      where ${RW} group by s.id, cu.customer_name, si.site_name order by "workOrders" desc, "lastService" desc limit 100`)).rows;
    // Serial numbers typed on work orders without a linked asset
    const serials = (await db.execute(sql`
      select t.serial_no as "serialNo", count(*)::int as "workOrders", max(t.created_at) as "lastService", min(cu.customer_name) as customer
      from tickets t join customers cu on cu.id = t.customer_id
      where ${RW} and t.serial_no <> '' and not exists (select 1 from ticket_assets ta join assets s on s.id = ta.asset_id where ta.ticket_id = t.id and s.serial_no = t.serial_no)
      group by t.serial_no order by "workOrders" desc limit 50`)).rows;
    return { section, rows, serials };
  }
  return { section, rows: [] };
}
