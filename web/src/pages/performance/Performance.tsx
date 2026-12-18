/**
 * Engineer Performance (inside the Engineers dashboard), an engineer's Performance Analytics tab,
 * the Lystloc review queue and the settings page. Figures come worked out from the server.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router';
import { api, ApiError, formatDateTime, todayIST } from '../../api';
import { useAuth, useCan } from '../../App';

// ---- Types (as the server sends them) -------------------------------------------------------

type Stat = { value: number | null; n: number; insufficient: boolean };
type Summary = {
  assigned: number;
  completed: number;
  cancelled: number;
  workingDays: number;
  jobsPerDay: number | null;
  travel: Stat;
  response: Stat;
  onSite: Stat;
  ftf: Stat & { fixed: number };
  km: number;
  kmPerVisit: number | null;
  kmVisits: number;
  verified: number;
  flagged: number;
  unverified: number;
  needsReview: number;
  visits: number;
};
type Row = Summary & { engineerId: number; engineerName: string; categoryId: number; categoryName: string };
type PerfData = {
  period: { from: string; to: string; days: number };
  previous: { from: string; to: string };
  settings: { minSample: number; workingDays: string; categoryLevel: string; recoverArrival: boolean };
  scope: 'all' | 'own';
  mixedCategories: boolean;
  cards: Summary;
  previousCards: Summary;
  table: Row[];
  lists: { engineers: { id: number; name: string }[]; categories: { id: number; name: string }[]; callTypes: string[]; statuses: string[] };
};
type Verification = 'VERIFIED' | 'FLAGGED' | 'UNVERIFIED' | 'NEEDS_REVIEW';
type VisitItem = {
  callId: number;
  callNo: string;
  engineerId: number;
  engineerName: string;
  role: string;
  day: string;
  status: string;
  callType: string;
  categoryName: string;
  siteName: string;
  reachedAt: string | null;
  recoveredReachedAt: string | null;
  reachedSource: 'engineer' | 'lystloc' | null;
  completedAt: string | null;
  travelMin: number | null;
  responseMin: number | null;
  onSiteMin: number | null;
  sessions: number;
  ftf: boolean | null;
  ftfReason: string;
  km: number;
  verification: Verification;
  verificationReviewed: boolean;
  distanceM: number | null;
  excluded: string[];
};

// ---- Small helpers --------------------------------------------------------------------------

export const fmtMin = (m: number | null) => {
  if (m === null) return '—';
  const v = Math.round(m);
  if (v < 60) return `${v} min`;
  if (v < 24 * 60) return `${Math.floor(v / 60)} h${v % 60 ? ` ${v % 60} min` : ''}`;
  return `${Math.floor(v / 1440)} d ${Math.round((v % 1440) / 60)} h`;
};
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
const dayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const VERIFY_TEXT: Record<Verification, string> = { VERIFIED: 'Verified', FLAGGED: 'Flagged', UNVERIFIED: 'Unverified', NEEDS_REVIEW: 'Needs review' };
const VERIFY_ICON: Record<Verification, string> = { VERIFIED: '✓', FLAGGED: '⚑', UNVERIFIED: '–', NEEDS_REVIEW: '?' };

export function VerifyBadge({ v, reviewed }: { v: Verification; reviewed?: boolean }) {
  return (
    <span className={`vbadge v-${v.toLowerCase()}`} title={reviewed ? 'Set by a reviewer' : 'From Lystloc check-ins'}>
      <span aria-hidden="true">{VERIFY_ICON[v]}</span> {VERIFY_TEXT[v].toUpperCase()}
      {reviewed ? ' (reviewed)' : ''}
    </span>
  );
}

function StatText({ s, fmt, unit = '' }: { s: Stat; fmt?: (v: number) => string; unit?: string }) {
  if (s.insufficient) return <span className="muted small" title={`${s.n} eligible visit${s.n === 1 ? '' : 's'}`}>Insufficient data</span>;
  return (
    <>
      {fmt ? fmt(s.value!) : `${s.value}${unit}`}
      <span className="sample"> n={s.n}</span>
    </>
  );
}

/** Previous-period comparison line. Lower is better for times. */
function Delta({ cur, prev, kind }: { cur: number | null; prev: number | null; kind: 'time' | 'count' | 'pct' | 'km' }) {
  if (cur === null || prev === null) return <span className="kpi-hint">Previous period: {prev === null ? 'no data' : kind === 'time' ? fmtMin(prev) : prev}</span>;
  const d = cur - prev;
  if (Math.abs(d) < 0.5) return <span className="kpi-hint">Same as previous period</span>;
  const text = kind === 'time' ? fmtMin(Math.abs(d)) : kind === 'pct' ? `${Math.abs(Math.round(d * 10) / 10)} pts` : String(Math.abs(Math.round(d * 10) / 10));
  return (
    <span className="kpi-hint">
      {d > 0 ? '▲' : '▼'} {text} vs previous period
    </span>
  );
}

function Kpi({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="card kpi">
      <span className="kpi-label">{label}</span>
      <span className="kpi-value kpi-value-sm">{children}</span>
      {hint}
    </div>
  );
}

