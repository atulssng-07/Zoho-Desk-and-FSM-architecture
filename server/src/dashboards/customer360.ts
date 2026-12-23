/**
 * Customer 360° dashboard: everything Dreamzcraft has done for one customer, from real records only.
 *
 * Definitions (also shown as hints on the cards):
 *  - Work Orders (period)  = work orders logged in the range (cancelled included, counted once each).
 *  - Completed (period)    = work orders whose status is Resolved or Closed and whose resolved date is in the range.
 *                            A completed visit alone never counts: the work order status decides.
 *  - Open now              = New, Acknowledged or In Progress today.
 *  - Pending now           = waiting: Visit Required, On Hold: Customer, On Hold: Material.
 *  - Avg resolution        = resolved − logged, minus the time on "On Hold: Customer" (SLA pause), for work orders resolved in the range.
 *  - First response        = first response − logged, where a first response is recorded.
 *  - Repeat complaint      = a work order with an earlier one (not cancelled) on the same site and sub-category
 *                            within the repeat window (Settings → Work Order History).
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { can, fieldReadable } from '../auth/permissions.js';
import { HttpError, notFound } from '../lib/errors.js';
import { repeatRules } from '../tickets/history.service.js';
import { avgOrNull, dateInRange, inRange, monthsOf, num, parseRange, qs, scopeFor, todayIn, type Chart, type ConnectionGroup, type DashCtx, type Dashboard360, type Kpi, type Metric, type TimelineEvent } from './common.js';

const OPEN = sql`('New', 'Acknowledged', 'In Progress')`;
const PENDING = sql`('Visit Required', 'On Hold: Customer', 'On Hold: Material')`;
const DONE = sql`('Resolved', 'Closed')`;

type Filters = { siteId: number | null; categoryId: number | null; status: string | null };
const intOrNull = (v: unknown) => (typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : null);
function filtersOf(q: Record<string, unknown>): Filters {
  return { siteId: intOrNull(q.siteId), categoryId: intOrNull(q.categoryId), status: typeof q.status === 'string' && q.status.length <= 30 && q.status ? q.status : null };
}

async function loadCustomer(db: Db, id: number) {
  const r = await db.execute(sql`select id, customer_name, erpnext_id, customer_group, status from customers where id = ${id} and deleted_at is null`);
  const c = r.rows[0] as { id: number; customer_name: string; erpnext_id: string; customer_group: string; status: string } | undefined;
  if (!c) throw notFound('Customer');
  return c;
}

function guard(ctx: DashCtx) {
  if (!ctx.access.isAdmin && !can(ctx.access, 'Customer', 'read')) throw new HttpError(403, 'Not permitted: Read on Customer.');
}

/** Ticket rows (alias t) of this customer that the viewer may see, with the dashboard filters. */
function ticketWhere(customerId: number, scope: SQL, f: Filters, withStatus = true) {
  return sql`t.customer_id = ${customerId} and t.deleted_at is null and ${scope}
    ${f.siteId ? sql`and t.site_id = ${f.siteId}` : sql``}
    ${f.categoryId ? sql`and (t.category_id = ${f.categoryId} or t.subcategory_id = ${f.categoryId})` : sql``}
    ${withStatus && f.status ? sql`and t.status = ${f.status}` : sql``}`;
}
function callWhere(customerId: number, scope: SQL, f: Filters) {
  return sql`c.customer_id = ${customerId} and c.deleted_at is null and ${scope}
    ${f.siteId ? sql`and c.site_id = ${f.siteId}` : sql``}
    ${f.categoryId ? sql`and c.category_id = ${f.categoryId}` : sql``}`;
}

