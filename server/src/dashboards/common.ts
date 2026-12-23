/**
 * 360° dashboards (Customer, Engineer, User): the parts all three share.
 *
 *  - Date range presets (today … this year, all time, custom) and the previous period of the same length.
 *  - Scope fragments: what the viewer may count (Work Orders, Visits, Service Reports), so every number on
 *    a dashboard follows the same rules as the lists it links to.
 *  - The answer shape: header, KPI cards, connection groups, charts, metrics. The screens draw any of the
 *    three dashboards from this one shape.
 */
import { sql, type SQL } from 'drizzle-orm';
import { level, type Access } from '../auth/permissions.js';
import { invalid } from '../lib/errors.js';

export type DashCtx = { userId: number; access: Access; timezone: string; erpUrl?: string };

export const RANGE_PRESETS = ['today', 'week', 'month', 'prev_month', '3m', '6m', 'year', 'all', 'custom'] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export type Range = { preset: RangePreset; from: string | null; to: string; prevFrom: string | null; prevTo: string | null; label: string };

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const addDays = (s: string, n: number) => ymd(new Date(day(s).getTime() + n * 86_400_000));
const addMonths = (s: string, n: number) => {
  const d = day(s);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return ymd(target);
};
const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(day(s).getTime());

export function todayIn(tz: string, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
}

const LABELS: Record<RangePreset, string> = {
  today: 'Today', week: 'This week', month: 'This month', prev_month: 'Previous month', '3m': 'Last 3 months', '6m': 'Last 6 months', year: 'This year', all: 'All time', custom: 'Custom',
};

/** Range from the query (?range=…&from=…&to=…). Default: last 6 months. */
export function parseRange(q: Record<string, unknown>, tz: string, now = new Date()): Range {
  const preset = (RANGE_PRESETS as readonly string[]).includes(String(q.range)) ? (q.range as RangePreset) : '6m';
  const today = todayIn(tz, now);
  let from: string | null;
  let to = today;
  switch (preset) {
    case 'today':
      from = today;
      break;
    case 'week': {
      const dow = (day(today).getUTCDay() + 6) % 7; // Monday = 0
      from = addDays(today, -dow);
      break;
    }
    case 'month':
      from = `${today.slice(0, 8)}01`;
      break;
    case 'prev_month': {
      from = addMonths(`${today.slice(0, 8)}01`, -1);
      to = addDays(`${today.slice(0, 8)}01`, -1);
      break;
    }
    case '3m':
      from = addDays(addMonths(today, -3), 1);
      break;
    case '6m':
      from = addDays(addMonths(today, -6), 1);
      break;
    case 'year':
      from = `${today.slice(0, 4)}-01-01`;
      break;
    case 'all':
      from = null;
      break;
    case 'custom': {
      if (!isDate(q.from) || !isDate(q.to)) throw invalid({ range: 'Choose both dates for a custom range.' });
      if (q.from > q.to) throw invalid({ range: 'The start date is after the end date.' });
      if (day(q.to).getTime() - day(q.from).getTime() > 5 * 366 * 86_400_000) throw invalid({ range: 'Choose a range of five years or less.' });
      from = q.from;
      to = q.to;
      break;
    }
  }
  let prevFrom: string | null = null;
  let prevTo: string | null = null;
  if (from) {
    if (preset === 'month' || preset === 'prev_month') {
      // Same days of the month before (1st … same day), so "this month so far" compares fairly
      prevFrom = addMonths(from, -1);
      prevTo = preset === 'month' ? addMonths(to, -1) : addDays(from, -1);
    } else {
      const len = Math.round((day(to).getTime() - day(from).getTime()) / 86_400_000) + 1;
      prevTo = addDays(from, -1);
      prevFrom = addDays(prevTo, -(len - 1));
    }
  }
  const label = preset === 'custom' ? `${from} – ${to}` : LABELS[preset];
  return { preset, from, to, prevFrom, prevTo, label };
}

/** "timestamp falls in [from, to]" in the company time zone. Null from = since the start. */
export function inRange(col: SQL, from: string | null, to: string, tz: string): SQL {
  const d = sql`(${col} at time zone ${tz})::date`;
  return from ? sql`(${d} between ${from}::date and ${to}::date)` : sql`(${d} <= ${to}::date)`;
}
/** Same for a date column. */
export function dateInRange(col: SQL, from: string | null, to: string): SQL {
  return from ? sql`(${col} between ${from}::date and ${to}::date)` : sql`(${col} <= ${to}::date)`;
}