function Cards({ c, p }: { c: Summary; p: Summary }) {
  const v = (s: Stat) => (s.insufficient ? null : s.value);
  const based = (s: Stat) => <span className="kpi-hint">Based on {s.n} visit{s.n === 1 ? '' : 's'}</span>;
  return (
    <div className="kpi-grid perf-kpis">
      <Kpi label="Assigned jobs" hint={<Delta cur={c.assigned} prev={p.assigned} kind="count" />}>
        {c.assigned}
      </Kpi>
      <Kpi label="Completed visits" hint={<Delta cur={c.completed} prev={p.completed} kind="count" />}>
        {c.completed}
      </Kpi>
      <Kpi label="Jobs per working day" hint={<span className="kpi-hint">{c.workingDays} engineer working days</span>}>
        {c.jobsPerDay ?? '—'}
      </Kpi>
      <Kpi label="Median travel time" hint={<>{based(c.travel)}<Delta cur={v(c.travel)} prev={v(p.travel)} kind="time" /></>}>
        <StatText s={c.travel} fmt={fmtMin} />
      </Kpi>
      <Kpi label="Median time on site" hint={<>{based(c.onSite)}<Delta cur={v(c.onSite)} prev={v(p.onSite)} kind="time" /></>}>
        <StatText s={c.onSite} fmt={fmtMin} />
      </Kpi>
      <Kpi label="Median response time" hint={<>{based(c.response)}<Delta cur={v(c.response)} prev={v(p.response)} kind="time" /></>}>
        <StatText s={c.response} fmt={fmtMin} />
      </Kpi>
      <Kpi label="First-time fix rate" hint={<>{<span className="kpi-hint">{c.ftf.fixed} of {c.ftf.n} completed visits</span>}<Delta cur={v(c.ftf)} prev={v(p.ftf)} kind="pct" /></>}>
        <StatText s={c.ftf} unit="%" />
      </Kpi>
      <Kpi label="Km travelled" hint={<span className="kpi-hint">{c.kmPerVisit !== null ? `${c.kmPerVisit} km per visit` : 'No travel claims'}</span>}>
        {c.km.toLocaleString('en-IN')} km
      </Kpi>
      <Kpi label="Verified visits" hint={<span className="kpi-hint">of {c.visits} visits · {c.unverified} unverified</span>}>
        <span className="tone-good">{c.verified}</span>
      </Kpi>
      <Kpi label="Flagged / needs review" hint={<span className="kpi-hint">{c.flagged} flagged · {c.needsReview} need review</span>}>
        <span className={c.flagged + c.needsReview ? 'tone-warn' : undefined}>{c.flagged + c.needsReview}</span>
      </Kpi>
    </div>
  );
}

// ---- Filters --------------------------------------------------------------------------------

type Filters = { mode: 'this-month' | 'last-month' | 'month' | 'range'; month: string; from: string; to: string; engineerId: string; categoryId: string; callType: string; status: string; verification: string };

function periodOf(f: Filters) {
  const today = todayIST();
  if (f.mode === 'range' && f.from && f.to) return { from: f.from, to: f.to };
  const m = f.mode === 'last-month' ? new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7) : f.mode === 'month' ? f.month : today.slice(0, 7);
  const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return { from: `${m}-01`, to: last > today ? today : last };
}
const queryOf = (f: Filters) => {
  const p = periodOf(f);
  const q = new URLSearchParams({ from: p.from, to: p.to });
  for (const k of ['engineerId', 'categoryId', 'callType', 'status', 'verification'] as const) if (f[k]) q.set(k, f[k]);
  return q.toString();
};

