/**
 * Home: choose a dashboard at the top right (Home, Service Calls, Tickets, AMC, Engineers).
 * The choice is kept in the address (?view=) and remembered on this computer.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, CALL_STATUS_BADGE, todayIST } from '../api';
import { ago } from '../components/maps';
import { useCan } from '../App';
import { PerformanceView } from './performance/Performance';

type Dash = { key: string; label: string };
type Row = Record<string, unknown>;
const SERIES = { logged: '#1d5fbf', completed: '#e8590c' }; // validated pair (CVD ΔE 26.6)
const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
const dayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const TICKET_BADGE: Record<string, string> = { New: 'badge badge-blue', 'In Progress': 'badge badge-amber', 'Visit Required': 'badge badge-amber' };
const badge = (kind: unknown, status: string) => (kind === 'Ticket' ? (TICKET_BADGE[status] ?? 'badge') : (CALL_STATUS_BADGE[status] ?? 'badge'));
const linkOf = (r: Row) => (r.kind === 'Ticket' ? `/tickets/${r.id}` : `/calls/${r.id}`);

export function Home() {
  const [params, setParams] = useSearchParams();
  const [dashboards, setDashboards] = useState<Dash[] | null>(null);
  const [error, setError] = useState('');
  const saved = (() => {
    try {
      return localStorage.getItem('hdp.dashboard') ?? 'home';
    } catch {
      return 'home';
    }
  })();
  const view = params.get('view') ?? saved;
  const month = params.get('month') ?? todayIST().slice(0, 7);

  useEffect(() => {
    api<{ dashboards: Dash[] }>('GET', '/dashboard')
      .then((r) => setDashboards(r.dashboards))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.'));
  }, []);

  const current = dashboards?.find((d) => d.key === view) ?? dashboards?.[0];
  const choose = (key: string) => {
    try {
      localStorage.setItem('hdp.dashboard', key);
    } catch {
      /* private mode */
    }
    const next = new URLSearchParams(params);
    next.set('view', key);
    setParams(next);
  };
  const setMonth = (m: string) => {
    const next = new URLSearchParams(params);
    next.set('month', m);
    setParams(next);
  };
  const showsMonth = current && ['home', 'tickets', 'engineers'].includes(current.key) && params.get('sub') !== 'performance';

  return (
    <>
      <div className="page-head dash-head">
        <div>
          <h1>{current?.key === 'home' || !current ? 'Home' : `${current.label} dashboard`}</h1>
          <p className="muted">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
        </div>
        <div className="head-actions">
          {showsMonth && (
            <label className="inline small">
              Month <input type="month" value={month} max={todayIST().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
            </label>
          )}
          {dashboards && dashboards.length > 1 && (
            <select className="dash-select" value={current?.key} onChange={(e) => choose(e.target.value)} aria-label="Dashboard">
              {dashboards.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.label}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {dashboards && dashboards.length === 0 && <p className="muted">No dashboards for your role.</p>}
      {current?.key === 'home' && <HomeView month={month} />}
      {current?.key === 'calls' && <CallsView />}
      {current?.key === 'tickets' && <TicketsView month={month} />}
      {current?.key === 'amc' && <AmcView />}
      {current?.key === 'engineers' && <EngineersView month={month} />}
    </>
  );
}

/** Load a dashboard; refresh every minute while the page is open. */
function useDash<T>(key: string, month?: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stop = false;
    const load = () =>
      api<T>('GET', `/dashboard/${key}${month ? `?month=${month}` : ''}`)
        .then((d) => !stop && (setData(d), setError('')))
        .catch((err) => !stop && setError(err instanceof ApiError ? err.message : 'Could not load the dashboard.'));
    setData(null);
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 60_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [key, month]);
  return { data, error };
}

function Card({ label, value, hint, to, tone }: { label: string; value: ReactNode; hint?: string; to?: string; tone?: 'warn' | 'bad' | 'good' }) {
  const body = (
    <>
      <span className="kpi-label">{label}</span>
      <span className={`kpi-value${tone ? ` tone-${tone}` : ''}`}>{value}</span>
      {hint && <span className="kpi-hint">{hint}</span>}
    </>
  );
  return to ? (
    <Link to={to} className="card kpi kpi-link">
      {body}
    </Link>
  ) : (
    <div className="card kpi">{body}</div>
  );
}

function Loading({ error }: { error: string }) {
  return error ? <div className="alert alert-error">{error}</div> : <p className="muted">Loading…</p>;
}

/** Simple bar list: one row per item, bar length = share of the largest. */
function BarList({ items, color = SERIES.logged, empty = 'Nothing yet.' }: { items: { label: string; n: number; to?: string }[]; color?: string; empty?: string }) {
  const max = Math.max(1, ...items.map((i) => i.n));
  if (!items.length) return <p className="muted small">{empty}</p>;
  return (
    <ul className="barlist">
      {items.map((i) => (
        <li key={i.label} title={`${i.label}: ${i.n}`}>
          <span className="bl-label">{i.to ? <Link to={i.to}>{i.label}</Link> : i.label}</span>
          <span className="bl-track">
            <span className="bl-bar" style={{ width: `${(i.n / max) * 100}%`, background: color }} />
          </span>
          <span className="bl-n">{i.n}</span>
        </li>
      ))}
    </ul>
  );
}

// ---- Home ----------------------------------------------------------------------------

type HomeData = {
  month: string;
  cards: Record<string, number>;
  trend: { month: string; logged: number; completed: number }[];
  openWork: Row[];
  byEngineer: { id: number; name: string; zone: string; completed: number; asLead: number; open: number; today: number }[];
  canTickets: boolean;
  canCalls: boolean;
};

function HomeView({ month }: { month: string }) {
  const { data, error } = useDash<HomeData>('home', month);
  const [filter, setFilter] = useState('All');
  const [q, setQ] = useState('');
  const statuses = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of data?.openWork ?? []) m.set(String(r.status), (m.get(String(r.status)) ?? 0) + 1);
    return [...m.entries()];
  }, [data]);
  if (!data) return <Loading error={error} />;
  const c = data.cards;
  const rows = data.openWork.filter(
    (r) =>
      (filter === 'All' || r.status === filter) &&
      (!q || [r.no, r.subject, r.customerName, r.siteName, r.city, r.contactName, r.contactMobile].some((v) => String(v ?? '').toLowerCase().includes(q.toLowerCase()))),
  );
  const isNow = month === todayIST().slice(0, 7);

  return (
    <>
      <div className="kpi-grid">
        {data.canCalls && <Card label={`Total calls · ${monthLabel(month)}`} value={c.callsInMonth} hint="Service calls logged" to="/planner" />}
        {data.canCalls && <Card label={`Completed work orders · ${monthLabel(month)}`} value={c.completedInMonth} tone="good" hint={c.callsInMonth ? `${Math.round((c.completedInMonth / Math.max(1, c.callsInMonth)) * 100)}% of logged` : undefined} />}
        {data.canCalls && <Card label="Open calls (now)" value={c.openCalls} to="/planner" />}
        {data.canCalls && <Card label="Waiting for a date" value={c.needDate} tone={c.needDate ? 'warn' : undefined} hint="Pending assignment + reschedule" to="/planner?view=board" />}
        {data.canCalls && <Card label="Visits today" value={c.visitsToday} to="/planner?view=board" />}
        {data.canTickets && <Card label="New work orders" value={c.ticketsNew} tone={c.ticketsNew ? 'warn' : undefined} hint={`${c.ticketsOpen} open in all`} to="/tickets?status=New" />}
        {data.canTickets && <Card label={`Work Orders · ${monthLabel(month)}`} value={c.ticketsInMonth} to="/tickets" />}
        {data.canTickets && <Card label="SLA breached (open)" value={c.slaBreached} tone={c.slaBreached ? 'bad' : 'good'} to="/tickets" />}
      </div>

      {data.canCalls && (
        <div className="dash-row">
          <section className="card dash-trend">
            <h2 className="section-title">Calls by month</h2>
            <Trend data={data.trend} />
          </section>
          <section className="card">
            <h2 className="section-title">
              Calls completed by engineers <span className="muted small">· {monthLabel(month)}</span>
            </h2>
            <div className="table-wrap">
              <table className="compact">
                <thead>
                  <tr>
                    <th>Engineer</th>
                    <th className="num">Completed</th>
                    <th className="num">As lead</th>
                    <th className="num">Open</th>
                    <th className="num">Today</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byEngineer.map((e) => (
                    <tr key={e.id}>
                      <td>
                        {e.name}
                        <div className="muted small">{e.zone}</div>
                      </td>
                      <td className="num">
                        <b>{e.completed}</b>
                      </td>
                      <td className="num">{e.asLead}</td>
                      <td className="num">{e.open}</td>
                      <td className="num">{e.today}</td>
                    </tr>
                  ))}
                  {data.byEngineer.length === 0 && (
                    <tr>
                      <td colSpan={5} className="empty">No engineers.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      <section className="card">
        <div className="section-head">
          <h2 className="section-title">
            Open calls &amp; tickets by status <span className="count">{data.openWork.length}</span>
          </h2>
          <input type="search" placeholder="Customer, site, contact, number…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search open work" />
        </div>
        {!isNow && <p className="hint">This list is always as of now (the month changes only the cards and charts).</p>}
        <div className="chips status-chips">
          <button type="button" className={`chip${filter === 'All' ? ' on' : ''}`} onClick={() => setFilter('All')}>
            All {data.openWork.length}
          </button>
          {statuses.map(([s, n]) => (
            <button type="button" key={s} className={`chip${filter === s ? ' on' : ''}`} onClick={() => setFilter(s)}>
              {s} {n}
            </button>
          ))}
        </div>
        <WorkTable rows={rows} />
      </section>
    </>
  );
}

function WorkTable({ rows, showDate = true }: { rows: Row[]; showDate?: boolean }) {
  return (
    <div className="table-wrap">
      <table className="compact">
        <thead>
          <tr>
            <th>No.</th>
            <th>Status</th>
            <th>Customer</th>
            <th>Site</th>
            <th>Contact</th>
            <th>Subject</th>
            <th>Assigned</th>
            <th>{showDate ? 'Visit / age' : 'Age'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.kind ?? 'Call'}${r.id}`}>
              <td>
                <Link to={linkOf(r)} className="mono">
                  {String(r.no)}
                </Link>
                <div className="muted small">{String(r.kind ?? r.callType ?? 'Call')}{r.priority ? ` · ${r.priority}` : ''}</div>
              </td>
              <td>
                <span className={badge(r.kind, String(r.status))}>{String(r.status)}</span>
              </td>
              <td>{String(r.customerName ?? '')}</td>
              <td>
                {String(r.siteName ?? '')}
                <div className="muted small">{String(r.city ?? '')}</div>
              </td>
              <td>
                {String(r.contactName ?? '—')}
                {r.contactMobile ? (
                  <div className="small">
                    <a href={`tel:${String(r.contactMobile)}`}>{String(r.contactMobile)}</a>
                  </div>
                ) : null}
              </td>
              <td className="small">{String(r.subject ?? '')}</td>
              <td className="small">{String(r.ownerName ?? r.engineers ?? '—')}</td>
              <td className="small">
                {r.scheduledDate ? dayLabel(String(r.scheduledDate).slice(0, 10)) : r.createdAt ? ago(String(r.createdAt)) : '—'}
                {r.slotStart ? <div className="muted">{String(r.slotStart)}–{String(r.slotEnd)}</div> : null}
                {r.onTheWay ? <div className="small tone-warn">On the way</div> : r.reached ? <div className="small tone-good">At site</div> : null}
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={8} className="empty">Nothing here.</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Grouped bars: calls logged vs completed per month (one axis, from zero). */
function Trend({ data }: { data: { month: string; logged: number; completed: number }[] }) {
  const max = Math.max(1, ...data.flatMap((d) => [d.logged, d.completed]));
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div className="trend">
      <div className="legend small">
        <span className="lg-key" style={{ ['--k' as string]: SERIES.logged }}>Logged</span>
        <span className="lg-key" style={{ ['--k' as string]: SERIES.completed }}>Completed</span>
      </div>
      <div className="trend-plot" role="img" aria-label={`Calls by month: ${data.map((d) => `${monthLabel(d.month)} ${d.logged} logged, ${d.completed} completed`).join('; ')}`}>
        {data.map((d, n) => (
          <div key={d.month} className={`trend-col${hover === n ? ' hover' : ''}`} onMouseEnter={() => setHover(n)} onMouseLeave={() => setHover(null)}>
            {hover === n && (
              <div className="trend-tip">
                <b>{monthLabel(d.month)}</b>
                <br />
                Logged {d.logged} · Completed {d.completed}
              </div>
            )}
            <div className="trend-bars">
              <span className="tb" style={{ height: `${(d.logged / max) * 100}%`, background: SERIES.logged }} />
              <span className="tb" style={{ height: `${(d.completed / max) * 100}%`, background: SERIES.completed }} />
            </div>
            <span className="trend-x">{new Date(`${d.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short' })}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- Service Calls --------------------------------------------------------------------

type CallsData = { today: string; byStatus: { status: string; n: number }[]; next7: { day: string; n: number }[]; todayVisits: Row[]; needDate: Row[]; waiting: Row[]; overdue: Row[] };

function CallsView() {
  const { data, error } = useDash<CallsData>('calls');
  if (!data) return <Loading error={error} />;
  const n = (s: string) => data.byStatus.find((x) => x.status === s)?.n ?? 0;
  return (
    <>
      <div className="kpi-grid">
        <Card label="Visits today" value={data.todayVisits.length} to="/planner?view=board" />
        <Card label="Pending assignment" value={n('Pending Assignment')} tone={n('Pending Assignment') ? 'warn' : undefined} to="/planner?view=board" />
        <Card label="Reschedule required" value={n('Reschedule Required')} tone={n('Reschedule Required') ? 'bad' : undefined} to="/planner?view=board" />
        <Card label="Scheduled" value={n('Scheduled')} />
        <Card label="In progress" value={n('In Progress')} />
        <Card label="Awaiting material / approval" value={n('Awaiting Material') + n('Awaiting Approval')} tone={n('Awaiting Material') + n('Awaiting Approval') ? 'warn' : undefined} />
        <Card label="Overdue visits" value={data.overdue.length} tone={data.overdue.length ? 'bad' : 'good'} hint="Date passed, not finished" />
      </div>
      <div className="dash-row">
        <section className="card">
          <h2 className="section-title">Next 7 days</h2>
          <BarList items={data.next7.map((d) => ({ label: dayLabel(d.day), n: d.n }))} empty="No visits planned." />
        </section>
        <section className="card">
          <h2 className="section-title">Open calls by status</h2>
          <BarList items={data.byStatus.map((s) => ({ label: s.status, n: s.n }))} empty="No open calls." />
        </section>
      </div>
      <Section title="Today's visits" rows={data.todayVisits} />
      <Section title="Waiting for a date (pending assignment / reschedule)" rows={data.needDate} />
      <Section title="Overdue (date passed, not finished)" rows={data.overdue} />
      <Section title="Awaiting material / approval" rows={data.waiting} />
    </>
  );
}

function Section({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <section className="card">
      <h2 className="section-title">
        {title} <span className="count">{rows.length}</span>
      </h2>
      {rows.length ? <WorkTable rows={rows} /> : <p className="muted small">Nothing here.</p>}
    </section>
  );
}

// ---- Tickets -------------------------------------------------------------------------

type TicketsData = {
  month: string;
  byStatus: { status: string; n: number }[];
  byPriority: { priority: string; n: number }[];
  byCategory: { category: string; n: number }[];
  bySource: { source: string; n: number }[];
  totals: { logged: number; resolved: number; breached: number; rating: number | null };
  breached: Row[];
};

function TicketsView({ month }: { month: string }) {
  const { data, error } = useDash<TicketsData>('tickets', month);
  if (!data) return <Loading error={error} />;
  const t = data.totals;
  const open = data.byStatus.reduce((s, x) => s + x.n, 0);
  return (
    <>
      <div className="kpi-grid">
        <Card label={`Logged · ${monthLabel(month)}`} value={t.logged} to="/tickets" />
        <Card label={`Resolved / closed · ${monthLabel(month)}`} value={t.resolved} tone="good" hint={t.logged ? `${Math.round((t.resolved / t.logged) * 100)}%` : undefined} />
        <Card label={`SLA breached · ${monthLabel(month)}`} value={t.breached} tone={t.breached ? 'bad' : 'good'} />
        <Card label="Open now" value={open} to="/tickets" />
        <Card label="Customer rating" value={t.rating ? `${t.rating} ★` : '—'} hint="Feedback this month" />
      </div>
      <div className="dash-row three">
        <section className="card">
          <h2 className="section-title">Open by status</h2>
          <BarList items={data.byStatus.map((s) => ({ label: s.status, n: s.n, to: `/tickets?status=${encodeURIComponent(s.status)}` }))} />
        </section>
        <section className="card">
          <h2 className="section-title">Open by priority</h2>
          <BarList items={data.byPriority.map((s) => ({ label: s.priority, n: s.n }))} />
        </section>
        <section className="card">
          <h2 className="section-title">Top categories · {monthLabel(month)}</h2>
          <BarList items={data.byCategory.map((s) => ({ label: s.category, n: s.n }))} />
          <h3 className="small" style={{ marginTop: 14 }}>
            By source
          </h3>
          <BarList items={data.bySource.map((s) => ({ label: s.source, n: s.n }))} />
        </section>
      </div>
      <section className="card">
        <h2 className="section-title">
          SLA at risk or breached (open) <span className="count">{data.breached.length}</span>
        </h2>
        <div className="table-wrap">
          <table className="compact">
            <thead>
              <tr>
                <th>Work Order</th>
                <th>Status</th>
                <th>Customer</th>
                <th>Subject</th>
                <th>Agent</th>
                <th>Resolve by</th>
              </tr>
            </thead>
            <tbody>
              {data.breached.map((r) => (
                <tr key={String(r.id)}>
                  <td>
                    <Link to={`/tickets/${r.id}`} className="mono">
                      {String(r.no)}
                    </Link>
                    <div className="muted small">{String(r.priority)}</div>
                  </td>
                  <td>{String(r.status)}</td>
                  <td>
                    {String(r.customerName)}
                    <div className="muted small">{String(r.city ?? '')}</div>
                  </td>
                  <td className="small">{String(r.subject)}</td>
                  <td className="small">{String(r.agentName ?? '—')}</td>
                  <td className="small">{r.dueAt ? new Date(String(r.dueAt)).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                </tr>
              ))}
              {data.breached.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty">All open work orders are on track.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ---- AMC (customer-wise) -------------------------------------------------------------

type AmcRow = {
  id: number;
  contractNo: string;
  customerId: number;
  customerName: string;
  contractType: string;
  startDate: string;
  endDate: string;
  contractValue: number;
  categories: string[];
  pmPerYear: number;
  partsCovered: boolean;
  daysLeft: number;
  status: string;
  assets: number;
  pmDone: number;
  openTickets: number;
  allTickets: number;
};
type AmcData = { today: string; cards: Record<string, number>; contracts: AmcRow[] };
const AMC_BADGE: Record<string, string> = { Active: 'badge badge-green', Expiring: 'badge badge-amber', Expired: 'badge badge-red', Upcoming: 'badge badge-blue', Draft: 'badge badge-grey', Renewed: 'badge badge-grey' };

function AmcView() {
  const { data, error } = useDash<AmcData>('amc');
  const [filter, setFilter] = useState('Live');
  const [q, setQ] = useState('');
  if (!data) return <Loading error={error} />;
  const c = data.cards;
  const shown = data.contracts.filter(
    (a) => (filter === 'All' || (filter === 'Live' ? ['Active', 'Expiring'].includes(a.status) : a.status === filter)) && (!q || `${a.customerName} ${a.contractNo}`.toLowerCase().includes(q.toLowerCase())),
  );
  const groups = new Map<string, AmcRow[]>();
  for (const a of shown) groups.set(`${a.customerId}|${a.customerName}`, [...(groups.get(`${a.customerId}|${a.customerName}`) ?? []), a]);
  const counts = (s: string) => data.contracts.filter((a) => (s === 'Live' ? ['Active', 'Expiring'].includes(a.status) : s === 'All' || a.status === s)).length;

  return (
    <>
      <div className="kpi-grid">
        <Card label="Active contracts" value={c.active} tone="good" hint={`${c.customers} customers`} />
        <Card label="Expiring soon" value={c.expiring} tone={c.expiring ? 'warn' : undefined} hint="Within each contract's alert days" />
        <Card label="Expired, not renewed" value={c.expired} tone={c.expired ? 'bad' : undefined} />
        <Card label="Starting later" value={c.upcoming} />
        <Card label="Value of live contracts" value={rupees(c.value)} />
      </div>
      <section className="card">
        <div className="section-head">
          <h2 className="section-title">Customer-wise AMC</h2>
          <input type="search" placeholder="Customer or contract no." value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search AMC" />
        </div>
        <div className="chips status-chips">
          {['Live', 'Expiring', 'Expired', 'Upcoming', 'Draft', 'Renewed', 'All'].map((s) => (
            <button type="button" key={s} className={`chip${filter === s ? ' on' : ''}`} onClick={() => setFilter(s)}>
              {s} {counts(s)}
            </button>
          ))}
        </div>
        <div className="table-wrap">
          <table className="compact amc-table">
            <thead>
              <tr>
                <th>Contract</th>
                <th>Type</th>
                <th>Period</th>
                <th className="num">Days left</th>
                <th className="num">Value</th>
                <th>Covers</th>
                <th className="num">Assets</th>
                <th className="num">PM visits</th>
                <th className="num">Work Orders (open)</th>
                <th>Status</th>
              </tr>
            </thead>
            {[...groups.entries()].map(([k, list]) => (
              <tbody key={k}>
                <tr className="group-row">
                  <td colSpan={10}>
                    <Link to={`/customers/${list[0]!.customerId}/amc`}>{list[0]!.customerName}</Link>{' '}
                    <span className="muted small">
                      · {list.length} contract{list.length === 1 ? '' : 's'} · {rupees(list.reduce((s, a) => s + a.contractValue, 0))}
                    </span>
                  </td>
                </tr>
                {list.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link to={`/customers/${a.customerId}/amc/${a.id}`} className="mono">
                        {a.contractNo}
                      </Link>
                    </td>
                    <td className="small">
                      {a.contractType}
                      {a.partsCovered ? <div className="muted">Parts covered</div> : null}
                    </td>
                    <td className="small">
                      {new Date(`${a.startDate}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })} –{' '}
                      {new Date(`${a.endDate}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}
                    </td>
                    <td className={`num ${a.daysLeft < 0 ? 'tone-bad' : a.status === 'Expiring' ? 'tone-warn' : ''}`}>{a.daysLeft < 0 ? `${-a.daysLeft} ago` : a.daysLeft}</td>
                    <td className="num">{rupees(a.contractValue)}</td>
                    <td className="small">{a.categories.join(', ')}</td>
                    <td className="num">{a.assets}</td>
                    <td className="num">
                      {a.pmDone} / {a.pmPerYear}
                    </td>
                    <td className="num">
                      {a.allTickets} {a.openTickets ? <span className="tone-warn">({a.openTickets})</span> : null}
                    </td>
                    <td>
                      <span className={AMC_BADGE[a.status] ?? 'badge'}>{a.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
            {groups.size === 0 && (
              <tbody>
                <tr>
                  <td colSpan={10} className="empty">No contracts here.</td>
                </tr>
              </tbody>
            )}
          </table>
        </div>
      </section>
    </>
  );
}

// ---- Engineers -----------------------------------------------------------------------

type EngRow = { id: number; name: string; designation: string; zone: string; maxJobs: number; lastSeenAt: string | null; lastSource: string | null; today: number; completed: number; open: number; leftPending: number; km: number; allowance: number; rating: number | null };

function EngineersView({ month }: { month: string }) {
  const [params, setParams] = useSearchParams();
  const canPerf = useCan('Engineer Performance', 'read');
  const sub = canPerf && params.get('sub') === 'performance' ? 'performance' : 'month';
  const pick = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === 'performance') next.set('sub', v);
    else next.delete('sub');
    setParams(next, { replace: true });
  };
  return (
    <>
      {canPerf && (
        <div className="tabs perf-tabs" role="tablist" aria-label="Engineers dashboard">
          <button type="button" role="tab" aria-selected={sub === 'month'} className={sub === 'month' ? 'on' : ''} onClick={() => pick('month')}>
            This month
          </button>
          <button type="button" role="tab" aria-selected={sub === 'performance'} className={sub === 'performance' ? 'on' : ''} onClick={() => pick('performance')}>
            Engineer Performance
          </button>
        </div>
      )}
      {sub === 'performance' ? <PerformanceView /> : <EngineersMonth month={month} />}
    </>
  );
}

function EngineersMonth({ month }: { month: string }) {
  const { data, error } = useDash<{ month: string; engineers: EngRow[] }>('engineers', month);
  if (!data) return <Loading error={error} />;
  const list = data.engineers;
  const sum = (k: keyof EngRow) => list.reduce((s, e) => s + Number(e[k] ?? 0), 0);
  return (
    <>
      <div className="kpi-grid">
        <Card label="Engineers" value={list.length} />
        <Card label="Jobs today" value={sum('today')} to="/live" />
        <Card label={`Completed · ${monthLabel(month)}`} value={sum('completed')} tone="good" />
        <Card label={`Left pending · ${monthLabel(month)}`} value={sum('leftPending')} tone={sum('leftPending') ? 'warn' : undefined} hint="Days work ran over" />
        <Card label={`Travel · ${monthLabel(month)}`} value={`${Math.round(sum('km'))} km`} hint={rupees(sum('allowance'))} to="/travel" />
      </div>
      <section className="card">
        <h2 className="section-title">Engineer performance · {monthLabel(month)}</h2>
        <BarList items={list.map((e) => ({ label: e.name, n: e.completed }))} empty="No engineers." />
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table className="compact">
            <thead>
              <tr>
                <th>Engineer</th>
                <th className="num">Today</th>
                <th className="num">Open</th>
                <th className="num">Completed</th>
                <th className="num">Left pending</th>
                <th className="num">Travel km</th>
                <th className="num">Allowance</th>
                <th className="num">Rating</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Link to={`/engineers/${e.id}/edit`}>{e.name}</Link>
                    <div className="muted small">
                      {e.designation ? `${e.designation} · ` : ''}
                      {e.zone}
                    </div>
                  </td>
                  <td className={`num${e.today > e.maxJobs ? ' tone-bad' : ''}`}>
                    {e.today} / {e.maxJobs}
                  </td>
                  <td className="num">{e.open}</td>
                  <td className="num">
                    <b>{e.completed}</b>
                  </td>
                  <td className="num">{e.leftPending}</td>
                  <td className="num">{Math.round(e.km)}</td>
                  <td className="num">{rupees(e.allowance)}</td>
                  <td className="num">{e.rating ? `${e.rating} ★` : '—'}</td>
                  <td className="small">{e.lastSeenAt ? `${ago(e.lastSeenAt)}${e.lastSource ? ` (${e.lastSource})` : ''}` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
