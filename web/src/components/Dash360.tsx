/**
 * 360° dashboard view, shared by the Customer, Engineer and User dashboards.
 * The server sends one shape (header, KPI cards, connections, charts, metrics); this draws it.
 * The date range and filters live in the address (?range=…), so links back keep them.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  AlertTriangle, Box, Check, ClipboardList, ExternalLink, FileCheck, FileText, Inbox, MessageSquare, Pause, Plus, Printer, Repeat, Shield, Truck, X,
  type LucideIcon,
} from 'lucide-react';
import { api, ApiError, formatDateTime } from '../api';

// ---- Types (mirror server/src/dashboards/common.ts) ----
type Unit = '' | '%' | 'h' | 'min' | '★' | 'd';
type Kpi = { key: string; label: string; value: number | null; prev?: number | null; period: boolean; unit?: Unit; upIsGood?: boolean; tone?: 'good' | 'warn' | 'bad' | 'info'; icon: string; hint: string; href?: string };
type Connection = { key: string; label: string; count: number | null; href?: string; addHref?: string; external?: boolean; hint?: string };
type Group = { key: string; label: string; items: Connection[] };
type Series = { key: string; label: string; values: number[] };
type Chart =
  | { key: string; kind: 'bars'; title: string; months: string[]; series: Series[] }
  | { key: string; kind: 'ranking'; title: string; rows: { label: string; value: number; href?: string }[] }
  | { key: string; kind: 'donut'; title: string; rows: { label: string; value: number; href?: string }[] };
type Metric = { key: string; label: string; value: number | null; prev?: number | null; unit: Unit; upIsGood?: boolean; hint: string; n?: number };
type Range = { preset: string; from: string | null; to: string; prevFrom: string | null; prevTo: string | null; label: string };
export type Dash = {
  kind: 'customer' | 'engineer' | 'user' | 'project';
  header: { title: string; code: string; typeLabel: string; status: string; statusTone: 'good' | 'warn' | 'bad' | 'muted'; subtitle: string; lastActivityAt: string | null };
  range: Range;
  filters: Record<string, { value: string; label: string }[]>;
  kpis: Kpi[];
  connections: Group[];
  charts: Chart[];
  metrics: Metric[];
  timelineTypes: { value: string; label: string }[];
  actions: { label: string; href: string; primary?: boolean }[];
  project?: Record<string, unknown>;
};
type Event = { at: string; type: string; title: string; ref: string | null; href: string | null; who: string | null; status: string | null; text: string; site?: string | null; customer?: string | null };

const ICONS: Record<string, LucideIcon> = {
  clipboard: ClipboardList, check: Check, inbox: Inbox, pause: Pause, alert: AlertTriangle, x: X, truck: Truck, file: FileText,
  box: Box, shield: Shield, 'file-check': FileCheck, message: MessageSquare, repeat: Repeat,
};
const PRESETS: [string, string][] = [
  ['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['prev_month', 'Previous month'],
  ['3m', 'Last 3 months'], ['6m', 'Last 6 months'], ['year', 'This year'], ['all', 'All time'], ['custom', 'Custom…'],
];
const ALL_LABELS: Record<string, string> = { customerId: 'All customers', siteId: 'All sites', categoryId: 'All categories', status: 'All statuses', engineerId: 'All engineers', module: 'All modules', role: 'Any involvement' };
const FILTER_LABELS: Record<string, string> = { customerId: 'Customer', siteId: 'Site', categoryId: 'Category', status: 'Work Order status', engineerId: 'Engineer', module: 'Module', role: 'Involvement' };
/** Categorical series colours, fixed order (validated palette, slots 1–8). */
const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const FILTER_KEYS = ['range', 'from', 'to', 'customerId', 'siteId', 'categoryId', 'status', 'engineerId', 'module', 'role'];

const fmtNum = (v: number) => (Number.isInteger(v) ? v.toLocaleString('en-IN') : v.toLocaleString('en-IN', { maximumFractionDigits: 1 }));
function fmtValue(v: number | null, unit: Unit = '') {
  if (v === null || v === undefined) return 'N/A';
  if (unit === 'min' && v >= 120) return `${fmtNum(Math.round((v / 60) * 10) / 10)} h`;
  if (unit === 'h' && v >= 72) return `${fmtNum(Math.round((v / 24) * 10) / 10)} d`;
  return `${fmtNum(v)}${unit === '%' ? '%' : unit === '★' ? ' ★' : unit ? ` ${unit}` : ''}`;
}
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });

