/**
 * Home command centre: welcome + quick actions, clickable metric cards (each opens the list behind it,
 * with the same filters), work order trends, status / priority split, engineers right now,
 * charges, and the day's activity. Real records only.
 */
import { CalendarDays, ClipboardList, Map as MapIcon, Plus, RefreshCw, UserCheck, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, CALL_STATUS_BADGE, formatDateTime, getMeta, todayIST, type Meta } from '../../api';
import { useAuth } from '../../App';
import { BarList, Card } from '../Home';

type Row = Record<string, unknown>;
type Point = { label: string; start: string; logged: number; resolved: number };
type Data = {
  today: string;
  from: string;
  to: string;
  canTickets: boolean;
  canCalls: boolean;
  cards: Record<string, number>;
  trend: { daily: Point[]; weekly: Point[]; monthly: Point[] };
  byStatus: { status: string; n: number }[];
  byPriority: { priority: string; n: number }[];
  engineers: Record<string, number> | null;
  money: Record<string, number> | null;
  recent: Row[];
  upcoming: Row[];
  overdue: Row[];
  approvals: { charges: number; travel: number };
  updated: Row[];
  notices: Row[];
};

// Logged vs resolved: the validated pair used on the other dashboards (CVD ΔE 26.6)
const SERIES = { logged: '#1d5fbf', resolved: '#e8590c' };
const PRIORITY_COLOR = '#1d5fbf';
const inr = (n: number) => n.toLocaleString('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
const shortDay = (d: string) => new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const FILTER_KEYS = ['from', 'to', 'customerId', 'engineerId', 'priority', 'status', 'callType'] as const;

function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function presets(today: string) {
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  return [
    { key: 'today', label: 'Today', from: today, to: today },
    { key: 'week', label: 'This week', from: addDays(today, -dow), to: today },
    { key: 'month', label: 'This month', from: `${today.slice(0, 7)}-01`, to: today },
    { key: '30', label: 'Last 30 days', from: addDays(today, -29), to: today },
    { key: '90', label: 'Last 90 days', from: addDays(today, -89), to: today },
  ];
}

export function CommandCentre() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [engineers, setEngineers] = useState<{ id: number; engineerName: string }[]>([]);
  const [customer, setCustomer] = useState<{ id: number; name: string } | null>(null);
  const f = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])) as Record<(typeof FILTER_KEYS)[number], string>;
  const qs = useMemo(() => FILTER_KEYS.filter((k) => f[k]).map((k) => `${k}=${encodeURIComponent(f[k])}`).join('&'), [params]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    getMeta().then(setMeta).catch(() => undefined);
    if (user?.perms.Engineer?.read) api<{ items: { id: number; engineerName: string }[] }>('GET', '/engineers?page=1').then((r) => setEngineers(r.items)).catch(() => undefined);
  }, [user]);
  useEffect(() => {
    if (f.customerId && customer?.id !== Number(f.customerId))
      api<{ customer: { id: number; customerName: string } }>('GET', `/customers/${f.customerId}`)
        .then((r) => setCustomer({ id: r.customer.id, name: r.customer.customerName }))
        .catch(() => setCustomer(null));
    if (!f.customerId) setCustomer(null);
  }, [f.customerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = (quiet = false) => {
    if (!quiet) setBusy(true);
    return api<Data>('GET', `/dashboard-command?${qs}`)
      .then((d) => (setData(d), setError('')))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the dashboard.'))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(true), 60_000);
    return () => clearInterval(t);
  }, [qs]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };
  const today = data?.today ?? todayIST();
  const pre = presets(today);
  const activePreset = pre.find((p) => p.from === (f.from || `${today.slice(0, 7)}-01`) && p.to === (f.to || today))?.key ?? 'custom';
  const anyFilter = !!(f.customerId || f.engineerId || f.priority || f.status || f.callType);

  // Links carry the filters the lists understand
  const wo = (extra: Record<string, string>) => {
    const q = new URLSearchParams({ ...(f.customerId ? { customerId: f.customerId } : {}), ...(f.priority ? { priority: f.priority } : {}), ...extra });
    return `/tickets?${q}`;
  };
  const visits = (extra: Record<string, string>) => {
    const q = new URLSearchParams({ ...(f.customerId ? { customerId: f.customerId } : {}), ...(f.priority ? { priority: f.priority } : {}), ...(f.engineerId ? { engineerId: f.engineerId } : {}), ...(f.callType ? { callType: f.callType } : {}), ...extra });
    return `/planner?${q}`;
  };

  const hour = Number(new Date().toLocaleString('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }));
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const c = data?.cards;

  return (
    <div className="cc">
      <div className="cc-welcome">
        <div>
          <h1>
            {greet}, {(user?.fullName || user?.username || '').split(' ')[0]}
          </h1>
          <p className="muted">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
        </div>
        <div className="cc-actions">
          {user?.perms.Ticket?.create && (
            <Link to="/tickets/new" className="btn btn-small">
              <Plus size={15} aria-hidden="true" /> Work order
            </Link>
          )}
          {user?.perms['Service Call']?.read && (
            <Link to="/planner?view=dispatch" className="btn btn-secondary btn-small">
              <CalendarDays size={15} aria-hidden="true" /> Dispatch board
            </Link>
          )}
          {user?.perms.Ticket?.read && (
            <Link to="/tickets?status=New" className="btn btn-secondary btn-small">
              <ClipboardList size={15} aria-hidden="true" /> New work orders
            </Link>
          )}
          {user?.perms['Live Location']?.read && (
            <>
              <Link to="/live" className="btn btn-secondary btn-small">
                <MapIcon size={15} aria-hidden="true" /> Live map
              </Link>
              <Link to="/lystloc" className="btn btn-secondary btn-small">
                <UserCheck size={15} aria-hidden="true" /> Attendance
              </Link>
            </>
          )}
        </div>
      </div>

      <div className="cc-filters card">
        <div className="seg" role="group" aria-label="Date range">
          {pre.map((p) => (
            <button key={p.key} type="button" className={activePreset === p.key ? 'on' : ''} onClick={() => set({ from: p.key === 'month' ? '' : p.from, to: p.key === 'month' ? '' : p.to })}>
              {p.label}
            </button>
          ))}
        </div>
        <label className="inline small">
          From <input type="date" value={f.from || `${today.slice(0, 7)}-01`} max={today} onChange={(e) => set({ from: e.target.value })} />
        </label>
        <label className="inline small">
          To <input type="date" value={f.to || today} max={today} onChange={(e) => set({ to: e.target.value })} />
        </label>
        <CustomerPick value={customer} onChange={(cu) => (setCustomer(cu), set({ customerId: cu ? String(cu.id) : '' }))} />
        {engineers.length > 0 && (
          <select value={f.engineerId} onChange={(e) => set({ engineerId: e.target.value })} aria-label="Engineer">
            <option value="">All engineers</option>
            {engineers.map((e) => (
              <option key={e.id} value={e.id}>
                {e.engineerName}
              </option>
            ))}
          </select>
        )}
        <select value={f.priority} onChange={(e) => set({ priority: e.target.value })} aria-label="Priority">
          <option value="">All priorities</option>
          {(meta?.priorities ?? ['P1', 'P2', 'P3', 'P4']).map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <select value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Work order status">
          <option value="">All statuses</option>
          {(meta?.ticketStatuses ?? []).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={f.callType} onChange={(e) => set({ callType: e.target.value })} aria-label="Service type">
          <option value="">All service types</option>
          {(meta?.callTypes ?? []).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        {(anyFilter || f.from || f.to) && (
          <button type="button" className="link-btn small" onClick={() => setParams(new URLSearchParams(params.get('view') ? { view: params.get('view')! } : {}), { replace: true })}>
            <X size={13} aria-hidden="true" /> Clear
          </button>
        )}
        <button type="button" className="appbar-icon cc-refresh" onClick={() => void load()} title="Refresh" aria-label="Refresh" disabled={busy}>
          <RefreshCw size={16} className={busy ? 'spin' : ''} />
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {!data && !error && <div className="skeleton"><div className="sk sk-block" /></div>}
      {data && c && (
        <>
          {data.canTickets && (
            <div className="kpi-grid cc-kpis">
              <Card label="Total work orders" value={c.total} hint={`Logged ${shortDay(data.from)} – ${shortDay(data.to)}`} to={wo({ status: 'all', from: data.from, to: data.to })} />
              <Card label="New" value={c.new} tone={c.new ? 'warn' : undefined} hint="Not yet picked up" to={wo({ status: 'New' })} />
              <Card label="Open" value={c.open} hint="All not resolved" to={wo({ status: 'open' })} />
              <Card label="Overdue" value={c.overdue} tone={c.overdue ? 'bad' : 'good'} hint="Past the resolution time" to={wo({ overdue: '1' })} />
              <Card label="SLA breached" value={c.slaBreached} tone={c.slaBreached ? 'bad' : 'good'} hint="Response or resolution missed" to={wo({ status: 'open', sla: 'Breached' })} />
              <Card label="Chargeable" value={c.chargeable} hint="Open, customer pays" to={wo({ status: 'open', coverage: 'Chargeable' })} />
            </div>
          )}
          {data.canCalls && (
            <div className="kpi-grid cc-kpis">
              <Card label="Scheduled visits" value={c.scheduled} hint="Today and later" to={visits({ status: 'Scheduled', from: today })} />
              <Card label="In progress" value={c.inProgress} hint="Engineer working" to={visits({ status: 'In Progress' })} />
              <Card label="Completed today" value={c.completedToday} tone={c.completedToday ? 'good' : undefined} to={visits({ status: 'Completed', completedOn: today })} />
              <Card label="Overdue visits" value={c.overdueVisits} tone={c.overdueVisits ? 'bad' : 'good'} hint="Visit date passed, not done" to={visits({ overdue: '1', status: 'all' })} />
              <Card label="Awaiting approval" value={c.pendingApproval} tone={c.pendingApproval ? 'warn' : undefined} hint="Customer to approve charges" to={visits({ approval: 'Pending', status: 'all' })} />
              <Card label="Pending service charges" value={c.pendingCharges} tone={c.pendingCharges ? 'warn' : undefined} hint="Completed, not invoiced" to={visits({ status: 'Completed', invoice: 'Not invoiced' })} />
            </div>
          )}

          {data.canTickets && (
            <div className="dash-row cc-row">
              <section className="card">
                <TrendCard trend={data.trend} />
              </section>
              <section className="card">
                <h2 className="section-title">Open work orders by status</h2>
                <BarList items={data.byStatus.map((s) => ({ label: s.status, n: s.n, to: wo({ status: s.status }) }))} empty="No open work orders." />
                <h2 className="section-title cc-sub">By priority</h2>
                <BarList color={PRIORITY_COLOR} items={data.byPriority.map((s) => ({ label: s.priority, n: s.n, to: wo({ status: 'open', priority: s.priority }) }))} empty="No open work orders." />
              </section>
            </div>
          )}

          <div className="dash-row cc-row">
            {data.engineers && (
              <section className="card">
                <div className="card-head">
                  <h2>Engineers right now</h2>
                  {user?.perms['Live Location']?.read && (
                    <Link to="/live" className="small">
                      Live map →
                    </Link>
                  )}
                </div>
                <div className="mini-stats">
                  <Mini label="Available" n={data.engineers.available} hint="Active, room for jobs today" to="/engineers" />
                  <Mini label="On site" n={data.engineers.onSite} to="/live" />
                  <Mini label="Travelling" n={data.engineers.travelling} to="/live" />
                  <Mini label="On leave" n={data.engineers.onLeave} to="/engineers" />
                  <Mini label="Jobs assigned today" n={data.engineers.assignedToday} to={visits({ from: today, to: today, status: 'all' })} />
                  <Mini label="Finished a job today" n={data.engineers.completedToday} to={visits({ status: 'Completed', completedOn: today })} />
                </div>
              </section>
            )}
            {data.money && (
              <section className="card">
                <h2 className="section-title">Service charges · {shortDay(data.from)} – {shortDay(data.to)}</h2>
                <table className="money-table">
                  <tbody>
                    <MoneyRow label="Estimated" v={data.money.estimated} hint="Sum of visit estimates" />
                    <MoneyRow label="Approved by customers" v={data.money.approved} />
                    <MoneyRow label="Invoiced" v={data.money.invoiced} />
                    <MoneyRow label="Collected" v={data.money.collected} hint="Visits marked Paid only" />
                    <MoneyRow label="Completed, not invoiced" v={data.money.pendingInvoice} to={visits({ status: 'Completed', invoice: 'Not invoiced' })} warn />
                  </tbody>
                </table>
                {data.money.partPaid > 0 && <p className="hint small">{data.money.partPaid} part-paid visit{data.money.partPaid === 1 ? '' : 's'} not counted in Collected (amount received isn&apos;t recorded).</p>}
              </section>
            )}
          </div>

          <div className="cc-activity">
            {data.canCalls && (
              <ActivityList
                title="Upcoming visits (7 days)"
                more={visits({ from: today, to: addDays(today, 7) })}
                rows={data.upcoming}
                empty="No visits in the next 7 days."
                render={(r) => (
                  <>
                    <Link to={`/calls/${r.id}`}>{String(r.no)}</Link> <span className={CALL_STATUS_BADGE[String(r.status)] ?? 'badge'}>{String(r.status)}</span>
                    <div className="small">
                      {shortDay(String(r.date))}
                      {r.start ? ` ${String(r.start)}` : ''} · {String(r.customer)} – {String(r.site)}
                    </div>
                    <div className="small muted">{r.engineers ? String(r.engineers) : 'No engineer yet'}</div>
                  </>
                )}
              />
            )}
            {data.canCalls && (
              <ActivityList
                title="Overdue visits"
                more={visits({ overdue: '1', status: 'all' })}
                rows={data.overdue}
                empty="No overdue visits."
                tone="bad"
                render={(r) => (
                  <>
                    <Link to={`/calls/${r.id}`}>{String(r.no)}</Link> <span className="small tone-bad">due {shortDay(String(r.date))}</span>
                    <div className="small">
                      {String(r.subject)} · {String(r.customer)}
                    </div>
                  </>
                )}
              />
            )}
            {data.canTickets && (
              <ActivityList
                title="Recent work orders"
                more={wo({ status: 'all' })}
                rows={data.recent}
                empty="No work orders yet."
                render={(r) => (
                  <>
                    <Link to={`/tickets/${r.id}`}>{String(r.no)}</Link> <span className="badge">{String(r.status)}</span> <span className="small muted">{String(r.priority)}</span>
                    <div className="small">{String(r.subject)}</div>
                    <div className="small muted">
                      {String(r.customer)} · {formatDateTime(String(r.createdAt))}
                    </div>
                  </>
                )}
              />
            )}
            <section className="card cc-list">
              <h2 className="section-title">Pending approvals</h2>
              <ul>
                {data.canCalls && (
                  <li>
                    <Link to={visits({ approval: 'Pending', status: 'all' })}>Service charges waiting for the customer</Link> <b className={data.approvals.charges ? 'tone-warn' : ''}>{data.approvals.charges}</b>
                  </li>
                )}
                {user?.perms['Travel Allowance']?.approve && (
                  <li>
                    <Link to="/travel">Travel claims to approve</Link> <b className={data.approvals.travel ? 'tone-warn' : ''}>{data.approvals.travel}</b>
                  </li>
                )}
              </ul>
            </section>
            <ActivityList
              title="Recently updated"
              rows={data.updated}
              empty="No changes yet."
              render={(r) => (
                <>
                  <Link to={recordLink(String(r.key), Number(r.id))}>{String(r.title ?? `${String(r.key)} #${String(r.id)}`)}</Link>
                  <div className="small muted">
                    {String(r.action)}
                    {r.by ? ` by ${String(r.by)}` : ''} · {formatDateTime(String(r.at))}
                  </div>
                </>
              )}
            />
            <ActivityList
              title="My notifications"
              more="/notifications"
              rows={data.notices}
              empty="No notifications."
              render={(r) => (
                <>
                  {r.link ? <Link to={String(r.link)}>{String(r.title)}</Link> : <b>{String(r.title)}</b>}
                  {!r.readAt && <span className="badge badge-blue"> new</span>}
                  <div className="small muted">{formatDateTime(String(r.at))}</div>
                </>
              )}
            />
          </div>
        </>
      )}
    </div>
  );
}

const recordLink = (key: string, id: number) => ({ ticket: `/tickets/${id}`, call: `/calls/${id}`, customer: `/customers/${id}`, engineer: `/engineers/${id}/edit` } as Record<string, string>)[key] ?? '#';

function Mini({ label, n, hint, to }: { label: string; n: number; hint?: string; to?: string }) {
  const body = (
    <>
      <b>{n}</b>
      <span>{label}</span>
      {hint && <small>{hint}</small>}
    </>
  );
  return to ? (
    <Link to={to} className="mini">
      {body}
    </Link>
  ) : (
    <div className="mini">{body}</div>
  );
}

function MoneyRow({ label, v, hint, to, warn }: { label: string; v: number; hint?: string; to?: string; warn?: boolean }) {
  return (
    <tr>
      <td>
        {to ? <Link to={to}>{label}</Link> : label}
        {hint && <div className="small muted">{hint}</div>}
      </td>
      <td className={`num${warn && v > 0 ? ' tone-warn' : ''}`}>{inr(v)}</td>
    </tr>
  );
}

function ActivityList({ title, rows, render, empty, more, tone }: { title: string; rows: Row[]; render: (r: Row) => React.ReactNode; empty: string; more?: string; tone?: 'bad' }) {
  return (
    <section className={`card cc-list${tone ? ` cc-${tone}` : ''}`}>
      <div className="card-head">
        <h2>{title}</h2>
        {more && rows.length > 0 && (
          <Link to={more} className="small">
            All →
          </Link>
        )}
      </div>
      {rows.length ? (
        <ul>
          {rows.map((r, i) => (
            <li key={`${String(r.id)}-${i}`}>{render(r)}</li>
          ))}
        </ul>
      ) : (
        <p className="muted small">{empty}</p>
      )}
    </section>
  );
}

/** Customer filter: type to search, pick one. */
function CustomerPick({ value, onChange }: { value: { id: number; name: string } | null; onChange: (c: { id: number; name: string } | null) => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ id: number; customerName: string }[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) return setHits([]);
    const t = setTimeout(() => {
      api<{ items: { id: number; customerName: string }[] }>('GET', `/customers?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(r.items.slice(0, 8)))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  if (value)
    return (
      <span className="chip">
        {value.name}
        <button type="button" onClick={() => onChange(null)} aria-label="Remove customer filter">
          <X size={12} />
        </button>
      </span>
    );
  return (
    <span className="cpick">
      <input type="search" placeholder="Customer…" value={q} onChange={(e) => (setQ(e.target.value), setOpen(true))} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} aria-label="Customer" />
      {open && hits.length > 0 && (
        <span className="cpick-list">
          {hits.map((h) => (
            <button key={h.id} type="button" onMouseDown={() => (onChange({ id: h.id, name: h.customerName }), setQ(''))}>
              {h.customerName}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** Work orders logged vs resolved, daily / weekly / monthly. Two series: legend + hover tooltip. */
function TrendCard({ trend }: { trend: Data['trend'] }) {
  const [unit, setUnit] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [hover, setHover] = useState<number | null>(null);
  const pts = trend[unit];
  const max = Math.max(1, ...pts.flatMap((p) => [p.logged, p.resolved]));
  const total = pts.reduce((a, p) => ({ l: a.l + p.logged, r: a.r + p.resolved }), { l: 0, r: 0 });
  return (
    <div className="trend">
      <div className="card-head">
        <h2>Work orders: logged vs resolved</h2>
        <div className="seg seg-sm" role="group" aria-label="Period">
          {(['daily', 'weekly', 'monthly'] as const).map((u) => (
            <button key={u} type="button" className={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>
              {u[0]!.toUpperCase() + u.slice(1)}
            </button>
          ))}
        </div>
      </div>
      <div className="legend small">
        <span className="lg-key" style={{ ['--k' as string]: SERIES.logged }}>
          Logged ({total.l})
        </span>
        <span className="lg-key" style={{ ['--k' as string]: SERIES.resolved }}>
          Resolved ({total.r})
        </span>
      </div>
      <div className="trend-plot" role="img" aria-label={`Work orders ${unit}: ${pts.map((p) => `${p.label} ${p.logged} logged, ${p.resolved} resolved`).join('; ')}`}>
        {pts.map((p, n) => (
          <div key={p.start} className={`trend-col${hover === n ? ' hover' : ''}`} onMouseEnter={() => setHover(n)} onMouseLeave={() => setHover(null)}>
            {hover === n && (
              <div className="trend-tip">
                <b>{unit === 'weekly' ? `Week of ${p.label}` : p.label}</b>
                <br />
                Logged {p.logged} · Resolved {p.resolved}
              </div>
            )}
            <div className="trend-bars">
              <span className="tb" style={{ height: `${(p.logged / max) * 100}%`, background: SERIES.logged }} />
              <span className="tb" style={{ height: `${(p.resolved / max) * 100}%`, background: SERIES.resolved }} />
            </div>
            <span className="trend-x">{unit === 'daily' && pts.length > 10 && n % 2 ? '' : p.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