export async function customer360(db: Db, customerId: number, query: Record<string, unknown>, ctx: DashCtx): Promise<Dashboard360> {
  guard(ctx);
  const cust = await loadCustomer(db, customerId);
  const tz = ctx.timezone;
  const range = parseRange(query, tz);
  const f = filtersOf(query);
  const scope = scopeFor(ctx);
  const a = ctx.access;
  const today = todayIn(tz);
  const C = customerId;
  const base = `/customers/${C}`;
  const listQ = { customerId: C, siteId: f.siteId, categoryId: f.categoryId };

  const kpis: Kpi[] = [];
  const metrics: Metric[] = [];
  const charts: Chart[] = [];
  const connections: ConnectionGroup[] = [];

  // ---- Work orders ----
  const T = scope.tickets;
  if (T) {
    const W = ticketWhere(C, T, f);
    const period = (from: string | null, to: string) => sql`
      select
        count(*) filter (where ${inRange(sql`t.created_at`, from, to, tz)})::int as created,
        count(*) filter (where t.status in ${DONE} and t.resolved_at is not null and ${inRange(sql`t.resolved_at`, from, to, tz)})::int as completed,
        count(*) filter (where t.status = 'Cancelled' and ${inRange(sql`t.created_at`, from, to, tz)})::int as cancelled,
        count(*) filter (where t.reopen_count > 0 and ${inRange(sql`t.created_at`, from, to, tz)})::int as reopened,
        avg(extract(epoch from (t.resolved_at - t.created_at)) / 3600 - t.sla_paused_minutes / 60.0)
          filter (where t.status in ${DONE} and t.resolved_at is not null and ${inRange(sql`t.resolved_at`, from, to, tz)}) as resolution_h,
        count(*) filter (where t.status in ${DONE} and t.resolved_at is not null and ${inRange(sql`t.resolved_at`, from, to, tz)})::int as resolution_n,
        avg(extract(epoch from (t.first_response_at - t.created_at)) / 60)
          filter (where t.first_response_at is not null and ${inRange(sql`t.created_at`, from, to, tz)}) as response_min,
        count(*) filter (where t.first_response_at is not null and ${inRange(sql`t.created_at`, from, to, tz)})::int as response_n,
        avg(t.feedback_rating) filter (where t.feedback_rating is not null and t.feedback_at is not null and ${inRange(sql`t.feedback_at`, from, to, tz)}) as feedback,
        count(*) filter (where t.feedback_rating is not null and t.feedback_at is not null and ${inRange(sql`t.feedback_at`, from, to, tz)})::int as feedback_n
      from tickets t where ${W}`;
    const cur = (await db.execute(period(range.from, range.to))).rows[0] as Record<string, unknown>;
    const prev = range.prevTo ? ((await db.execute(period(range.prevFrom, range.prevTo))).rows[0] as Record<string, unknown>) : null;
    const now = (await db.execute(sql`
      select count(*) filter (where t.status in ${OPEN})::int as open,
             count(*) filter (where t.status in ${PENDING})::int as pending,
             count(*) filter (where t.status not in ('Resolved', 'Closed', 'Cancelled') and t.resolution_due_at < now())::int as overdue,
             count(*)::int as total
      from tickets t where ${W}`)).rows[0] as Record<string, unknown>;

    const rules = await repeatRules(db);
    const repeat = async (from: string | null, to: string) =>
      num(
        (
          await db.execute(sql`
        select count(*)::int as n from tickets t where ${W} and ${inRange(sql`t.created_at`, from, to, tz)} and t.status <> 'Cancelled'
          and exists (select 1 from tickets p where p.site_id = t.site_id and p.id <> t.id and p.deleted_at is null and p.status <> 'Cancelled'
            and ${rules.exactSub ? sql`p.subcategory_id = t.subcategory_id` : sql`p.category_id = t.category_id`}
            and p.created_at < t.created_at and p.created_at >= t.created_at - make_interval(days => ${rules.days}))`)
        ).rows[0]?.n,
      );
    const repeatCur = await repeat(range.from, range.to);
    const repeatPrev = range.prevTo ? await repeat(range.prevFrom, range.prevTo) : null;
    const woList = (extra: Record<string, string | number | null>) => `/tickets?${qs({ ...listQ, ...extra })}`;
    const pv = (k: string) => (prev ? num(prev[k]) : null);

    kpis.push(
      { key: 'wo', label: 'Work Orders', value: num(cur.created), prev: pv('created'), period: true, icon: 'clipboard', hint: 'Logged in the period (cancelled included).', href: woList({ status: 'all', from: range.from, to: range.to }) },
      { key: 'woDone', label: 'Completed', value: num(cur.completed), prev: pv('completed'), period: true, upIsGood: true, tone: 'good', icon: 'check', hint: 'Status Resolved or Closed, resolved in the period.', href: woList({ status: 'closed' }) },
      { key: 'woOpen', label: 'Open now', value: num(now.open), period: false, tone: 'info', icon: 'inbox', hint: 'New, Acknowledged or In Progress today.', href: woList({ status: 'open' }) },
      { key: 'woPending', label: 'Pending now', value: num(now.pending), period: false, tone: num(now.pending) ? 'warn' : undefined, icon: 'pause', hint: 'Waiting: Visit Required, On Hold: Customer or On Hold: Material.', href: woList({ status: 'open' }) },
      { key: 'woOverdue', label: 'Overdue now', value: num(now.overdue), period: false, tone: num(now.overdue) ? 'bad' : undefined, icon: 'alert', hint: 'Not resolved and past the resolution due time.', href: woList({ overdue: '1' }) },
      { key: 'woCancelled', label: 'Cancelled', value: num(cur.cancelled), prev: pv('cancelled'), period: true, upIsGood: false, icon: 'x', hint: 'Logged in the period and cancelled.', href: woList({ status: 'Cancelled', from: range.from, to: range.to }) },
    );
    metrics.push(
      { key: 'resolution', label: 'Avg resolution time', value: avgOrNull(cur.resolution_h), prev: prev ? avgOrNull(prev.resolution_h) : null, unit: 'h', upIsGood: false, n: num(cur.resolution_n), hint: 'Logged → resolved, less time on hold with the customer. Work orders resolved in the period.' },
      { key: 'response', label: 'Avg first response', value: avgOrNull(cur.response_min), prev: prev ? avgOrNull(prev.response_min) : null, unit: 'min', upIsGood: false, n: num(cur.response_n), hint: 'Logged → first response, where recorded.' },
      { key: 'feedback', label: 'Customer feedback', value: avgOrNull(cur.feedback), prev: prev ? avgOrNull(prev.feedback) : null, unit: '★', upIsGood: true, n: num(cur.feedback_n), hint: 'Average service rating (1–5) received in the period.' },
      { key: 'repeat', label: 'Repeat complaints', value: repeatCur, prev: repeatPrev, unit: '', upIsGood: false, hint: `Same site and ${rules.exactSub ? 'sub-category' : 'category'} as a work order in the ${rules.days} days before.` },
      { key: 'reopened', label: 'Reopened', value: num(cur.reopened), prev: pv('reopened'), unit: '', upIsGood: false, hint: 'Work orders logged in the period that were reopened at least once.' },
    );

    // Charts: monthly trend (logged vs completed), categories, sub-categories, status
    const first = range.from ?? (((await db.execute(sql`select min((t.created_at at time zone ${tz})::date)::text as d from tickets t where ${W}`)).rows[0]?.d as string | null) ?? range.to);
    const months = monthsOf(first, range.to);
    const trend = (await db.execute(sql`
      select m.month,
        (select count(*)::int from tickets t where ${W} and to_char(t.created_at at time zone ${tz}, 'YYYY-MM') = m.month) as created,
        (select count(*)::int from tickets t where ${W} and t.status in ${DONE} and t.resolved_at is not null and to_char(t.resolved_at at time zone ${tz}, 'YYYY-MM') = m.month) as completed
      from unnest(${sql.raw(`array[${months.filter((m) => /^\d{4}-\d{2}$/.test(m)).map((m) => `'${m}'`).join(',')}]::text[]`)}) as m(month)`)).rows as { month: string; created: number; completed: number }[];
    charts.push({
      key: 'woTrend', kind: 'bars', title: 'Work Orders per month', months,
      series: [
        { key: 'created', label: 'Logged', values: trend.map((r) => num(r.created)) },
        { key: 'completed', label: 'Completed', values: trend.map((r) => num(r.completed)) },
      ],
    });
    const ranking = async (col: SQL) =>
      (
        await db.execute(sql`
        select k.id, k.category_name as label, count(*)::int as value
        from tickets t join ticket_categories k on k.id = ${col}
        where ${W} and ${inRange(sql`t.created_at`, range.from, range.to, tz)}
        group by k.id, k.category_name order by value desc, label limit 8`)
      ).rows as { id: number; label: string; value: number }[];
    const cats = await ranking(sql`t.category_id`);
    const subs = await ranking(sql`t.subcategory_id`);
    charts.push(
      { key: 'categories', kind: 'ranking', title: 'Most common categories', rows: cats.map((r) => ({ label: r.label, value: num(r.value), href: woList({ status: 'all', categoryId: r.id, from: range.from, to: range.to }) })) },
      { key: 'subcategories', kind: 'ranking', title: 'Most common sub-categories', rows: subs.map((r) => ({ label: r.label, value: num(r.value), href: woList({ status: 'all', categoryId: r.id, from: range.from, to: range.to }) })) },
    );
    const statuses = (await db.execute(sql`
      select t.status as label, count(*)::int as value from tickets t where ${W} and ${inRange(sql`t.created_at`, range.from, range.to, tz)}
      group by t.status order by value desc`)).rows as { label: string; value: number }[];
    charts.push({ key: 'status', kind: 'donut', title: 'Status of work orders logged', rows: statuses.map((r) => ({ label: r.label, value: num(r.value), href: woList({ status: r.label, from: range.from, to: range.to }) })) });
  }

  // ---- Visits & reports ----
  const Cs = scope.calls;
  let visitsLifetime: number | null = null;
  let followUps: number | null = null;
  if (Cs) {
    const CW = callWhere(C, Cs, f);
    const period = async (from: string | null, to: string) =>
      (await db.execute(sql`select count(*)::int as n from service_calls c where ${CW} and c.status <> 'Cancelled' and c.scheduled_date is not null and ${dateInRange(sql`c.scheduled_date`, from, to)}`)).rows[0]?.n;
    const cur = num(await period(range.from, range.to));
    const prev = range.prevTo ? num(await period(range.prevFrom, range.prevTo)) : null;
    const life = (await db.execute(sql`
      select count(*) filter (where c.status <> 'Cancelled')::int as visits,
             count(*) filter (where c.call_type = 'Installation' and c.status <> 'Cancelled')::int as installs,
             count(*) filter (where c.call_type = 'Preventive Maintenance' and c.status <> 'Cancelled')::int as maint,
             count(*) filter (where c.call_type = 'AMC Visit' and c.status <> 'Cancelled')::int as amcv,
             count(*) filter (where c.parent_call_id is not null and c.status <> 'Cancelled')::int as followups
      from service_calls c where ${CW}`)).rows[0] as Record<string, unknown>;
    visitsLifetime = num(life.visits);
    kpis.push({ key: 'visits', label: 'Service Visits', value: cur, prev, period: true, icon: 'truck', hint: 'Visits scheduled in the period (not cancelled).', href: `/planner?${qs({ view: 'list', status: 'all', customerId: C, from: range.from, to: range.to })}` });
    const fu = (await db.execute(sql`
      select count(*)::int as n from service_reports r join service_calls c on c.id = r.call_id
      where ${CW} and r.deleted_at is null and r.status in ('Submitted', 'Verified') and r.follow_up_required
        and not exists (select 1 from service_calls n where n.parent_call_id = r.call_id and n.deleted_at is null and n.status <> 'Cancelled')`)).rows[0]?.n;
    followUps = num(fu);
    const vt = (await db.execute(sql`
      select to_char(c.scheduled_date, 'YYYY-MM') as month, count(*)::int as n from service_calls c
      where ${CW} and c.status <> 'Cancelled' and c.scheduled_date is not null and ${dateInRange(sql`c.scheduled_date`, range.from, range.to)}
      group by 1`)).rows as { month: string; n: number }[];
    const woChart = charts.find((x) => x.key === 'woTrend');
    const months = woChart && woChart.kind === 'bars' ? woChart.months : monthsOf(range.from ?? vt.map((r) => r.month).sort()[0] ?? range.to, range.to);
    charts.splice(1, 0, { key: 'visitTrend', kind: 'bars', title: 'Service Visits per month', months, series: [{ key: 'visits', label: 'Visits', values: months.map((m) => num(vt.find((r) => r.month === m)?.n)) }] });
    connections.push({
      key: 'service',
      label: 'Service Management',
      items: [
        ...(T ? [{ key: 'wo', label: 'Work Orders', count: num((await db.execute(sql`select count(*)::int as n from tickets t where ${ticketWhere(C, T, f)}`)).rows[0]?.n), href: `/tickets?${qs({ ...listQ, status: 'all' })}`, addHref: can(a, 'Ticket', 'create') || a.isAdmin ? `/tickets/new?customerId=${C}` : undefined }] : []),
        { key: 'visits', label: 'Service Visits', count: visitsLifetime, href: `/planner?${qs({ view: 'list', status: 'all', customerId: C })}` },
        { key: 'installs', label: 'Installation Visits', count: num(life.installs), href: `/planner?${qs({ view: 'list', status: 'all', callType: 'Installation', customerId: C })}` },
        { key: 'maint', label: 'Maintenance Visits', count: num(life.maint), href: `/planner?${qs({ view: 'list', status: 'all', callType: 'Preventive Maintenance', customerId: C })}` },
        { key: 'amcv', label: 'AMC Visits', count: num(life.amcv), href: `/planner?${qs({ view: 'list', status: 'all', callType: 'AMC Visit', customerId: C })}` },
        { key: 'followups', label: 'Follow-up Visits', count: num(life.followups), href: `/planner?${qs({ view: 'list', status: 'all', customerId: C })}`, hint: 'Visits booked as a follow-up of an earlier visit' },
      ],
    });
  } else if (T) {
    connections.push({ key: 'service', label: 'Service Management', items: [{ key: 'wo', label: 'Work Orders', count: num((await db.execute(sql`select count(*)::int as n from tickets t where ${ticketWhere(C, T, f)}`)).rows[0]?.n), href: `/tickets?${qs({ ...listQ, status: 'all' })}` }] });
  }
  const R = scope.reports;
  if (R) {
    const RW = sql`r.customer_id = ${C} and r.deleted_at is null and ${R} ${f.siteId ? sql`and r.site_id = ${f.siteId}` : sql``}`;
    const period = async (from: string | null, to: string) => (await db.execute(sql`select count(*)::int as n from service_reports r where ${RW} and r.submitted_at is not null and ${inRange(sql`r.submitted_at`, from, to, tz)}`)).rows[0]?.n;
    const cur = num(await period(range.from, range.to));
    const prev = range.prevTo ? num(await period(range.prevFrom, range.prevTo)) : null;
    kpis.push({ key: 'reports', label: 'Service Reports', value: cur, prev, period: true, icon: 'file', hint: 'Reports submitted in the period.', href: `/service-reports?${qs({ customerId: C, status: 'all' })}` });
    const life = (await db.execute(sql`select count(*) filter (where r.status <> 'Draft')::int as n, count(*) filter (where r.status = 'Submitted')::int as pending from service_reports r where ${RW}`)).rows[0] as Record<string, unknown>;
    const svc = connections.find((g) => g.key === 'service');
    const item = { key: 'reports', label: 'Service Reports', count: num(life.n), href: `/service-reports?${qs({ customerId: C, status: 'all' })}` };
    if (svc) svc.items.splice(2, 0, item);
    else connections.push({ key: 'service', label: 'Service Management', items: [item] });
  }

  // ---- Assets & coverage ----
  const assetsGroup: ConnectionGroup = { key: 'assets', label: 'Assets & Coverage', items: [] };
  if (a.isAdmin || can(a, 'Asset', 'read')) {
    const r = (await db.execute(sql`
      select count(*)::int as total, count(*) filter (where s.warranty_end is not null and s.warranty_end >= ${today}::date)::int as warranty
      from assets s where s.customer_id = ${C} and s.deleted_at is null ${f.siteId ? sql`and s.site_id = ${f.siteId}` : sql``}`)).rows[0] as Record<string, unknown>;
    kpis.push(
      { key: 'assets', label: 'Assets', value: num(r.total), period: false, icon: 'box', hint: 'All assets recorded for the customer.', href: `${base}/assets` },
      { key: 'warranty', label: 'Under warranty', value: num(r.warranty), period: false, tone: 'good', icon: 'shield', hint: 'Assets whose warranty end date is today or later.', href: `${base}/assets` },
    );
    assetsGroup.items.push(
      { key: 'assets', label: 'Assets', count: num(r.total), href: `${base}/assets`, addHref: a.isAdmin || can(a, 'Asset', 'create') ? `${base}/assets/new` : undefined },
      { key: 'warranty', label: 'Warranty-covered Assets', count: num(r.warranty), href: `${base}/assets` },
    );
  }
  if (a.isAdmin || can(a, 'Serial Number', 'read')) {
    const n = (await db.execute(sql`select count(*)::int as n from erp_serials s where s.customer_id = ${C}`)).rows[0]?.n;
    assetsGroup.items.push({ key: 'serials', label: 'Serial Numbers (ERPNext)', count: num(n), href: `/serials?customerId=${C}` });
  }
  if (a.isAdmin || can(a, 'AMC Contract', 'read')) {
    const r = (await db.execute(sql`
      select count(*) filter (where not m.is_draft and m.start_date <= ${today}::date and m.end_date >= ${today}::date)::int as active,
             count(*)::int as total, count(*) filter (where m.renewed_from_id is not null)::int as renewals
      from amc_contracts m where m.customer_id = ${C} and m.deleted_at is null`)).rows[0] as Record<string, unknown>;
    kpis.push({ key: 'amc', label: 'Active AMC', value: num(r.active), period: false, tone: num(r.active) ? 'good' : undefined, icon: 'file-check', hint: 'Contracts in force today.', href: `${base}/amc` });
    assetsGroup.items.push(
      { key: 'amc', label: 'AMC Contracts', count: num(r.total), href: `${base}/amc`, addHref: a.isAdmin || can(a, 'AMC Contract', 'create') ? `${base}/amc/new` : undefined },
      { key: 'renewals', label: 'AMC Renewals', count: num(r.renewals), href: `${base}/amc` },
    );
  }
  if (assetsGroup.items.length) connections.push(assetsGroup);

  // ---- Communication & activities ----
  const comm: ConnectionGroup = { key: 'comm', label: 'Communication & Activities', items: [] };
  if (a.isAdmin || can(a, 'Communication', 'read')) {
    const p = async (from: string | null, to: string) => (await db.execute(sql`select count(*)::int as n from communications m where m.customer_id = ${C} and ${inRange(sql`m.created_at`, from, to, tz)}`)).rows[0]?.n;
    const cur = num(await p(range.from, range.to));
    const prev = range.prevTo ? num(await p(range.prevFrom, range.prevTo)) : null;
    kpis.push({ key: 'interactions', label: 'Interactions', value: cur, prev, period: true, icon: 'message', hint: 'Emails, WhatsApp messages and calls logged from HelpDesk Pro in the period.', href: `${base}/communications` });
    const by = (await db.execute(sql`select m.channel, count(*)::int as n from communications m where m.customer_id = ${C} group by m.channel`)).rows as { channel: string; n: number }[];
    const ch = (c: string) => num(by.find((x) => x.channel === c)?.n);
    comm.items.push(
      { key: 'calls', label: 'Customer Calls', count: ch('Call'), href: `${base}/communications` },
      { key: 'email', label: 'Emails', count: ch('Email'), href: `${base}/communications` },
      { key: 'whatsapp', label: 'WhatsApp', count: ch('WhatsApp'), href: `${base}/communications` },
    );
  }
  if (T) {
    const n = (await db.execute(sql`
      select count(*)::int as n from record_comments rc join tickets t on t.id = rc.record_id
      where rc.record_key = 'ticket' and rc.deleted_at is null and ${ticketWhere(C, T, f)}`)).rows[0]?.n;
    comm.items.push({ key: 'comments', label: 'Comments on Work Orders', count: num(n), href: `/tickets?${qs({ ...listQ, status: 'all' })}` });
  }
  if (followUps !== null) {
    kpis.push({ key: 'followups', label: 'Pending follow-ups', value: followUps, period: false, tone: followUps ? 'warn' : undefined, icon: 'repeat', hint: 'Submitted reports that need a further visit not booked yet.', href: `/service-reports?${qs({ customerId: C, status: 'all' })}` });
    comm.items.push({ key: 'followups', label: 'Pending Follow-ups', count: followUps, href: `/service-reports?${qs({ customerId: C, status: 'all' })}` });
  }
  // Customer feedback (portal answers and feedback taken by phone)
  if (T && (a.isAdmin || can(a, 'Customer Feedback', 'read'))) {
    const FW = sql`f.customer_id = ${C} and t.deleted_at is null and ${T} ${f.siteId ? sql`and t.site_id = ${f.siteId}` : sql``}`;
    const p = async (from: string | null, to: string) =>
      (await db.execute(sql`
        select count(*)::int as n, count(*) filter (where f.resolution = 'Yes')::int as yes, count(*) filter (where f.resolution is not null)::int as answered
        from feedback_requests f join tickets t on t.id = f.ticket_id
        where ${FW} and f.submitted_at is not null and ${inRange(sql`f.submitted_at`, from, to, tz)}`)).rows[0] as Record<string, unknown>;
    const cur = await p(range.from, range.to);
    const prev = range.prevTo ? await p(range.prevFrom, range.prevTo) : null;
    const pct = (r: Record<string, unknown> | null) => (r && num(r.answered) ? Math.round((num(r.yes) / num(r.answered)) * 1000) / 10 : null);
    kpis.push({ key: 'feedbackIn', label: 'Feedback received', value: num(cur.n), prev: prev ? num(prev.n) : null, period: true, upIsGood: true, icon: 'message', hint: 'Customer feedback received in the period.', href: `/feedback?${qs({ customerId: C, state: 'Received' })}` });
    metrics.push({ key: 'resolvedPct', label: 'Said issue resolved', value: pct(cur), prev: pct(prev), unit: '%', upIsGood: true, n: num(cur.answered), hint: 'Share of feedback answers saying "Yes, completely resolved" (portal answers only).' });
    const life = (await db.execute(sql`
      select count(*) filter (where f.submitted_at is not null)::int as received,
             count(*) filter (where f.submitted_at is null and f.status <> 'Revoked' and (f.expires_at is null or f.expires_at >= now()))::int as pending
      from feedback_requests f join tickets t on t.id = f.ticket_id where ${FW}`)).rows[0] as Record<string, unknown>;
    comm.items.push(
      { key: 'feedback', label: 'Customer Feedback', count: num(life.received), href: `/feedback?${qs({ customerId: C, state: 'Received' })}` },
      { key: 'feedbackPending', label: 'Feedback awaited', count: num(life.pending), href: `/feedback?${qs({ customerId: C, state: 'Pending' })}` },
    );
  }
  if (comm.items.length) connections.push(comm);

  // ---- Commercial (from the ERPNext serial number sync; only what was synced) ----
  if ((a.isAdmin || can(a, 'Serial Number', 'read')) && fieldReadable(a, 'Serial Number', 'salesDetails')) {
    const r = (await db.execute(sql`
      select count(distinct s.sales_order)::int as so, count(distinct s.delivery_note)::int as dn, count(distinct s.sales_invoice)::int as si
      from erp_serials s where s.customer_id = ${C}`)).rows[0] as Record<string, unknown>;
    const erp = (ctx.erpUrl ?? '').replace(/\/+$/, '');
    const link = (dt: string) => `${erp}/app/${dt}?customer=${encodeURIComponent(cust.erpnext_id)}`;
    connections.push({
      key: 'commercial',
      label: 'Commercial (ERPNext)',
      items: [
        { key: 'so', label: 'Sales Orders', count: num(r.so), href: link('sales-order'), external: true, hint: 'Found through synced serial numbers; the full list opens in ERPNext' },
        { key: 'dn', label: 'Delivery Notes', count: num(r.dn), href: link('delivery-note'), external: true, hint: 'Found through synced serial numbers; the full list opens in ERPNext' },
        { key: 'si', label: 'Sales Invoices', count: num(r.si), href: link('sales-invoice'), external: true, hint: 'Invoices are kept in Tally; only ERPNext invoices are counted' },
      ],
    });
  }

  // ---- Header ----
  const last = (await db.execute(sql`
    select greatest(
      (select max(t.updated_at) from tickets t where t.customer_id = ${C} and t.deleted_at is null and ${T ?? sql`false`}),
      (select max(c.updated_at) from service_calls c where c.customer_id = ${C} and c.deleted_at is null and ${Cs ?? sql`false`}),
      (select max(m.created_at) from communications m where m.customer_id = ${C} and ${a.isAdmin || can(a, 'Communication', 'read') ? sql`true` : sql`false`})
    ) as at`)).rows[0]?.at as string | Date | null;
  const sites = (await db.execute(sql`select id, site_name from sites where customer_id = ${C} and deleted_at is null order by site_name`)).rows as { id: number; site_name: string }[];
  const cats = (await db.execute(sql`select id, category_name, parent_id from ticket_categories where is_active order by category_name`)).rows as { id: number; category_name: string; parent_id: number | null }[];
  const parent = (id: number | null) => cats.find((x) => x.id === id)?.category_name;

  return {
    kind: 'customer',
    header: {
      title: cust.customer_name,
      code: cust.erpnext_id,
      typeLabel: 'Customer',
      status: cust.status,
      statusTone: cust.status === 'Blocked' ? 'bad' : 'good',
      subtitle: cust.customer_group,
      lastActivityAt: last ? new Date(last).toISOString() : null,
    },
    range,
    filters: {
      siteId: sites.map((s) => ({ value: String(s.id), label: s.site_name })),
      categoryId: cats.map((c) => ({ value: String(c.id), label: c.parent_id ? `${parent(c.parent_id)} › ${c.category_name}` : c.category_name })).sort((x, y) => x.label.localeCompare(y.label)),
      status: ['New', 'Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material', 'Resolved', 'Closed', 'Cancelled'].map((s) => ({ value: s, label: s })),
    },
    kpis,
    connections,
    charts,
    metrics,
    timelineTypes: CUSTOMER_EVENT_TYPES,
    actions: [
      ...(T && (a.isAdmin || can(a, 'Ticket', 'create')) ? [{ label: '+ Work Order', href: `/tickets/new?customerId=${C}`, primary: true }] : []),
      ...(a.isAdmin || can(a, 'Asset', 'read') ? [{ label: 'Assets', href: `${base}/assets` }] : []),
      ...(a.isAdmin || can(a, 'AMC Contract', 'read') ? [{ label: 'AMC', href: `${base}/amc` }] : []),
      ...(T ? [{ label: 'Service history', href: `${base}/tickets` }] : []),
    ],
  };
}