/** Change against the previous period: arrow, amount; green/red only when a direction is good or bad. */
function Delta({ cur, prev, upIsGood, unit = '' }: { cur: number | null; prev?: number | null; upIsGood?: boolean; unit?: Unit }) {
  if (prev === undefined || prev === null || cur === null) return null;
  const d = Math.round((cur - prev) * 10) / 10;
  if (d === 0) return <span className="d360-delta">same as before</span>;
  const good = upIsGood === undefined ? null : d > 0 === upIsGood;
  return (
    <span className={`d360-delta ${good === null ? '' : good ? 'up-good' : 'up-bad'}`} title={`Previous period: ${fmtValue(prev, unit)}`}>
      {d > 0 ? '▲' : '▼'} {fmtValue(Math.abs(d), unit === '★' ? '' : unit)}
    </span>
  );
}

// ---- Header with filters ----
function FilterBar({ dash, params, setParams }: { dash: Dash; params: URLSearchParams; setParams: (p: URLSearchParams) => void }) {
  const preset = params.get('range') ?? dash.range.preset;
  const [from, setFrom] = useState(params.get('from') ?? dash.range.from ?? '');
  const [to, setTo] = useState(params.get('to') ?? dash.range.to);
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k === 'range' && v !== 'custom') {
      p.delete('from');
      p.delete('to');
    }
    setParams(p);
  };
  const active = Object.keys(dash.filters).filter((k) => params.get(k));
  return (
    <div className="d360-filters no-print">
      <label className="d360-select">
        <span className="sr-only">Date range</span>
        <select value={preset} onChange={(e) => set('range', e.target.value)} aria-label="Date range">
          {PRESETS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      {preset === 'custom' && (
        <form
          className="d360-custom"
          onSubmit={(e) => {
            e.preventDefault();
            const p = new URLSearchParams(params);
            p.set('range', 'custom');
            p.set('from', from);
            p.set('to', to);
            setParams(p);
          }}
        >
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From date" required />
          <span>–</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" required />
          <button type="submit" className="btn btn-small">
            Apply
          </button>
        </form>
      )}
      {Object.entries(dash.filters).map(([k, opts]) =>
        opts.length ? (
          <label key={k} className="d360-select">
            <span className="sr-only">{FILTER_LABELS[k] ?? k}</span>
            <select value={params.get(k) ?? ''} onChange={(e) => set(k, e.target.value)} aria-label={FILTER_LABELS[k] ?? k}>
              <option value="">{ALL_LABELS[k] ?? 'All'}</option>
              {opts.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        ) : null,
      )}
      {active.length > 0 && (
        <button
          type="button"
          className="link-btn small"
          onClick={() => {
            const p = new URLSearchParams(params);
            active.forEach((k) => p.delete(k));
            setParams(p);
          }}
        >
          Clear filters
        </button>
      )}
    </div>
  );
}

/** "#section" links: scroll to that part of the page (no address change). */
function jump(e: React.MouseEvent, hash: string) {
  e.preventDefault();
  document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---- KPI cards ----
function KpiCard({ k }: { k: Kpi }) {
  const Icon = ICONS[k.icon] ?? ClipboardList;
  const body = (
    <>
      <div className="d360-kpi-top">
        <span className={`d360-ico tone-${k.tone ?? 'plain'}`} aria-hidden>
          <Icon size={16} strokeWidth={2} />
        </span>
        <span className="d360-kpi-label">{k.label}</span>
      </div>
      <div className="d360-kpi-value">{fmtValue(k.value, k.unit)}</div>
      <div className="d360-kpi-foot">
        {k.period ? <Delta cur={k.value} prev={k.prev} upIsGood={k.upIsGood} unit={k.unit} /> : <span className="d360-life">current</span>}
      </div>
    </>
  );
  return k.href ? (
    k.href.startsWith('#') ? (
      <a href={k.href} className="d360-kpi" title={k.hint} onClick={(e) => jump(e, k.href!)}>
        {body}
      </a>
    ) : (
      <Link to={k.href} className="d360-kpi" title={k.hint}>
        {body}
      </Link>
    )
  ) : (
    <div className="d360-kpi" title={k.hint}>
      {body}
    </div>
  );
}

// ---- Connections ----
function Connections({ groups }: { groups: Group[] }) {
  if (!groups.length) return null;
  return (
    <section className="d360-section">
      <h2 className="d360-h">Connections</h2>
      <div className="d360-conn-grid">
        {groups.map((g) => (
          <div key={g.key} className="d360-conn-group">
            <h3>{g.label}</h3>
            <ul>
              {g.items.map((i) => (
                <li key={i.key} title={i.hint}>
                  {i.href ? (
                    i.external ? (
                      <a href={i.href} target="_blank" rel="noreferrer" className="d360-conn">
                        <span>{i.label}</span>
                        <ExternalLink size={12} aria-label="opens ERPNext" />
                        <b className="d360-count">{i.count ?? '–'}</b>
                      </a>
                    ) : i.href.startsWith('#') ? (
                      <a href={i.href} className="d360-conn" onClick={(e) => jump(e, i.href!)}>
                        <span>{i.label}</span>
                        <b className="d360-count">{i.count ?? '–'}</b>
                      </a>
                    ) : (
                      <Link to={i.href} className="d360-conn">
                        <span>{i.label}</span>
                        <b className="d360-count">{i.count ?? '–'}</b>
                      </Link>
                    )
                  ) : (
                    <span className="d360-conn">
                      <span>{i.label}</span>
                      <b className="d360-count">{i.count ?? '–'}</b>
                    </span>
                  )}
                  {i.addHref && (
                    <Link to={i.addHref} className="d360-add" aria-label={`New ${i.label}`} title={`New ${i.label}`}>
                      <Plus size={14} />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

// ---- Charts ----
function BarsChart({ c }: { c: Extract<Chart, { kind: 'bars' }> }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...c.series.flatMap((s) => s.values));
  const nice = max <= 5 ? max : Math.ceil(max / 5) * 5;
  const total = c.series.map((s) => s.values.reduce((a, b) => a + b, 0));
  if (total.every((t) => t === 0)) return <ChartShell title={c.title} empty />;
  const W = 560;
  const H = 180;
  const pad = { l: 28, r: 6, t: 8, b: 24 };
  const n = c.months.length;
  const slot = (W - pad.l - pad.r) / n;
  const gap = 2;
  const bw = Math.max(3, Math.min(22, (slot * 0.7 - gap * (c.series.length - 1)) / c.series.length));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / nice);
  const step = Math.max(1, Math.ceil(n / 8));
  return (
    <ChartShell
      title={c.title}
      legend={c.series.length > 1 ? c.series.map((s, i) => ({ label: `${s.label} (${total[i]})`, color: SERIES[i] })) : undefined}
      note={c.series.length === 1 ? `${total[0]} in total` : undefined}
    >
      <div className="d360-chart-wrap" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="d360-svg" role="img" aria-label={c.title}>
          {[0, nice / 2, nice].map((g) => (
            <g key={g}>
              <line x1={pad.l} x2={W - pad.r} y1={y(g)} y2={y(g)} className="d360-grid" />
              <text x={pad.l - 6} y={y(g) + 3} className="d360-axis" textAnchor="end">
                {Number.isInteger(g) ? g : ''}
              </text>
            </g>
          ))}
          {c.months.map((m, i) => {
            const x0 = pad.l + i * slot + (slot - (bw * c.series.length + gap * (c.series.length - 1))) / 2;
            return (
              <g key={m} onMouseEnter={() => setHover(i)}>
                <rect x={pad.l + i * slot} y={pad.t} width={slot} height={H - pad.t - pad.b} className={hover === i ? 'd360-hit on' : 'd360-hit'} />
                {c.series.map((s, j) => {
                  const v = s.values[i] ?? 0;
                  const top = y(v);
                  const h = Math.max(0, H - pad.b - top);
                  const x = x0 + j * (bw + gap);
                  const r = Math.min(4, bw / 2, h);
                  return v > 0 ? (
                    <path key={s.key} d={`M${x},${H - pad.b} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${H - pad.b} Z`} fill={SERIES[j]} />
                  ) : null;
                })}
                {(i % step === 0 || i === n - 1) && (
                  <text x={pad.l + i * slot + slot / 2} y={H - 6} className="d360-axis" textAnchor="middle">
                    {monthLabel(m)}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="d360-base" />
        </svg>
        {hover !== null && (
          <div className="d360-tip" style={{ left: `${((pad.l + hover * slot + slot / 2) / W) * 100}%` }}>
            <b>{monthLabel(c.months[hover])}</b>
            {c.series.map((s, j) => (
              <div key={s.key}>
                <i style={{ background: SERIES[j] }} /> {s.label}: <b>{s.values[hover]}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </ChartShell>
  );
}

function Ranking({ c }: { c: Extract<Chart, { kind: 'ranking' }> }) {
  if (!c.rows.length) return <ChartShell title={c.title} empty />;
  const max = Math.max(...c.rows.map((r) => r.value));
  return (
    <ChartShell title={c.title}>
      <ul className="d360-rank">
        {c.rows.map((r) => {
          const inner = (
            <>
              <span className="d360-rank-label">{r.label}</span>
              <span className="d360-rank-bar">
                <i style={{ width: `${(r.value / max) * 100}%` }} />
              </span>
              <b>{r.value}</b>
            </>
          );
          return <li key={r.label}>{r.href ? <Link to={r.href}>{inner}</Link> : <span>{inner}</span>}</li>;
        })}
      </ul>
    </ChartShell>
  );
}

function Donut({ c }: { c: Extract<Chart, { kind: 'donut' }> }) {
  const total = c.rows.reduce((a, r) => a + r.value, 0);
  if (!total) return <ChartShell title={c.title} empty />;
  // Fold past 6 slices into "Other" so colours stay distinct
  const rows = c.rows.length > 7 ? [...c.rows.slice(0, 6), { label: 'Other', value: c.rows.slice(6).reduce((a, r) => a + r.value, 0) }] : c.rows;
  const R = 46;
  const C = 2 * Math.PI * R;
  let acc = 0;
  return (
    <ChartShell title={c.title}>
      <div className="d360-donut">
        <svg viewBox="0 0 120 120" role="img" aria-label={c.title}>
          {rows.map((r, i) => {
            const len = (r.value / total) * C;
            const el = (
              <circle key={r.label} cx="60" cy="60" r={R} fill="none" stroke={SERIES[i]} strokeWidth="16" strokeDasharray={`${Math.max(0, len - 2)} ${C}`} strokeDashoffset={-acc} transform="rotate(-90 60 60)">
                <title>{`${r.label}: ${r.value}`}</title>
              </circle>
            );
            acc += len;
            return el;
          })}
          <text x="60" y="58" textAnchor="middle" className="d360-donut-n">
            {total}
          </text>
          <text x="60" y="73" textAnchor="middle" className="d360-axis">
            total
          </text>
        </svg>
        <ul>
          {rows.map((r, i) => {
            const inner = (
              <>
                <i style={{ background: SERIES[i] }} /> {r.label} <b>{r.value}</b>
              </>
            );
            const href = 'href' in r ? (r as { href?: string }).href : undefined;
            return <li key={r.label}>{href ? <Link to={href}>{inner}</Link> : inner}</li>;
          })}
        </ul>
      </div>
    </ChartShell>
  );
}

function ChartShell({ title, legend, note, empty, children }: { title: string; legend?: { label: string; color: string }[]; note?: string; empty?: boolean; children?: React.ReactNode }) {
  return (
    <div className="d360-chart">
      <div className="d360-chart-head">
        <h3>{title}</h3>
        {legend && (
          <ul className="d360-legend">
            {legend.map((l) => (
              <li key={l.label}>
                <i style={{ background: l.color }} /> {l.label}
              </li>
            ))}
          </ul>
        )}
        {note && <span className="muted small">{note}</span>}
      </div>
      {empty ? <p className="d360-empty">No records in this period.</p> : children}
    </div>
  );
}

function Metrics({ metrics }: { metrics: Metric[] }) {
  if (!metrics.length) return null;
  return (
    <div className="d360-metrics">
      {metrics.map((m) => (
        <div key={m.key} className="d360-metric" title={m.hint}>
          <span className="d360-kpi-label">{m.label}</span>
          <b>{fmtValue(m.value, m.unit)}</b>
          <span className="d360-metric-foot">
            <Delta cur={m.value} prev={m.prev} upIsGood={m.upIsGood} unit={m.unit} />
            {m.n !== undefined && m.value !== null && <span className="muted"> · {m.n} record{m.n === 1 ? '' : 's'}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

// ---- Timeline ----
const DOT: Record<string, string> = { wo: 'var(--teal)', visit: '#00b894', report: '#6a4ce2', feedback: '#f2a600', comm: '#f47230' };

function Timeline({ endpoint, filterQuery, types }: { endpoint: string; filterQuery: string; types: { value: string; label: string }[] }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const q = `${filterQuery}${chosen.length ? `&types=${chosen.join(',')}` : ''}`;
  const load = async (offset: number) => {
    setBusy(true);
    try {
      const r = await api<{ events: Event[]; more: boolean }>('GET', `${endpoint}/timeline?${q}&offset=${offset}`);
      setEvents((e) => (offset ? [...e, ...r.events] : r.events));
      setMore(r.more);
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the activity.');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load(0);
  }, [endpoint, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (v: string) => setChosen((c) => (c.includes(v) ? c.filter((x) => x !== v) : [...c, v]));
  // Group by day
  const days = useMemo(() => {
    const out: { day: string; items: Event[] }[] = [];
    for (const e of events) {
      const d = new Date(e.at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
      const last = out[out.length - 1];
      if (last && last.day === d) last.items.push(e);
      else out.push({ day: d, items: [e] });
    }
    return out;
  }, [events]);
  return (
    <section className="d360-section">
      <div className="d360-section-head">
        <h2 className="d360-h">Activity timeline</h2>
        <div className="d360-chips no-print" role="group" aria-label="Activity types">
          {types.map((t) => (
            <button key={t.value} type="button" className={chosen.includes(t.value) ? 'on' : ''} aria-pressed={chosen.includes(t.value)} onClick={() => toggle(t.value)}>
              <i style={{ background: DOT[t.value] ?? 'var(--muted)' }} /> {t.label}
            </button>
          ))}
        </div>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {!busy && !events.length && !error && <p className="d360-empty">No activity in this period.</p>}
      <ol className="d360-tl">
        {days.map((d) => (
          <li key={d.day}>
            <div className="d360-tl-day">{d.day}</div>
            <ol>
              {d.items.map((e, i) => (
                <li key={`${e.at}-${i}`} className="d360-tl-item">
                  <span className="d360-tl-dot" style={{ background: DOT[e.type] ?? 'var(--muted)' }} aria-hidden />
                  <div className="d360-tl-body">
                    <div className="d360-tl-title">
                      <b>{e.title}</b>
                      {e.ref && (e.href ? <Link to={e.href} className="mono">{e.ref}</Link> : <span className="mono">{e.ref}</span>)}
                      {!e.ref && e.href && <Link to={e.href}>open</Link>}
                      {e.status && <span className="badge">{e.status}</span>}
                    </div>
                    {e.text && <div className="d360-tl-text">{e.text}</div>}
                    <div className="d360-tl-meta">
                      {new Date(e.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                      {e.who && ` · ${e.who}`}
                      {e.customer && ` · ${e.customer}`}
                      {e.site && ` · ${e.site}`}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
      {more && (
        <button type="button" className="btn btn-secondary no-print" disabled={busy} onClick={() => void load(events.length)}>
          {busy ? 'Loading…' : 'Load more'}
        </button>
      )}
      {busy && !events.length && <p className="loading">Loading…</p>}
    </section>
  );
}

// ---- Page ----
export function Dash360View({ endpoint, title, intro, children }: { endpoint: string; title?: string; intro?: (d: Dash) => ReactNode; children?: (filterQuery: string) => ReactNode }) {
  const [params, setParams] = useSearchParams();
  const [dash, setDash] = useState<Dash | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const filterQuery = FILTER_KEYS.filter((k) => params.get(k))
    .map((k) => `${k}=${encodeURIComponent(params.get(k)!)}`)
    .join('&');
  useEffect(() => {
    if (params.get('range') === 'custom' && (!params.get('from') || !params.get('to'))) return;
    setLoading(true);
    api<Dash>('GET', `${endpoint}?${filterQuery}`)
      .then((d) => {
        setDash(d);
        setError('');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the dashboard.'))
      .finally(() => setLoading(false));
  }, [endpoint, filterQuery, params]);

  if (error && !dash) return <div className="alert alert-error">{error}</div>;
  if (!dash) return <p className="loading">Loading dashboard…</p>;
  const h = dash.header;
  const periodKpis = dash.kpis.filter((k) => k.period);
  const nowKpis = dash.kpis.filter((k) => !k.period);
  return (
    <div className={`d360${loading ? ' is-loading' : ''}`}>
      <div className="d360-head">
        <div>
          <div className="d360-title">
            <h2>{title ?? `${h.typeLabel} 360° Dashboard`}</h2>
            <span className={`badge badge-${h.statusTone === 'good' ? 'green' : h.statusTone === 'bad' ? 'red' : h.statusTone === 'warn' ? 'amber' : 'grey'}`}>{h.status}</span>
          </div>
          <p className="muted small">
            <b className="d360-name">{h.title}</b> ·{' '}
            <span className="mono">{h.code}</span>
            {h.subtitle && ` · ${h.subtitle}`} · {h.lastActivityAt ? `Last activity ${formatDateTime(h.lastActivityAt)}` : 'No activity yet'}
            <span className="print-only"> · Printed {formatDateTime(new Date().toISOString())}</span>
          </p>
        </div>
        <div className="d360-actions no-print">
          {dash.actions.map((a) => (
            <Link key={a.href + a.label} to={a.href} className={`btn btn-small${a.primary ? '' : ' btn-secondary'}`}>
              {a.label}
            </Link>
          ))}
          <button type="button" className="btn btn-small btn-secondary" onClick={() => window.print()} title="Print or save as PDF">
            <Printer size={14} /> Print
          </button>
        </div>
      </div>
      <FilterBar key={dash.range.preset + (dash.range.from ?? '')} dash={dash} params={params} setParams={setParams} />
      {error && <div className="alert alert-error">{error}</div>}

      {periodKpis.length > 0 && (
        <section className="d360-section">
          <h2 className="d360-h">
            {dash.range.label} <span className="muted small">{dash.range.from ? `${dash.range.from} → ${dash.range.to}` : `up to ${dash.range.to}`}{dash.range.prevFrom ? ` · compared with ${dash.range.prevFrom} → ${dash.range.prevTo}` : ''}</span>
          </h2>
          <div className="d360-kpis">
            {periodKpis.map((k) => (
              <KpiCard key={k.key} k={k} />
            ))}
          </div>
        </section>
      )}
      {nowKpis.length > 0 && (
        <section className="d360-section">
          <h2 className="d360-h">
            Right now <span className="muted small">current and all-time figures (not affected by the date range)</span>
          </h2>
          <div className="d360-kpis">
            {nowKpis.map((k) => (
              <KpiCard key={k.key} k={k} />
            ))}
          </div>
        </section>
      )}

      {intro?.(dash)}

      <Connections groups={dash.connections} />

      {(dash.charts.length > 0 || dash.metrics.length > 0) && (
        <section className="d360-section">
          <h2 className="d360-h">Service performance</h2>
          <Metrics metrics={dash.metrics} />
          <div className="d360-charts">
            {dash.charts.map((c) => (c.kind === 'bars' ? <BarsChart key={c.key} c={c} /> : c.kind === 'ranking' ? <Ranking key={c.key} c={c} /> : <Donut key={c.key} c={c} />))}
          </div>
        </section>
      )}

      {children?.(filterQuery)}

      <Timeline endpoint={endpoint} filterQuery={filterQuery} types={dash.timelineTypes} />
    </div>
  );
}