/** Months (YYYY-MM) a chart shows for the range: at most the last 24. */
export function monthsOf(from: string, to: string): string[] {
  const out: string[] = [];
  let m = `${from.slice(0, 7)}-01`;
  const end = `${to.slice(0, 7)}-01`;
  while (m <= end && out.length < 400) {
    out.push(m.slice(0, 7));
    m = addMonths(m, 1);
  }
  return out.slice(-24);
}

// ---- What the viewer may count ---------------------------------------------------------

export type Scope = { tickets: SQL | null; calls: SQL | null; reports: SQL | null };

/**
 * Row filters for alias t (tickets), c (service_calls) and r (service_reports), the same as the lists use.
 * null = the viewer may not read that document type at all (the section is left out).
 */
export function scopeFor(ctx: DashCtx): Scope {
  const a = ctx.access;
  const u = ctx.userId;
  const engOf = (call: SQL) => sql`exists (select 1 from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = ${call} and e.user_id = ${u})`;
  const t = a.isAdmin ? 'all' : level(a, 'Ticket', 'read');
  const c = a.isAdmin ? 'all' : level(a, 'Service Call', 'read');
  const r = a.isAdmin ? 'all' : level(a, 'Service Report', 'read');
  return {
    tickets: !t ? null : t === 'all' ? sql`true` : sql`(t.agent_id = ${u} or t.created_by = ${u})`,
    calls: !c ? null : c === 'all' ? sql`true` : sql`(c.created_by = ${u} or c.coordinator_id = ${u} or ${engOf(sql`c.id`)})`,
    reports: !r ? null : r === 'all' ? sql`true` : sql`(r.created_by = ${u} or ${engOf(sql`r.call_id`)})`,
  };
}

// ---- Answer shape ----------------------------------------------------------------------------

/** One KPI card. `period` = counted in the chosen date range (compared with the previous period); else a lifetime / current figure. */
export type Kpi = {
  key: string;
  label: string;
  value: number | null;
  prev?: number | null;
  period: boolean;
  unit?: '' | '%' | 'h' | 'min' | '★';
  /** Is a rise good (true), bad (false) or neither (undefined)? Colours the comparison. */
  upIsGood?: boolean;
  tone?: 'good' | 'warn' | 'bad' | 'info';
  icon: string;
  hint: string;
  href?: string;
};
export type Connection = { key: string; label: string; count: number | null; href?: string; addHref?: string; external?: boolean; hint?: string };
export type ConnectionGroup = { key: string; label: string; items: Connection[] };
export type Series = { key: string; label: string; values: number[] };
export type Chart =
  | { key: string; kind: 'bars'; title: string; months: string[]; series: Series[]; href?: (string | null)[] }
  | { key: string; kind: 'ranking'; title: string; rows: { label: string; value: number; href?: string }[] }
  | { key: string; kind: 'donut'; title: string; rows: { label: string; value: number; href?: string }[] };
export type Metric = { key: string; label: string; value: number | null; prev?: number | null; unit: '' | '%' | 'h' | 'min' | '★' | 'd'; upIsGood?: boolean; hint: string; n?: number };

export type Dashboard360 = {
  kind: 'customer' | 'engineer' | 'user' | 'project';
  header: { title: string; code: string; typeLabel: string; status: string; statusTone: 'good' | 'warn' | 'bad' | 'muted'; subtitle: string; lastActivityAt: string | null };
  range: Range;
  filters: Record<string, { value: string; label: string }[]>;
  kpis: Kpi[];
  connections: ConnectionGroup[];
  charts: Chart[];
  metrics: Metric[];
  timelineTypes: { value: string; label: string }[];
  actions: { label: string; href: string; primary?: boolean }[];
  /** Project dashboards: the ERPNext project's own details. */
  project?: Record<string, unknown>;
};

/** Average or null when nothing to average (never 0 for "no data"). */
export const avgOrNull = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
export const num = (v: unknown) => Number(v ?? 0);

/** Query-string helper for links to filtered lists. */
export const qs = (o: Record<string, string | number | null | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

export type TimelineEvent = {
  at: string;
  type: string;
  title: string;
  ref: string | null;
  href: string | null;
  who: string | null;
  status: string | null;
  text: string;
  customer?: string | null;
  site?: string | null;
};