// ---- Timeline ----------------------------------------------------------------------------

export const CUSTOMER_EVENT_TYPES = [
  { value: 'wo', label: 'Work Orders' },
  { value: 'visit', label: 'Visits & engineers' },
  { value: 'report', label: 'Service Reports' },
  { value: 'feedback', label: 'Feedback' },
  { value: 'comm', label: 'Interactions' },
];

/** Events newest first, 30 at a time (offset). Each part follows the viewer's permissions. */
export async function customerTimeline(db: Db, customerId: number, query: Record<string, unknown>, ctx: DashCtx) {
  guard(ctx);
  await loadCustomer(db, customerId);
  const tz = ctx.timezone;
  const range = parseRange(query, tz);
  const f = filtersOf(query);
  const scope = scopeFor(ctx);
  const types = typeof query.types === 'string' && query.types ? query.types.split(',') : CUSTOMER_EVENT_TYPES.map((t) => t.value);
  const offset = Math.max(0, Math.min(10_000, Number(query.offset) || 0));
  const limit = 30;
  const C = customerId;
  const R = (col: SQL) => inRange(col, range.from, range.to, tz);
  const parts: SQL[] = [];
  const name = (uid: SQL) => sql`(select coalesce(nullif(u.full_name, ''), u.username) from users u where u.id = ${uid})`;

  if (scope.tickets && types.includes('wo')) {
    const W = ticketWhere(C, scope.tickets, f, false);
    parts.push(sql`
      select t.created_at as at, 'wo' as type, 'Work Order logged' as title, t.ticket_no as ref, '/tickets/' || t.id as href,
             ${name(sql`t.created_by`)} as who, t.status as status, t.subject as text, si.site_name as site
      from tickets t join sites si on si.id = t.site_id where ${W} and ${R(sql`t.created_at`)}`);
    parts.push(sql`
      select a.created_at, 'wo', case a.activity_type when 'Status change' then 'Status changed' when 'Assignment' then 'Assigned' when 'Call' then 'Call logged' else a.activity_type end,
             t.ticket_no, '/tickets/' || t.id, ${name(sql`a.user_id`)}, t.status, left(a.message, 240), si.site_name
      from ticket_activities a join tickets t on t.id = a.ticket_id join sites si on si.id = t.site_id
      where ${W} and a.activity_type in ('Status change', 'Assignment', 'Call', 'Note', 'WhatsApp', 'Email') and ${R(sql`a.created_at`)}`);
  }
  if (scope.tickets && types.includes('feedback')) {
    const W = ticketWhere(C, scope.tickets, f, false);
    parts.push(sql`
      select t.feedback_at, 'feedback', 'Customer feedback received', t.ticket_no, '/tickets/' || t.id, nullif(t.feedback_by, ''),
             t.feedback_rating || ' ★', left(t.feedback_comment, 240), si.site_name
      from tickets t join sites si on si.id = t.site_id where ${W} and t.feedback_at is not null and ${R(sql`t.feedback_at`)}`);
  }
  if (scope.calls && types.includes('visit')) {
    const CW = callWhere(C, scope.calls, f);
    const eng = sql`(select string_agg(e.engineer_name, ', ' order by ce.is_lead desc) from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = c.id)`;
    parts.push(sql`
      select c.created_at, 'visit', case when c.parent_call_id is null then 'Visit created' else 'Follow-up visit created' end, c.call_no, '/calls/' || c.id,
             ${name(sql`c.created_by`)}, c.status, c.call_type || coalesce(' · ' || to_char(c.scheduled_date, 'DD Mon YYYY'), ' · not scheduled') || ' · ' || c.subject, si.site_name
      from service_calls c join sites si on si.id = c.site_id where ${CW} and ${R(sql`c.created_at`)}`);
    parts.push(sql`
      select ce.assigned_at, 'visit', 'Engineer assigned', c.call_no, '/calls/' || c.id, e.engineer_name, c.status,
             case when ce.is_lead then 'Lead engineer' else 'Helper' end || coalesce(' · visit on ' || to_char(c.scheduled_date, 'DD Mon YYYY'), ''), si.site_name
      from call_engineers ce join service_calls c on c.id = ce.call_id join engineers e on e.id = ce.engineer_id join sites si on si.id = c.site_id
      where ${CW} and ${R(sql`ce.assigned_at`)}`);
    parts.push(sql`
      select ce.on_the_way_at, 'visit', 'Engineer on the way', c.call_no, '/calls/' || c.id, e.engineer_name, c.status, c.subject, si.site_name
      from call_engineers ce join service_calls c on c.id = ce.call_id join engineers e on e.id = ce.engineer_id join sites si on si.id = c.site_id
      where ${CW} and ce.on_the_way_at is not null and ${R(sql`ce.on_the_way_at`)}`);
    parts.push(sql`
      select ce.reached_at, 'visit', 'Engineer checked in at site', c.call_no, '/calls/' || c.id, e.engineer_name, c.status,
             coalesce(ce.reached_distance_m || ' m from the site pin', ''), si.site_name
      from call_engineers ce join service_calls c on c.id = ce.call_id join engineers e on e.id = ce.engineer_id join sites si on si.id = c.site_id
      where ${CW} and ce.reached_at is not null and ${R(sql`ce.reached_at`)}`);
    parts.push(sql`
      select c.started_at, 'visit', 'Work started', c.call_no, '/calls/' || c.id, ${eng}, c.status, c.subject, si.site_name
      from service_calls c join sites si on si.id = c.site_id where ${CW} and c.started_at is not null and ${R(sql`c.started_at`)}`);
    parts.push(sql`
      select c.completed_at, 'visit', 'Visit completed', c.call_no, '/calls/' || c.id, coalesce(${name(sql`c.completed_by`)}, ${eng}), c.status, left(c.work_done, 240), si.site_name
      from service_calls c join sites si on si.id = c.site_id where ${CW} and c.completed_at is not null and ${R(sql`c.completed_at`)}`);
  }
  if (scope.reports && types.includes('report')) {
    const RW = sql`r.customer_id = ${C} and r.deleted_at is null and ${scope.reports} ${f.siteId ? sql`and r.site_id = ${f.siteId}` : sql``}`;
    parts.push(sql`
      select ap.action_at, 'report', 'Service Report ' || lower(ap.action), r.report_no, '/service-reports/' || r.id, ${name(sql`ap.action_by`)}, r.status,
             coalesce(nullif(r.equipment_status, ''), '') || case when ap.remarks <> '' then ' · ' || left(ap.remarks, 200) else '' end, si.site_name
      from service_report_approvals ap join service_reports r on r.id = ap.report_id join sites si on si.id = r.site_id
      where ${RW} and ${R(sql`ap.action_at`)}`);
  }
  if ((ctx.access.isAdmin || can(ctx.access, 'Communication', 'read')) && types.includes('comm')) {
    parts.push(sql`
      select m.created_at, 'comm', m.channel || case m.channel when 'Call' then ' logged' else ' sent' end, null, ${`/customers/${C}/communications`}, ${name(sql`m.user_id`)}, m.status,
             coalesce(nullif(m.subject, ''), left(regexp_replace(m.body, '<[^>]+>', ' ', 'g'), 200)), null
      from communications m where m.customer_id = ${C} and ${R(sql`m.created_at`)}`);
  }
  if (!parts.length) return { events: [] as TimelineEvent[], more: false };
  const rows = (await db.execute(sql`
    select * from (${sql.join(parts, sql` union all `)}) e(at, type, title, ref, href, who, status, text, site)
    order by at desc nulls last limit ${limit + 1} offset ${offset}`)).rows as Record<string, unknown>[];
  const events: TimelineEvent[] = rows.slice(0, limit).map((r) => ({
    at: new Date(r.at as string).toISOString(),
    type: String(r.type),
    title: String(r.title),
    ref: (r.ref as string) ?? null,
    href: (r.href as string) ?? null,
    who: (r.who as string) ?? null,
    status: (r.status as string) ?? null,
    text: String(r.text ?? '').trim(),
    site: (r.site as string) ?? null,
  }));
  return { events, more: rows.length > limit };
}
