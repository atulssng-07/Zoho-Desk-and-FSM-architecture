/**
 * Customer Feedback module: list, analytics and CSV export of feedback requests.
 *
 * Definitions
 *  - Requested       = work orders that got a feedback link (counted once, even if the link was replaced).
 *  - Received        = those with an answer (customer link or taken by phone).
 *  - Response rate   = Received ÷ Requested (N/A when nothing was requested).
 *  - Pending         = open link, not answered, not expired.
 * The date range is on the service completion date. Rows follow the viewer's work order access.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { scopeFor } from '../dashboards/common.js';
import { invalid } from '../lib/errors.js';
import { RESOLUTION_LABEL, type FbCtx } from './portal.service.js';

const PAGE = 25;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const STATES = ['Received', 'Pending', 'Expired', 'Replaced'] as const;
const intOrNull = (v: unknown) => (typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : null);
const dateOrNull = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

function where(q: Record<string, unknown>, ctx: FbCtx, opts: { state?: boolean } = { state: true }) {
  const scope = scopeFor({ userId: ctx.userId, access: ctx.access, timezone: ctx.timezone }).tickets ?? sql`false`;
  const tz = ctx.timezone;
  const parts: SQL[] = [sql`t.deleted_at is null`, scope];
  const from = dateOrNull(q.from);
  const to = dateOrNull(q.to);
  if (from && to && from > to) throw invalid({ from: 'The start date is after the end date.' });
  if (from) parts.push(sql`(f.completed_at at time zone ${tz})::date >= ${from}::date`);
  if (to) parts.push(sql`(f.completed_at at time zone ${tz})::date <= ${to}::date`);
  const customerId = intOrNull(q.customerId);
  if (customerId) parts.push(sql`f.customer_id = ${customerId}`);
  const engineerId = intOrNull(q.engineerId);
  if (engineerId) parts.push(sql`f.engineer_id = ${engineerId}`);
  if (typeof q.projectId === 'string' && q.projectId && q.projectId.length <= 140) parts.push(sql`t.project_id = ${q.projectId}`);
  const ticketId = intOrNull(q.ticketId);
  if (ticketId) parts.push(sql`f.ticket_id = ${ticketId}`);
  const rating = intOrNull(q.rating);
  if (rating && rating >= 1 && rating <= 5) parts.push(sql`f.overall_rating = ${rating}`);
  if (typeof q.resolution === 'string' && q.resolution in RESOLUTION_LABEL) parts.push(sql`f.resolution = ${q.resolution}`);
  if (typeof q.q === 'string' && q.q.trim()) {
    const like = `%${q.q.trim().slice(0, 80).replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    parts.push(sql`(f.feedback_no ilike ${like} or t.ticket_no ilike ${like} or cu.customer_name ilike ${like} or f.contact_name ilike ${like} or f.comment ilike ${like})`);
  }
  if (opts.state && typeof q.state === 'string' && (STATES as readonly string[]).includes(q.state)) parts.push(stateIs(q.state));
  return sql.join(parts, sql` and `);
}
const stateIs = (s: string) =>
  ({
    Received: sql`f.submitted_at is not null`,
    Pending: sql`(f.submitted_at is null and f.status <> 'Revoked' and (f.expires_at is null or f.expires_at >= now()))`,
    Expired: sql`(f.submitted_at is null and f.status <> 'Revoked' and f.expires_at < now())`,
    Replaced: sql`(f.submitted_at is null and f.status = 'Revoked')`,
  })[s]!;
const STATE_SQL = sql`case when f.submitted_at is not null then 'Received' when f.status = 'Revoked' then 'Replaced'
  when f.expires_at < now() then 'Expired' else f.status end`;
const FROM = sql`feedback_requests f join tickets t on t.id = f.ticket_id join customers cu on cu.id = f.customer_id left join engineers e on e.id = f.engineer_id`;

type Row = {
  id: number; feedbackNo: string; ticketId: number; ticketNo: string; customerId: number; customerName: string; contactName: string;
  engineerId: number | null; engineerName: string | null; completedAt: string | null; overallRating: number | null; behaviour: string | null;
  resolution: string | null; comment: string; submittedAt: string | null; source: string | null; state: string; createdAt: string;
};
const COLS = sql`f.id, f.feedback_no as "feedbackNo", f.ticket_id as "ticketId", t.ticket_no as "ticketNo", f.customer_id as "customerId",
  cu.customer_name as "customerName", f.contact_name as "contactName", f.engineer_id as "engineerId", e.engineer_name as "engineerName",
  f.completed_at as "completedAt", f.overall_rating as "overallRating", f.behaviour, f.resolution, f.comment, f.submitted_at as "submittedAt",
  f.source, ${STATE_SQL} as state, f.created_at as "createdAt"`;

export async function feedbackList(db: Db, q: Record<string, unknown>, ctx: FbCtx) {
  const page = Math.max(1, Math.min(100_000, Number(q.page) || 1));
  const W = where(q, ctx);
  const rows = (await db.execute(sql`select ${COLS} from ${FROM} where ${W} order by coalesce(f.submitted_at, f.created_at) desc, f.id desc limit ${PAGE} offset ${(page - 1) * PAGE}`)).rows as Row[];
  const total = Number((await db.execute(sql`select count(*)::int as n from ${FROM} where ${W}`)).rows[0]?.n ?? 0);
  const counts = (await db.execute(sql`select ${STATE_SQL} as s, count(*)::int as n from ${FROM} where ${where(q, ctx, { state: false })} group by 1`)).rows as { s: string; n: number }[];
  const n = (s: string) => counts.filter((c) => c.s === s || (s === 'Pending' && ['Link Generated', 'WhatsApp Opened', 'Sent'].includes(c.s))).reduce((a, c) => a + Number(c.n), 0);
  return {
    items: rows.map((r) => ({ ...r, completedAt: iso(r.completedAt), submittedAt: iso(r.submittedAt), createdAt: iso(r.createdAt)!, resolutionLabel: r.resolution ? RESOLUTION_LABEL[r.resolution] : null })),
    total,
    page,
    pageSize: PAGE,
    counts: { all: counts.reduce((a, c) => a + Number(c.n), 0), Received: n('Received'), Pending: n('Pending'), Expired: n('Expired'), Replaced: n('Replaced') },
    filters: {
      engineers: (await db.execute(sql`select distinct e.id, e.engineer_name as name from feedback_requests f join engineers e on e.id = f.engineer_id order by 2`)).rows,
    },
  };
}

export async function feedbackSummary(db: Db, q: Record<string, unknown>, ctx: FbCtx) {
  const W = where({ ...q, rating: undefined, resolution: undefined }, ctx, { state: false });
  const tz = ctx.timezone;
  const head = (await db.execute(sql`
    select count(distinct f.ticket_id)::int as requested,
           count(distinct f.ticket_id) filter (where f.submitted_at is not null)::int as received,
           count(*) filter (where ${stateIs('Pending')})::int as pending,
           count(*) filter (where ${stateIs('Expired')})::int as expired,
           avg(f.overall_rating) filter (where f.submitted_at is not null) as avg_rating,
           count(*) filter (where f.resolution = 'Yes')::int as res_yes,
           count(*) filter (where f.resolution = 'Partial')::int as res_partial,
           count(*) filter (where f.resolution = 'No')::int as res_no
    from ${FROM} where ${W}`)).rows[0] as Record<string, unknown>;
  const dist = (await db.execute(sql`select f.overall_rating as r, count(*)::int as n from ${FROM} where ${W} and f.submitted_at is not null group by 1`)).rows as { r: number; n: number }[];
  const months = (await db.execute(sql`
    select to_char(f.submitted_at at time zone ${tz}, 'YYYY-MM') as month, count(*)::int as n, round(avg(f.overall_rating), 2) as avg
    from ${FROM} where ${W} and f.submitted_at is not null group by 1 order by 1 desc limit 12`)).rows as { month: string; n: number; avg: string }[];
  const byEngineer = (await db.execute(sql`
    select e.id, e.engineer_name as name, count(*)::int as n, round(avg(f.overall_rating), 2) as avg,
           round(avg(case f.behaviour when 'Excellent' then 5 when 'Good' then 4 when 'Average' then 3 when 'Poor' then 1 end), 2) as behaviour,
           count(*) filter (where f.resolution = 'No')::int as unresolved
    from ${FROM} where ${W} and f.submitted_at is not null and f.engineer_id is not null
    group by e.id, e.engineer_name order by n desc, name limit 20`)).rows;
  const byCustomer = (await db.execute(sql`
    select cu.id, cu.customer_name as name, count(*)::int as n, round(avg(f.overall_rating), 2) as avg
    from ${FROM} where ${W} and f.submitted_at is not null
    group by cu.id, cu.customer_name order by n desc, name limit 10`)).rows;
  const requested = Number(head.requested);
  const received = Number(head.received);
  return {
    requested,
    received,
    responseRate: requested ? Math.round((received / requested) * 1000) / 10 : null,
    pending: Number(head.pending),
    expired: Number(head.expired),
    avgRating: head.avg_rating === null ? null : Math.round(Number(head.avg_rating) * 10) / 10,
    distribution: [5, 4, 3, 2, 1].map((r) => ({ rating: r, n: Number(dist.find((d) => Number(d.r) === r)?.n ?? 0) })),
    resolution: { Yes: Number(head.res_yes), Partial: Number(head.res_partial), No: Number(head.res_no) },
    months: months.reverse().map((m) => ({ month: m.month, n: Number(m.n), avg: Number(m.avg) })),
    byEngineer,
    byCustomer,
  };
}

/** CSV with the same filters and access as the list. Cells that start like a formula are made plain text. */
export async function feedbackCsv(db: Db, q: Record<string, unknown>, ctx: FbCtx) {
  const rows = (await db.execute(sql`select ${COLS} from ${FROM} where ${where(q, ctx)} order by coalesce(f.submitted_at, f.created_at) desc, f.id desc limit 20000`)).rows as Row[];
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const when = (v: string | null) => (v ? new Date(v).toLocaleString('en-IN', { timeZone: ctx.timezone }) : '');
  const head = ['Feedback ID', 'Work Order', 'Customer', 'Contact Person', 'Engineer', 'Service Completed', 'Overall Rating', 'Engineer Behaviour', 'Issue Resolved', 'Comments', 'Submitted On', 'Source', 'Status'];
  const lines = rows.map((r) =>
    [r.feedbackNo, r.ticketNo, r.customerName, r.contactName, r.engineerName ?? '', when(r.completedAt), r.overallRating ?? '', r.behaviour ?? '', r.resolution ? RESOLUTION_LABEL[r.resolution] : '', r.comment, when(r.submittedAt), r.source ?? '', r.state]
      .map(cell)
      .join(','),
  );
  return `\uFEFF${[head.join(','), ...lines].join('\r\n')}\r\n`;
}