function FilterBar({ f, set, lists, own }: { f: Filters; set: (f: Filters) => void; lists?: PerfData['lists']; own: boolean }) {
  const up = (k: keyof Filters, v: string) => set({ ...f, [k]: v });
  const thisYear = Number(todayIST().slice(0, 4));
  return (
    <div className="perf-filters card">
      <label>
        <span>Period</span>
        <select value={f.mode} onChange={(e) => up('mode', e.target.value)}>
          <option value="this-month">This month</option>
          <option value="last-month">Last month</option>
          <option value="month">Month / year…</option>
          <option value="range">Date range…</option>
        </select>
      </label>
      {f.mode === 'month' && (
        <>
          <label>
            <span>Month</span>
            <select value={f.month.slice(5, 7)} onChange={(e) => up('month', `${f.month.slice(0, 4)}-${e.target.value}`)}>
              {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((m) => (
                <option key={m} value={m}>
                  {new Date(`2000-${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long' })}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Year</span>
            <select value={f.month.slice(0, 4)} onChange={(e) => up('month', `${e.target.value}-${f.month.slice(5, 7)}`)}>
              {[thisYear, thisYear - 1, thisYear - 2].map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </label>
        </>
      )}
      {f.mode === 'range' && (
        <>
          <label>
            <span>From</span>
            <input type="date" value={f.from} max={todayIST()} onChange={(e) => up('from', e.target.value)} />
          </label>
          <label>
            <span>To</span>
            <input type="date" value={f.to} max={todayIST()} onChange={(e) => up('to', e.target.value)} />
          </label>
        </>
      )}
      {!own && (
        <label>
          <span>Engineer</span>
          <select value={f.engineerId} onChange={(e) => up('engineerId', e.target.value)}>
            <option value="">All engineers</option>
            {lists?.engineers.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        <span>Category</span>
        <select value={f.categoryId} onChange={(e) => up('categoryId', e.target.value)}>
          <option value="">All categories</option>
          {lists?.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Job type</span>
        <select value={f.callType} onChange={(e) => up('callType', e.target.value)}>
          <option value="">All</option>
          {lists?.callTypes.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        <span>Visit status</span>
        <select value={f.status} onChange={(e) => up('status', e.target.value)}>
          <option value="">All</option>
          {lists?.statuses.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        <span>Verification</span>
        <select value={f.verification} onChange={(e) => up('verification', e.target.value)}>
          <option value="">All</option>
          {(Object.keys(VERIFY_TEXT) as Verification[]).map((v) => (
            <option key={v} value={v}>
              {VERIFY_TEXT[v]}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

// ---- The dashboard section ---------------------------------------------------------------------

type SortKey = 'engineerName' | 'categoryName' | 'completed' | 'jobsPerDay' | 'travel' | 'response' | 'onSite' | 'ftf' | 'km' | 'verified';
const PAGE = 20;

export function PerformanceView() {
  const [params, setParams] = useSearchParams();
  const canReview = useCan('Engineer Performance', 'write');
  const canExport = useCan('Engineer Performance', 'export');
  const [f, setF] = useState<Filters>(() => ({
    mode: (params.get('pmode') as Filters['mode']) || 'this-month',
    month: params.get('pmonth') || todayIST().slice(0, 7),
    from: params.get('pfrom') || '',
    to: params.get('pto') || '',
    engineerId: params.get('peng') || '',
    categoryId: params.get('pcat') || '',
    callType: params.get('ptype') || '',
    status: params.get('pstatus') || '',
    verification: params.get('pver') || '',
  }));
  const [data, setData] = useState<PerfData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'table' | 'review'>('table');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'engineerName', dir: 1 });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Row | null>(null);
  const q = queryOf(f);

  useEffect(() => {
    const next = new URLSearchParams(params);
    const map: [string, string][] = [['pmode', f.mode], ['pmonth', f.mode === 'month' ? f.month : ''], ['pfrom', f.mode === 'range' ? f.from : ''], ['pto', f.mode === 'range' ? f.to : ''], ['peng', f.engineerId], ['pcat', f.categoryId], ['ptype', f.callType], ['pstatus', f.status], ['pver', f.verification]];
    for (const [k, v] of map) if (v && !(k === 'pmode' && v === 'this-month')) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const load = useCallback(() => {
    if (f.mode === 'range' && (!f.from || !f.to)) return;
    setLoading(true);
    api<PerfData>('GET', `/performance?${q}`)
      .then((d) => (setData(d), setError('')))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the figures.'))
      .finally(() => setLoading(false));
  }, [q, f.mode, f.from, f.to]);
  useEffect(() => {
    load();
    setPage(1);
    setOpen(null);
  }, [load]);

  const rows = useMemo(() => {
    const list = (data?.table ?? []).filter((r) => !search || `${r.engineerName} ${r.categoryName}`.toLowerCase().includes(search.toLowerCase()));
    const val = (r: Row) => {
      const k = sort.key;
      if (k === 'engineerName' || k === 'categoryName') return r[k].toLowerCase();
      if (k === 'travel' || k === 'response' || k === 'onSite' || k === 'ftf') return r[k].insufficient ? null : r[k].value;
      return r[k];
    };
    return [...list].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      if (x === y) return 0;
      if (x === null) return 1; // no data last
      if (y === null) return -1;
      return (x < y ? -1 : 1) * sort.dir;
    });
  }, [data, sort, search]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const th = (key: SortKey, label: string, num = false) => (
    <th className={num ? 'num' : undefined} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="th-sort" onClick={() => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : num ? -1 : 1 }))}>
        {label}
        {sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );

  return (
    <section className="perf">
      <div className="alert alert-info perf-note">
        These figures are for improving how work runs, not for ranking people. Watch them for a month before setting any targets. Times are medians; each figure shows how many visits it is based on.
      </div>
      <FilterBar f={f} set={setF} lists={data?.lists} own={data?.scope === 'own'} />
      {error && <div className="alert alert-error">{error}</div>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className={loading ? 'is-loading' : undefined}>
          <p className="muted small">
            {dayLabel(data.period.from)} – {dayLabel(data.period.to)} · compared with {dayLabel(data.previous.from)} – {dayLabel(data.previous.to)} · figures need at least {data.settings.minSample} visits
          </p>
          {data.mixedCategories && <p className="hint">Several categories are mixed in these cards. Pick a category to compare like with like; the table keeps them apart.</p>}
          <Cards c={data.cards} p={data.previousCards} />

          {canReview && data.scope === 'all' && (
            <div className="tabs perf-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={tab === 'table'} className={tab === 'table' ? 'on' : ''} onClick={() => setTab('table')}>
                Engineers
              </button>
              <button type="button" role="tab" aria-selected={tab === 'review'} className={tab === 'review' ? 'on' : ''} onClick={() => setTab('review')}>
                Review visits {data.cards.flagged + data.cards.needsReview > 0 && <span className="count">{data.cards.flagged + data.cards.needsReview}</span>}
              </button>
            </div>
          )}

          {tab === 'review' ? (
            <ReviewQueue onChanged={load} />
          ) : (
            <section className="card">
              <div className="section-head">
                <h2 className="section-title">
                  Engineer performance <span className="count">{rows.length}</span>
                </h2>
                <div className="head-actions">
                  <input type="search" placeholder="Search engineer or category" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} aria-label="Search the table" />
                  {canExport && (
                    <a className="btn btn-secondary btn-small" href={`/api/performance/export.csv?${q}`} download>
                      Export CSV
                    </a>
                  )}
                </div>
              </div>
              <div className="table-wrap">
                <table className="compact perf-table">
                  <thead>
                    <tr>
                      {th('engineerName', 'Engineer')}
                      {th('categoryName', 'Category')}
                      {th('completed', 'Completed', true)}
                      {th('jobsPerDay', 'Jobs/day', true)}
                      {th('travel', 'Median travel', true)}
                      {th('response', 'Median response', true)}
                      {th('onSite', 'Median on site', true)}
                      {th('ftf', 'First-time fix', true)}
                      {th('km', 'Km', true)}
                      {th('verified', 'Verified', true)}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice((page - 1) * PAGE, page * PAGE).map((r) => (
                      <tr key={`${r.engineerId}-${r.categoryId}`} className={`clickable${open && open.engineerId === r.engineerId && open.categoryId === r.categoryId ? ' selected' : ''}`} onClick={() => setOpen(r)}>
                        <td>
                          <Link to={`/engineers/${r.engineerId}/performance`} onClick={(e) => e.stopPropagation()}>
                            {r.engineerName}
                          </Link>
                        </td>
                        <td>{r.categoryName}</td>
                        <td className="num">{r.completed}</td>
                        <td className="num">{r.jobsPerDay ?? '—'}</td>
                        <td className="num">
                          <StatText s={r.travel} fmt={fmtMin} />
                        </td>
                        <td className="num">
                          <StatText s={r.response} fmt={fmtMin} />
                        </td>
                        <td className="num">
                          <StatText s={r.onSite} fmt={fmtMin} />
                        </td>
                        <td className="num">
                          <StatText s={r.ftf} unit="%" />
                        </td>
                        <td className="num">{r.km}</td>
                        <td className="num">
                          {r.verified}/{r.visits}
                          {r.flagged + r.needsReview > 0 && <span className="tone-warn small"> ⚑{r.flagged + r.needsReview}</span>}
                        </td>
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={10} className="empty">
                          No visits in this period{search ? ' for this search' : ''}.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {pages > 1 && (
                <div className="pager">
                  <button type="button" className="btn btn-secondary btn-small" disabled={page === 1} onClick={() => setPage(page - 1)}>
                    ‹ Previous
                  </button>
                  <span className="muted small">
                    Page {page} of {pages}
                  </span>
                  <button type="button" className="btn btn-secondary btn-small" disabled={page === pages} onClick={() => setPage(page + 1)}>
                    Next ›
                  </button>
                </div>
              )}
              <p className="hint">Click a row to see the visits behind it. “Insufficient data” = fewer than {data.settings.minSample} eligible visits.</p>
            </section>
          )}
          {open && tab === 'table' && (
            <VisitList
              title={`${open.engineerName} · ${open.categoryName}`}
              query={`${q.replace(/(&|^)(engineerId|categoryId)=[^&]*/g, '')}&engineerId=${open.engineerId}&categoryId=${open.categoryId}`}
              canReview={canReview && data.scope === 'all'}
              onClose={() => setOpen(null)}
              onChanged={load}
            />
          )}
        </div>
      )}
    </section>
  );
}

// ---- Visits behind a figure ---------------------------------------------------------------------

export function VisitList({ title, query, canReview, onClose, onChanged }: { title: string; query: string; canReview: boolean; onClose?: () => void; onChanged?: () => void }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; items: VisitItem[] } | null>(null);
  const [error, setError] = useState('');
  const [review, setReview] = useState<VisitItem | null>(null);
  const load = useCallback(
    () =>
      api<{ total: number; items: VisitItem[] }>('GET', `/performance/visits?${query.replace(/^&/, '')}&page=${page}&pageSize=15`)
        .then(setData)
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.')),
    [query, page],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => setPage(1), [query]);
  const pages = data ? Math.max(1, Math.ceil(data.total / 15)) : 1;
  return (
    <section className="card">
      <div className="section-head">
        <h2 className="section-title">
          Visits · {title} {data && <span className="count">{data.total}</span>}
        </h2>
        {onClose && (
          <button type="button" className="link-btn" onClick={onClose}>
            Close
          </button>
        )}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="table-wrap">
          <table className="compact">
            <thead>
              <tr>
                <th>Visit</th>
                <th>Day</th>
                <th>Status</th>
                <th className="num">Travel</th>
                <th className="num">Response</th>
                <th className="num">On site</th>
                <th>First-time fix</th>
                <th className="num">Km</th>
                <th>Check</th>
                <th>Left out of</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((v) => (
                <tr key={`${v.callId}-${v.engineerId}`}>
                  <td>
                    <Link to={`/calls/${v.callId}`} className="mono">
                      {v.callNo}
                    </Link>
                    <div className="muted small">
                      {v.engineerName} ({v.role}) · {v.siteName}
                    </div>
                  </td>
                  <td className="small">{dayLabel(v.day)}</td>
                  <td className="small">
                    {v.status}
                    <div className="muted">{v.callType}</div>
                  </td>
                  <td className="num small">
                    {fmtMin(v.travelMin)}
                    {v.reachedSource === 'lystloc' && <div className="muted" title={v.recoveredReachedAt ? `Arrival from Lystloc: ${formatDateTime(v.recoveredReachedAt)}` : ''}>arrival from Lystloc</div>}
                  </td>
                  <td className="num small">{fmtMin(v.responseMin)}</td>
                  <td className="num small">
                    {fmtMin(v.onSiteMin)}
                    {v.sessions > 1 && <div className="muted">{v.sessions} sessions</div>}
                  </td>
                  <td className="small">{v.ftf === null ? '—' : v.ftf ? 'Yes' : `No — ${v.ftfReason}`}</td>
                  <td className="num small">{v.km || '—'}</td>
                  <td className="small">
                    <VerifyBadge v={v.verification} reviewed={v.verificationReviewed} />
                    {v.distanceM !== null && <div className="muted">{v.distanceM >= 1000 ? `${(v.distanceM / 1000).toFixed(1)} km` : `${v.distanceM} m`} from pin</div>}
                    {canReview && (
                      <button type="button" className="link-btn small" onClick={() => setReview(v)}>
                        Review
                      </button>
                    )}
                  </td>
                  <td className="small muted">{v.excluded.length ? v.excluded.join('; ') : '—'}</td>
                </tr>
              ))}
              {data.items.length === 0 && (
                <tr>
                  <td colSpan={10} className="empty">
                    No visits.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="pager">
          <button type="button" className="btn btn-secondary btn-small" disabled={page === 1} onClick={() => setPage(page - 1)}>
            ‹ Previous
          </button>
          <span className="muted small">
            Page {page} of {pages}
          </span>
          <button type="button" className="btn btn-secondary btn-small" disabled={page === pages} onClick={() => setPage(page + 1)}>
            Next ›
          </button>
        </div>
      )}
      {review && (
        <ReviewDialog
          title={`${review.callNo} · ${review.engineerName}`}
          current={review.verification}
          url={`/performance/verifications/${review.callId}/${review.engineerId}`}
          onClose={() => setReview(null)}
          onDone={() => {
            setReview(null);
            void load();
            onChanged?.();
          }}
        />
      )}
    </section>
  );
}

function ReviewDialog({ title, current, url, onClose, onDone }: { title: string; current: Verification; url: string; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState<'VERIFIED' | 'FLAGGED' | 'AUTO'>(current === 'VERIFIED' ? 'FLAGGED' : 'VERIFIED');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await api('PUT', url, { status, note });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? Object.values(err.fields)[0] ?? err.message : 'Could not save.');
    }
  };
  return (
    <div className="qa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qa-box card" role="dialog" aria-modal="true" aria-label="Review visit check">
        <h2 className="section-title">Review · {title}</h2>
        <p className="small">
          Now: <VerifyBadge v={current} />
        </p>
        <div className="field">
          <label htmlFor="rv-status">Set to</label>
          <select id="rv-status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="VERIFIED">Verified — the engineer was at the site</option>
            <option value="FLAGGED">Flagged — not shown to have been at the site</option>
            <option value="AUTO">Automatic — back to what the check-ins say</option>
          </select>
        </div>
        {status !== 'AUTO' && (
          <div className="field">
            <label htmlFor="rv-note">
              Why <span className="req">*</span>
            </label>
            <input id="rv-note" type="text" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Site pin is at the old gate" />
            <p className="hint">Kept on the visit's timeline for audit.</p>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" onClick={() => void save()}>
            Save
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- Review queue (Engineer Performance → Write) --------------------------------------------------

type QueueVisit = { callId: number; engineerId: number; engineerName: string; callNo: string; siteName: string; scheduledDate: string | null; status: Verification; autoStatus: Verification; distanceM: number | null; geofenceM: number | null; reviewNote: string };
type QueueEvent = { id: number; eventType: string; eventAt: string; employeeRef: string; engineerName: string | null; matchStatus: string; matchNote: string; hasGps: boolean; options: { callId: number; callNo: string }[] };

function ReviewQueue({ onChanged }: { onChanged: () => void }) {
  const [data, setData] = useState<{ visits: QueueVisit[]; events: QueueEvent[] } | null>(null);
  const [error, setError] = useState('');
  const [review, setReview] = useState<QueueVisit | null>(null);
  const [link, setLink] = useState<QueueEvent | null>(null);
  const load = useCallback(
    () =>
      api<{ visits: QueueVisit[]; events: QueueEvent[] }>('GET', '/performance/review')
        .then(setData)
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.')),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const done = () => {
    setReview(null);
    setLink(null);
    void load();
    onChanged();
  };
  if (error) return <div className="alert alert-error">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  return (
    <>
      <section className="card">
        <h2 className="section-title">
          Visits to check (last 30 days) <span className="count">{data.visits.length}</span>
        </h2>
        <div className="table-wrap">
          <table className="compact">
            <thead>
              <tr>
                <th>Visit</th>
                <th>Engineer</th>
                <th>Check</th>
                <th>Distance</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.visits.map((v) => (
                <tr key={`${v.callId}-${v.engineerId}`}>
                  <td>
                    <Link to={`/calls/${v.callId}`} className="mono">
                      {v.callNo}
                    </Link>
                    <div className="muted small">
                      {v.siteName}
                      {v.scheduledDate ? ` · ${dayLabel(v.scheduledDate)}` : ''}
                    </div>
                  </td>
                  <td>{v.engineerName}</td>
                  <td>
                    <VerifyBadge v={v.status} />
                  </td>
                  <td className="small">{v.distanceM !== null ? `${v.distanceM} m (allowed ${v.geofenceM} m)` : '—'}</td>
                  <td>
                    <button type="button" className="btn btn-secondary btn-small" onClick={() => setReview(v)}>
                      Review
                    </button>
                  </td>
                </tr>
              ))}
              {data.visits.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    Nothing flagged.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card">
        <h2 className="section-title">
          Check-ins not linked to a visit <span className="count">{data.events.length}</span>
        </h2>
        <div className="table-wrap">
          <table className="compact">
            <thead>
              <tr>
                <th>When</th>
                <th>Engineer</th>
                <th>Type</th>
                <th>Why</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.events.map((e) => (
                <tr key={e.id}>
                  <td className="small">{formatDateTime(e.eventAt)}</td>
                  <td>
                    {e.engineerName ?? <span className="tone-warn">Unknown ID “{e.employeeRef}”</span>}
                    {!e.hasGps && <div className="muted small">no GPS</div>}
                  </td>
                  <td className="small">{e.eventType === 'check_in' ? 'Check-in' : 'Check-out'}</td>
                  <td className="small">{e.matchStatus === 'UNKNOWN_ENGINEER' ? 'No engineer has this Lystloc ID — add it on the engineer.' : e.matchNote}</td>
                  <td>
                    {e.engineerName && (
                      <button type="button" className="btn btn-secondary btn-small" onClick={() => setLink(e)}>
                        Link…
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {data.events.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    All check-ins are linked.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {review && <ReviewDialog title={`${review.callNo} · ${review.engineerName}`} current={review.status} url={`/performance/verifications/${review.callId}/${review.engineerId}`} onClose={() => setReview(null)} onDone={done} />}
      {link && <LinkDialog ev={link} onClose={() => setLink(null)} onDone={done} />}
    </>
  );
}

function LinkDialog({ ev, onClose, onDone }: { ev: QueueEvent; onClose: () => void; onDone: () => void }) {
  const [callId, setCallId] = useState(ev.options[0] ? String(ev.options[0].callId) : 'none');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await api('PUT', `/performance/events/${ev.id}/link`, { callId: callId === 'none' ? null : Number(callId), note });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? Object.values(err.fields)[0] ?? err.message : 'Could not save.');
    }
  };
  return (
    <div className="qa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qa-box card" role="dialog" aria-modal="true" aria-label="Link check-in">
        <h2 className="section-title">Link {ev.eventType === 'check_in' ? 'check-in' : 'check-out'} · {ev.engineerName}</h2>
        <p className="small muted">{formatDateTime(ev.eventAt)}</p>
        <div className="field">
          <label htmlFor="lk-call">Visit</label>
          <select id="lk-call" value={callId} onChange={(e) => setCallId(e.target.value)}>
            {ev.options.map((o) => (
              <option key={o.callId} value={o.callId}>
                {o.callNo}
              </option>
            ))}
            <option value="none">Not a visit (office, personal…)</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="lk-note">
            Why <span className="req">*</span>
          </label>
          <input id="lk-note" type="text" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Confirmed with the engineer on phone" />
        </div>
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" onClick={() => void save()}>
            Save
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- Engineer page: tabs + Performance Analytics ----------------------------------------------

export function EngineerTabs({ id }: { id: string | number }) {
  const canPerf = useCan('Engineer Performance', 'read');
  if (!canPerf) return null;
  return (
    <nav className="tabs record-tabs" aria-label="Engineer">
      <NavLink to={`/engineers/${id}/edit`}>Details</NavLink>
      <NavLink to={`/engineers/${id}/performance`}>Performance Analytics</NavLink>
    </nav>
  );
}

type Trend = { month: string; completed: number; travel: Stat; response: Stat; onSite: Stat; ftf: Stat & { fixed: number }; km: number; verified: number; flagged: number };
type Analytics = {
  engineer: { id: number; name: string; designation: string; status: string };
  month: string;
  settings: { minSample: number; workingDays: string };
  summary: Summary;
  trend: Trend[];
  categories: (Summary & { categoryId: number; categoryName: string })[];
  categoryList: { id: number; name: string }[];
};

/** One series over six months; a month without enough visits shows a gap, not a guess. */
function TrendChart({ title, points, unit, fmt }: { title: string; points: { month: string; value: number | null; n?: number }[]; unit: string; fmt: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 320;
  const H = 150;
  const L = 40;
  const R = 12;
  const T = 14;
  const B = 26;
  const vals = points.map((p) => p.value).filter((v): v is number => v !== null);
  const max = vals.length ? Math.max(...vals) : 1;
  const top = max <= 0 ? 1 : niceMax(max);
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(points.length - 1, 1);
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const segs: string[] = [];
  let cur = '';
  points.forEach((p, i) => {
    if (p.value === null) {
      if (cur) segs.push(cur);
      cur = '';
      return;
    }
    cur += `${cur ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`;
  });
  if (cur) segs.push(cur);
  const h = hover !== null ? points[hover] : null;
  return (
    <div className="card trend-card">
      <h3 className="small trend-title">{title}</h3>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: ${points.map((p) => `${monthLabel(p.month)} ${p.value === null ? 'insufficient data' : fmt(p.value)}`).join('; ')}`} onMouseLeave={() => setHover(null)}>
        {[0, 0.5, 1].map((g) => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={y(top * g)} y2={y(top * g)} stroke="#e6eaf0" />
            <text x={L - 6} y={y(top * g) + 4} textAnchor="end" fontSize="10" fill="#5b6575">
              {unit === 'min' ? fmtShort(top * g) : Number.isInteger(top * g) ? top * g : (top * g).toFixed(1)}
            </text>
          </g>
        ))}
        {segs.map((d, i) => (
          <path key={i} d={d} fill="none" stroke="#1d5fbf" strokeWidth="2" />
        ))}
        {points.map((p, i) => (
          <g key={p.month} onMouseEnter={() => setHover(i)}>
            <rect x={x(i) - 22} y={T} width="44" height={H - T - B} fill="transparent" />
            {p.value !== null ? <circle cx={x(i)} cy={y(p.value)} r={hover === i ? 5 : 4} fill="#1d5fbf" stroke="#fff" strokeWidth="2" /> : <text x={x(i)} y={H - B - 6} textAnchor="middle" fontSize="9" fill="#8a93a3">n/a</text>}
            <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="#5b6575">
              {new Date(`${p.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short' })}
            </text>
          </g>
        ))}
      </svg>
      <div className="trend-readout small" aria-live="polite">
        {h ? (
          <>
            <b>{monthLabel(h.month)}</b>: {h.value === null ? 'Insufficient data' : fmt(h.value)}
            {h.n !== undefined && <span className="muted"> · {h.n} visits</span>}
          </>
        ) : (
          <span className="muted">Hover a month for its value</span>
        )}
      </div>
    </div>
  );
}
function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const fmtShort = (m: number) => (m >= 120 ? `${Math.round(m / 60)}h` : `${Math.round(m)}m`);

export function EngineerAnalytics() {
  const { engineerId = '' } = useParams();
  const { user } = useAuth();
  const [month, setMonth] = useState(todayIST().slice(0, 7));
  const [categoryId, setCategoryId] = useState('');
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setData(null);
    api<Analytics>('GET', `/performance/engineers/${engineerId}?month=${month}${categoryId ? `&categoryId=${categoryId}` : ''}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.'));
  }, [engineerId, month, categoryId]);
  const from = `${month}-01`;
  const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const st = (s: Stat) => (s.insufficient ? null : s.value);
  const isEngineer = !!user?.engineerId;
  return (
    <>
      <div className="page-head">
        <div>
          {!isEngineer && (
            <p className="muted">
              <Link to="/engineers" className="link">
                ← Engineers
              </Link>
            </p>
          )}
          <h1>{data ? data.engineer.name : 'Engineer'} · Performance</h1>
          {data?.engineer.designation && <p className="muted">{data.engineer.designation}</p>}
        </div>
        <div className="head-actions">
          <label className="inline small">
            Month <input type="month" value={month} max={todayIST().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </label>
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {data?.categoryList.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {!isEngineer && <EngineerTabs id={engineerId} />}
      {error && <div className="alert alert-error">{error}</div>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <>
          <div className="alert alert-info perf-note">For improving how work runs, not for ranking. Times are medians; months with fewer than {data.settings.minSample} visits show “n/a”.</div>
          <h2 className="section-title">{monthLabel(month)}</h2>
          <div className="kpi-grid perf-kpis">
            <Kpi label="Completed visits">{data.summary.completed}</Kpi>
            <Kpi label="Median travel" hint={<span className="kpi-hint">Based on {data.summary.travel.n} visits</span>}>
              <StatText s={data.summary.travel} fmt={fmtMin} />
            </Kpi>
            <Kpi label="Median response" hint={<span className="kpi-hint">Based on {data.summary.response.n} visits</span>}>
              <StatText s={data.summary.response} fmt={fmtMin} />
            </Kpi>
            <Kpi label="Median on site" hint={<span className="kpi-hint">Based on {data.summary.onSite.n} visits</span>}>
              <StatText s={data.summary.onSite} fmt={fmtMin} />
            </Kpi>
            <Kpi label="First-time fix" hint={<span className="kpi-hint">{data.summary.ftf.fixed} of {data.summary.ftf.n}</span>}>
              <StatText s={data.summary.ftf} unit="%" />
            </Kpi>
            <Kpi label="Km travelled">{data.summary.km} km</Kpi>
            <Kpi label="Lystloc verified" hint={<span className="kpi-hint">of {data.summary.visits} visits</span>}>
              <span className="tone-good">{data.summary.verified}</span>
            </Kpi>
            <Kpi label="Flagged / unverified" hint={<span className="kpi-hint">{data.summary.needsReview} need review</span>}>
              {data.summary.flagged} / {data.summary.unverified}
            </Kpi>
          </div>
          <h2 className="section-title">Last six months</h2>
          <div className="trend-grid">
            <TrendChart title="Median travel time" unit="min" fmt={fmtMin} points={data.trend.map((t) => ({ month: t.month, value: st(t.travel), n: t.travel.n }))} />
            <TrendChart title="Median response time" unit="min" fmt={fmtMin} points={data.trend.map((t) => ({ month: t.month, value: st(t.response), n: t.response.n }))} />
            <TrendChart title="Median time on site" unit="min" fmt={fmtMin} points={data.trend.map((t) => ({ month: t.month, value: st(t.onSite), n: t.onSite.n }))} />
            <TrendChart title="Jobs completed" unit="" fmt={(v) => `${v} visits`} points={data.trend.map((t) => ({ month: t.month, value: t.completed }))} />
            <TrendChart title="First-time fix %" unit="%" fmt={(v) => `${v}%`} points={data.trend.map((t) => ({ month: t.month, value: st(t.ftf), n: t.ftf.n }))} />
            <TrendChart title="Km travelled" unit="km" fmt={(v) => `${v} km`} points={data.trend.map((t) => ({ month: t.month, value: t.km }))} />
          </div>
          <section className="card">
            <h2 className="section-title">By category · {monthLabel(month)}</h2>
            <div className="table-wrap">
              <table className="compact">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th className="num">Completed</th>
                    <th className="num">Median travel</th>
                    <th className="num">Median response</th>
                    <th className="num">Median on site</th>
                    <th className="num">First-time fix</th>
                    <th className="num">Km</th>
                    <th className="num">Verified</th>
                  </tr>
                </thead>
                <tbody>
                  {data.categories.map((c) => (
                    <tr key={c.categoryId}>
                      <td>{c.categoryName}</td>
                      <td className="num">{c.completed}</td>
                      <td className="num">
                        <StatText s={c.travel} fmt={fmtMin} />
                      </td>
                      <td className="num">
                        <StatText s={c.response} fmt={fmtMin} />
                      </td>
                      <td className="num">
                        <StatText s={c.onSite} fmt={fmtMin} />
                      </td>
                      <td className="num">
                        <StatText s={c.ftf} unit="%" />
                      </td>
                      <td className="num">{c.km}</td>
                      <td className="num">
                        {c.verified}/{c.visits}
                      </td>
                    </tr>
                  ))}
                  {data.categories.length === 0 && (
                    <tr>
                      <td colSpan={8} className="empty">
                        No visits this month.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <VisitList title={monthLabel(month)} query={`from=${from}&to=${to}&engineerId=${engineerId}${categoryId ? `&categoryId=${categoryId}` : ''}`} canReview={false} />
        </>
      )}
    </>
  );
}

// ---- Settings (Admin) -----------------------------------------------------------------------------

type Settings = {
  lystlocEnabled: boolean;
  checkinSource: 'push' | 'erpnext' | 'lystloc' | 'both';
  erpnextDeviceFilter: string;
  geofenceM: number;
  useSiteGeofence: boolean;
  matchWindowH: number;
  recoverArrival: boolean;
  workingDays: 'business-hours' | 'active-days';
  assignedStatuses: string[];
  categoryLevel: 'category' | 'subcategory';
  minSample: number;
  defaultPeriod: 'this-month' | 'last-30-days' | 'last-month';
  keepDays: number;
  livePollMin: number;
};
type SettingsResp = { settings: Settings; pushUrl: string; pushKeySet: boolean; erpnextConfigured: boolean; lastSync: Record<string, unknown> | null; lystlocApi: { configured: boolean; url: string }; canEdit: boolean };
const ALL_STATUSES = ['Pending Assignment', 'Scheduled', 'In Progress', 'Reschedule Required', 'Awaiting Material', 'Awaiting Approval', 'Completed'];

export function PerformanceSettings() {
  const [resp, setResp] = useState<SettingsResp | null>(null);
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [syncFrom, setSyncFrom] = useState('');
  const load = () =>
    api<SettingsResp>('GET', '/performance/settings')
      .then((r) => (setResp(r), setS(r.settings)))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.'));
  useEffect(() => {
    void load();
  }, []);
  if (error) return <div className="alert alert-error">{error}</div>;
  if (!resp || !s) return <p className="muted">Loading…</p>;
  const up = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });
  const ro = !resp.canEdit;
  const save = async () => {
    setBusy('save');
    setFields({});
    setMsg('');
    try {
      const r = await api<Settings>('PUT', '/performance/settings', s);
      setS(r);
      setMsg('Settings saved.');
    } catch (err) {
      if (err instanceof ApiError) setFields(err.fields), setMsg(err.message);
    } finally {
      setBusy('');
    }
  };
  const run = async (what: 'sync' | 'lystloc' | 'rematch') => {
    setBusy(what);
    setMsg('');
    try {
      const path = what === 'sync' ? '/performance/sync-erpnext' : what === 'lystloc' ? '/performance/sync-lystloc' : '/performance/rematch';
      const r = await api<Record<string, unknown>>('POST', path, what !== 'rematch' && syncFrom ? { from: syncFrom } : {});
      const unknown = Array.isArray(r.unknownEmployeeIds) && r.unknownEmployeeIds.length ? ` Not linked to an engineer: ${(r.unknownEmployeeIds as string[]).join(', ')} (set Lystloc ID / ERPNext Employee on the engineer).` : '';
      setMsg(
        what === 'sync'
          ? `ERPNext: ${r.added} new check-ins, ${r.duplicates} already here, ${r.skippedNoInOut} without IN/OUT skipped${r.gpsFields === false ? ' (this ERPNext has no GPS fields on Employee Checkin)' : ''}.${unknown}`
          : what === 'lystloc'
            ? `Lystloc (${r.from} → ${r.to}): ${r.added} new site-visit check-ins, ${r.duplicates} already here.${unknown}`
            : `Matched again: ${r.rematched} check-ins.`,
      );
      void load();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : 'Failed.');
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Engineer Performance & Lystloc</h1>
          <p className="muted">How visit checks and performance figures are worked out. {ro ? 'Only an Admin can change these.' : ''}</p>
        </div>
      </div>
      {msg && <div className={`alert ${Object.keys(fields).length ? 'alert-error' : 'alert-success'}`}>{msg}</div>}
      <section className="card form">
        <h2 className="section-title">Lystloc check-ins</h2>
        <label className="check">
          <input type="checkbox" checked={s.lystlocEnabled} disabled={ro} onChange={(e) => up('lystlocEnabled', e.target.checked)} /> Use Lystloc check-ins to verify visits
        </label>
        <div className="field-row">
          <div className="field">
            <label htmlFor="ps-src">Where check-ins come from</label>
            <select id="ps-src" value={s.checkinSource} disabled={ro} onChange={(e) => up('checkinSource', e.target.value as Settings['checkinSource'])}>
              <option value="push">Pushed to HelpDesk Pro (API key)</option>
              <option value="lystloc">Lystloc API directly (every 15 min)</option>
              <option value="erpnext">ERPNext Employee Checkin (every 15 min)</option>
              <option value="both">Both</option>
            </select>
          </div>
          {(s.checkinSource === 'erpnext' || s.checkinSource === 'both') && (
            <div className="field">
              <label htmlFor="ps-dev">ERPNext Device ID contains (optional)</label>
              <input id="ps-dev" type="text" value={s.erpnextDeviceFilter} disabled={ro} placeholder="Site Visit — only Lystloc site visits, not day login" onChange={(e) => up('erpnextDeviceFilter', e.target.value)} />
            </div>
          )}
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="ps-live">Lystloc live position every (minutes, 0 = off)</label>
            <input id="ps-live" type="number" min={0} max={60} value={s.livePollMin} disabled={ro} onChange={(e) => up('livePollMin', Number(e.target.value))} className={fields.livePollMin ? 'invalid' : undefined} />
            {fields.livePollMin ? <p className="error">{fields.livePollMin}</p> : <p className="small muted">Needs LYSTLOC_API_KEY. Attendance is read every 5 min, customers daily.</p>}
          </div>
        </div>
        <div className="integration-status small">
          <div>
            <b>Push address:</b> <code>{resp.pushUrl}</code> · header <code>X-Api-Key</code> {resp.pushKeySet ? <span className="tone-good">(key set in .env)</span> : <span className="tone-warn">(set LOCATION_API_KEY in .env to turn it on)</span>}
          </div>
          <div>
            <b>ERPNext:</b> {resp.erpnextConfigured ? <span className="tone-good">connected</span> : <span className="tone-warn">not set up</span>}
            {resp.lastSync && <> · last read {formatDateTime(String(resp.lastSync.at))}: {String(resp.lastSync.added)} new</>}
          </div>
          <div>
            <b>Lystloc API:</b> {resp.lystlocApi.configured ? <span className="tone-good">key set in .env</span> : <span className="tone-warn">set LYSTLOC_API_KEY in .env to turn it on</span>} · only site visits are used (not the day login)
          </div>
        </div>
        {!ro && (
          <div className="actions">
            {s.checkinSource !== 'push' && <input type="date" value={syncFrom} max={todayIST()} onChange={(e) => setSyncFrom(e.target.value)} aria-label="Read from date" />}
            {s.checkinSource === 'lystloc' && (
              <button type="button" className="btn btn-secondary btn-small" disabled={!!busy} onClick={() => void run('lystloc')}>
                {busy === 'lystloc' ? 'Reading…' : 'Read from Lystloc now'}
              </button>
            )}
            {(s.checkinSource === 'erpnext' || s.checkinSource === 'both') && (
              <button type="button" className="btn btn-secondary btn-small" disabled={!!busy} onClick={() => void run('sync')}>
                {busy === 'sync' ? 'Reading…' : 'Read from ERPNext now'}
              </button>
            )}
            <button type="button" className="btn btn-secondary btn-small" disabled={!!busy} onClick={() => void run('rematch')}>
              {busy === 'rematch' ? 'Matching…' : 'Match check-ins again (last 7 days)'}
            </button>
          </div>
        )}
      </section>
      <section className="card form">
        <h2 className="section-title">Visit check</h2>
        <label className="check">
          <input type="checkbox" checked={s.useSiteGeofence} disabled={ro} onChange={(e) => up('useSiteGeofence', e.target.checked)} /> Use each site's own geofence (set on the site; 200 m unless changed)
        </label>
        <div className="field-row three">
          <div className="field">
            <label htmlFor="ps-gf">Geofence for all sites (m)</label>
            <input id="ps-gf" type="number" min={50} max={2000} value={s.geofenceM} disabled={ro || s.useSiteGeofence} onChange={(e) => up('geofenceM', Number(e.target.value))} className={fields.geofenceM ? 'invalid' : undefined} />
            {fields.geofenceM && <p className="error">{fields.geofenceM}</p>}
          </div>
          <div className="field">
            <label htmlFor="ps-win">Time window around the slot (hours)</label>
            <input id="ps-win" type="number" min={0} max={12} value={s.matchWindowH} disabled={ro} onChange={(e) => up('matchWindowH', Number(e.target.value))} />
            {fields.matchWindowH && <p className="error">{fields.matchWindowH}</p>}
          </div>
          <div className="field">
            <label htmlFor="ps-keep">Keep check-ins (days)</label>
            <input id="ps-keep" type="number" min={30} max={3650} value={s.keepDays} disabled={ro} onChange={(e) => up('keepDays', Number(e.target.value))} />
            {fields.keepDays && <p className="error">{fields.keepDays}</p>}
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={s.recoverArrival} disabled={ro} onChange={(e) => up('recoverArrival', e.target.checked)} /> Fill a missing “Reached” from a verified check-in (shown as “arrival from Lystloc”; the engineer's own times are never changed; work start and completion are never taken from Lystloc)
        </label>
      </section>
      <section className="card form">
        <h2 className="section-title">Figures</h2>
        <div className="field-row three">
          <div className="field">
            <label htmlFor="ps-min">Minimum visits to show a figure</label>
            <input id="ps-min" type="number" min={1} max={100} value={s.minSample} disabled={ro} onChange={(e) => up('minSample', Number(e.target.value))} />
            {fields.minSample && <p className="error">{fields.minSample}</p>}
          </div>
          <div className="field">
            <label htmlFor="ps-wd">Working days</label>
            <select id="ps-wd" value={s.workingDays} disabled={ro} onChange={(e) => up('workingDays', e.target.value as Settings['workingDays'])}>
              <option value="business-hours">Business Hours working days minus holidays</option>
              <option value="active-days">Days the engineer worked a visit</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ps-cat">Compare by</label>
            <select id="ps-cat" value={s.categoryLevel} disabled={ro} onChange={(e) => up('categoryLevel', e.target.value as Settings['categoryLevel'])}>
              <option value="category">Category (CCTV, Fire Alarm…)</option>
              <option value="subcategory">Sub-category (No video, Panel fault…)</option>
            </select>
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="ps-period">Period shown first</label>
            <select id="ps-period" value={s.defaultPeriod} disabled={ro} onChange={(e) => up('defaultPeriod', e.target.value as Settings['defaultPeriod'])}>
              <option value="this-month">This month</option>
              <option value="last-month">Last month</option>
              <option value="last-30-days">Last 30 days</option>
            </select>
          </div>
          <div className="field">
            <label>Visit statuses counted as assigned jobs</label>
            <div className="chips">
              {ALL_STATUSES.map((st) => (
                <label key={st} className="check small-check">
                  <input type="checkbox" disabled={ro} checked={s.assignedStatuses.includes(st)} onChange={(e) => up('assignedStatuses', e.target.checked ? [...s.assignedStatuses, st] : s.assignedStatuses.filter((x) => x !== st))} /> {st}
                </label>
              ))}
            </div>
            {fields.assignedStatuses && <p className="error">{fields.assignedStatuses}</p>}
          </div>
        </div>
        {!ro && (
          <div className="form-actions">
            <button type="button" className="btn" disabled={!!busy} onClick={() => void save()}>
              {busy === 'save' ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        )}
      </section>
    </>
  );
}
