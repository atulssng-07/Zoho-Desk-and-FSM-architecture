/** Projects (from ERPNext): list with work order counts and sync; Project 360° Dashboard with analysis tables. */
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { RefreshCw } from 'lucide-react';
import { api, ApiError, formatDateTime } from '../../api';
import { Dash360View, type Dash } from '../../components/Dash360';

type Row = {
  id: number; name: string; projectName: string; status: string; customerId: number | null; customerName: string | null; customerErpnextId: string;
  expectedStart: string | null; expectedEnd: string | null; percentComplete: number | null;
  workOrders: number; completed: number; pending: number; visits: number; lastActivity: string | null;
};
type Sync = { status: string; startedAt: string; finishedAt: string | null; created: number; updated: number; failed: number; message: string; trigger?: string };
type ListResp = { items: Row[]; total: number; page: number; pageSize: number; statuses: { status: string; n: number }[]; sync: Sync | null; canSync: boolean; canReport: boolean };

const fmt = (d: string | null | undefined) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const TONE: Record<string, string> = { Open: 'green', Completed: 'grey', Cancelled: 'red' };
const KEYS = ['q', 'status', 'customerId', 'sort', 'page', 'withWork'];

export function ProjectList() {
  const [sp, setSp] = useSearchParams();
  const [data, setData] = useState<ListResp | null>(null);
  const [q, setQ] = useState(sp.get('q') ?? '');
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const query = KEYS.filter((k) => sp.get(k)).map((k) => `${k}=${encodeURIComponent(sp.get(k)!)}`).join('&');
  const load = () =>
    api<ListResp>('GET', `/projects?${query}`)
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load projects.'));
  useEffect(() => {
    void load();
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(sp);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== 'page') p.delete('page');
    setSp(p);
  };
  const sync = async () => {
    setSyncing(true);
    setNote(null);
    try {
      const r = await api<Sync>('POST', '/projects/sync');
      setNote(r.status === 'success' ? { ok: true, text: `Synced from ERPNext: ${r.created} new, ${r.updated} updated${r.failed ? `, ${r.failed} failed` : ''}.` } : { ok: false, text: `Sync failed: ${r.message || 'see ERPNext Sync log'}` });
      await load();
    } catch (e) {
      setNote({ ok: false, text: e instanceof ApiError ? e.message : 'Could not reach the server.' });
    } finally {
      setSyncing(false);
    }
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="projects">
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="muted">ERPNext projects with the work orders logged under them.</p>
        </div>
      </div>
      <div className="proj-sync card">
        <div>
          <b>ERPNext sync</b>
          {data?.sync ? (
            <span className={`small ${data.sync.status === 'success' ? 'muted' : 'text-error'}`}>
              {' '}· last {data.sync.status === 'running' ? 'started' : 'run'} {formatDateTime(data.sync.finishedAt ?? data.sync.startedAt)} · {data.sync.status}
              {data.sync.status !== 'running' && ` · ${data.sync.created} new, ${data.sync.updated} updated${data.sync.failed ? `, ${data.sync.failed} failed` : ''}`}
            </span>
          ) : (
            <span className="small muted"> · not synced yet</span>
          )}
          <div className="small muted">Projects are read from ERPNext (same connection as customers); nothing is written back. They also sync with the scheduled ERPNext sync.</div>
        </div>
        {data?.canSync && (
          <button type="button" className="btn btn-small" disabled={syncing} onClick={() => void sync()}>
            <RefreshCw size={14} className={syncing ? 'spin' : undefined} /> {syncing ? 'Syncing…' : 'Sync Projects'}
          </button>
        )}
      </div>
      {note && <div className={`alert ${note.ok ? 'alert-success' : 'alert-error'}`}>{note.text}</div>}

      <form
        className="list-filters proj-filters"
        onSubmit={(e) => {
          e.preventDefault();
          set('q', q.trim());
        }}
      >
        <input type="search" placeholder="Search project name, ID or customer" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search projects" />
        <select value={sp.get('status') ?? ''} onChange={(e) => set('status', e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {data?.statuses.map((s) => (
            <option key={s.status} value={s.status}>
              {s.status || '(none)'} ({s.n})
            </option>
          ))}
        </select>
        <select value={sp.get('sort') ?? 'activity'} onChange={(e) => set('sort', e.target.value === 'activity' ? '' : e.target.value)} aria-label="Sort">
          <option value="activity">Latest service activity</option>
          <option value="workorders">Most work orders</option>
          <option value="name">Project name</option>
          <option value="start">Start date (newest)</option>
          <option value="end">End date (soonest)</option>
        </select>
        <label className="inline small">
          <input type="checkbox" checked={sp.get('withWork') === '1'} onChange={(e) => set('withWork', e.target.checked ? '1' : '')} /> With work orders only
        </label>
        <button type="submit" className="btn btn-secondary btn-small">
          Search
        </button>
        {(sp.get('customerId') || query) && (
          <button
            type="button"
            className="link-btn small"
            onClick={() => {
              setQ('');
              setSp(new URLSearchParams());
            }}
          >
            Reset
          </button>
        )}
      </form>

      {error && <div className="alert alert-error">{error}</div>}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Project</th>
              <th>Customer</th>
              <th>Status</th>
              <th>Start → End</th>
              <th className="num">Work orders</th>
              <th className="num">Completed</th>
              <th className="num">Pending</th>
              <th className="num">Visits</th>
              <th>Last service activity</th>
            </tr>
          </thead>
          <tbody>
            {!data && (
              <tr>
                <td colSpan={9} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {data && !data.items.length && (
              <tr>
                <td colSpan={9} className="empty">
                  {data.sync ? 'No project matches.' : 'No projects yet. Click Sync Projects to read them from ERPNext.'}
                </td>
              </tr>
            )}
            {data?.items.map((p) => (
              <tr key={p.id}>
                <td>
                  {data.canReport ? <Link to={`/projects/${p.id}`}>{p.projectName}</Link> : p.projectName}
                  <div className="muted small mono">{p.name}</div>
                </td>
                <td>{p.customerId ? <Link to={`/customers/${p.customerId}/dashboard`}>{p.customerName}</Link> : <span className="muted">{p.customerErpnextId || '—'}</span>}</td>
                <td>
                  <span className={`badge badge-${TONE[p.status] ?? 'amber'}`}>{p.status || '—'}</span>
                  {p.percentComplete !== null && <div className="muted small">{p.percentComplete}%</div>}
                </td>
                <td className="small">
                  {fmt(p.expectedStart)} → {fmt(p.expectedEnd)}
                </td>
                <td className="num">{p.workOrders ? <Link to={`/tickets?projectId=${encodeURIComponent(p.name)}&status=all`}>{p.workOrders}</Link> : 0}</td>
                <td className="num">{p.completed}</td>
                <td className="num">{p.pending}</td>
                <td className="num">{p.visits}</td>
                <td className="small">{p.lastActivity ? formatDateTime(p.lastActivity) : <span className="muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="pager">
          <button type="button" className="btn btn-small btn-secondary" disabled={(data?.page ?? 1) <= 1} onClick={() => set('page', String((data?.page ?? 1) - 1))}>
            ← Previous
          </button>
          <span className="small muted">
            Page {data?.page} of {pages} · {data?.total} projects
          </span>
          <button type="button" className="btn btn-small btn-secondary" disabled={(data?.page ?? 1) >= pages} onClick={() => set('page', String((data?.page ?? 1) + 1))}>
            Next →
          </button>
        </div>
      )}
    </div>
  );
}

// ---- Project 360° ----

function Overview({ d }: { d: Dash }) {
  const p = d.project as Record<string, string | number | null> | undefined;
  if (!p) return null;
  const facts: [string, React.ReactNode][] = [
    ['ERPNext ID', <span className="mono">{p.name}</span>],
    ['Customer', p.customerId ? <Link to={`/customers/${p.customerId}/dashboard`}>{String(p.customerErpnextId || 'Customer')}</Link> : p.customerErpnextId || 'Not linked in ERPNext'],
    ['Status', `${p.status || '—'}${p.percentComplete !== null && p.percentComplete !== undefined ? ` · ${p.percentComplete}% complete` : ''}`],
    ['Expected', `${fmt(p.expectedStart as string)} → ${fmt(p.expectedEnd as string)}`],
    ...(p.actualStart ? [['Actual', `${fmt(p.actualStart as string)} → ${fmt(p.actualEnd as string)}`] as [string, string]] : []),
    ...(p.projectType ? [['Type', p.projectType] as [string, string]] : []),
    ...(p.priority ? [['Priority', p.priority] as [string, string]] : []),
    ...(p.salesOrder ? [['Sales Order', <span className="mono">{p.salesOrder}</span>] as [string, React.ReactNode]] : []),
    ...(p.company ? [['Company', p.company] as [string, string]] : []),
    ['Project manager', <span className="muted">Not recorded in ERPNext Project</span>],
  ];
  return (
    <section className="d360-section">
      <h2 className="d360-h">Project overview</h2>
      <div className="card proj-overview">
        <dl className="kv">
          {facts.map(([k, v]) => (
            <div key={k} className="kv-pair">
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {p.notes && <p className="proj-notes">{String(p.notes)}</p>}
        <p className="muted small">Last synced from ERPNext {p.lastSyncedAt ? formatDateTime(String(p.lastSyncedAt)) : '—'}</p>
      </div>
    </section>
  );
}

type Cell = string | number | null | string[];
const hrs = (v: Cell) => (v === null || v === undefined ? '—' : Number(v) >= 72 ? `${Math.round((Number(v) / 24) * 10) / 10} d` : `${v} h`);

function useSection(projectId: string, section: string, filterQuery: string, page = 1) {
  const [data, setData] = useState<{ rows: Record<string, Cell>[]; total?: number; pageSize?: number; serials?: Record<string, Cell>[] } | null>(null);
  useEffect(() => {
    setData(null);
    api<{ rows: Record<string, Cell>[]; total?: number; pageSize?: number; serials?: Record<string, Cell>[] }>('GET', `/projects/${projectId}/analysis?section=${section}&page=${page}&${filterQuery}`)
      .then(setData)
      .catch(() => setData({ rows: [] }));
  }, [projectId, section, filterQuery, page]);
  return data;
}

function Table({ id, title, note, head, rows, empty }: { id: string; title: string; note?: string; head: string[]; rows: React.ReactNode[][] | null; empty: string }) {
  return (
    <section className="d360-section" id={id}>
      <div className="d360-section-head">
        <h2 className="d360-h">{title}</h2>
        {note && <span className="small muted">{note}</span>}
      </div>
      <div className="table-wrap card proj-table">
        <table className="table compact">
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!rows && (
              <tr>
                <td colSpan={head.length} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {rows && !rows.length && (
              <tr>
                <td colSpan={head.length} className="empty">
                  {empty}
                </td>
              </tr>
            )}
            {rows?.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Analysis({ projectId, projectName, filterQuery }: { projectId: string; projectName: string; filterQuery: string }) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [filterQuery]);
  const wo = useSection(projectId, 'workorders', filterQuery, page);
  const cust = useSection(projectId, 'customers', filterQuery);
  const eng = useSection(projectId, 'engineers', filterQuery);
  const cat = useSection(projectId, 'categories', filterQuery);
  const ast = useSection(projectId, 'assets', filterQuery);
  const pid = encodeURIComponent(projectName);
  const pages = wo?.total && wo.pageSize ? Math.ceil(wo.total / wo.pageSize) : 1;
  const note = 'Work orders logged in the chosen date range';
  return (
    <>
      <Table
        id="project-workorders"
        title={`Project work orders${wo?.total !== undefined ? ` (${wo.total})` : ''}`}
        note={note}
        head={['Work Order', 'Created', 'Customer', 'Site', 'Floor', 'Category', 'Sub-category', 'Asset', 'Serial No', 'Engineer', 'Status', 'Service Report', 'Completed', 'Resolution']}
        rows={
          wo?.rows.map((r) => [
            <Link to={`/tickets/${r.id}`} className="mono">{r.ticketNo}</Link>,
            formatDateTime(String(r.createdAt)),
            <Link to={`/customers/${r.customerId}/dashboard`}>{r.customer}</Link>,
            r.site,
            r.floor ?? '—',
            r.category,
            r.subcategory,
            r.assets ?? '—',
            r.serialNo || '—',
            r.engineers ?? <span className="muted">—</span>,
            <span className="badge">{r.status}</span>,
            r.reportStatus ?? '—',
            r.completedAt ? formatDateTime(String(r.completedAt)) : '—',
            hrs(r.resolutionHours),
          ]) ?? null
        }
        empty="No work orders under this project in this period."
      />
      {pages > 1 && (
        <div className="pager">
          <button type="button" className="btn btn-small btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ← Previous
          </button>
          <span className="small muted">
            Page {page} of {pages}
          </span>
          <button type="button" className="btn btn-small btn-secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next →
          </button>
        </div>
      )}
      <Table
        id="project-customers"
        title="Customer-wise"
        note={note}
        head={['Customer', 'Work orders', 'Completed', 'Pending', 'Visits', 'Assets', 'Repeat complaints', 'Avg resolution', 'Rating']}
        rows={
          cust?.rows.map((r) => [
            <Link to={`/customers/${r.id}/dashboard`}>{r.name}</Link>,
            <Link to={`/tickets?projectId=${pid}&customerId=${r.id}&status=all`}>{r.workOrders}</Link>,
            r.completed,
            r.pending,
            r.visits,
            r.assets,
            r.repeats,
            hrs(r.avgResolutionHours),
            r.rating ? `${r.rating} ★` : '—',
          ]) ?? null
        }
        empty="No customers in this period."
      />
      <Table
        id="project-engineers"
        title="Engineer-wise performance"
        note="Assigned = on a visit of the work order · Completed = on a completed visit of a resolved work order"
        head={['Engineer', 'Assigned', 'Completed', 'Pending', 'In progress', 'Visits', 'Reports', 'Avg resolution', 'Repeat visits', 'Previously assigned', 'Rating']}
        rows={
          eng?.rows.map((r) => [
            <Link to={`/tickets?projectId=${pid}&engineerId=${r.id}&status=all`}>{r.name}</Link>,
            r.assigned,
            r.completed,
            r.pending,
            r.inProgress,
            r.visits,
            r.reports,
            hrs(r.avgResolutionHours),
            r.repeatVisits,
            r.previouslyAssigned,
            r.rating ? `${r.rating} ★` : '—',
          ]) ?? null
        }
        empty="No engineer has worked on this project in this period."
      />
      <Table
        id="project-categories"
        title="Category-wise"
        note={note}
        head={['Category', 'Sub-category', 'Work orders', 'Completed', 'Pending', 'Avg resolution']}
        rows={
          cat?.rows.map((r) => [
            r.category,
            <Link to={`/tickets?projectId=${pid}&categoryId=${r.subcategoryId}&status=all`}>{r.subcategory}</Link>,
            r.workOrders,
            r.completed,
            r.pending,
            hrs(r.avgResolutionHours),
          ]) ?? null
        }
        empty="No work orders in this period."
      />
      <Table
        id="project-assets"
        title="Asset-wise"
        note="Equipment linked to the project's work orders — frequent ones first"
        head={['Asset', 'Item code', 'Serial No', 'Customer', 'Site', 'Work orders', 'Service dates', 'Last service', 'Warranty', 'AMC']}
        rows={
          ast
            ? [
                ...ast.rows.map((r) => [
                  <Link to={`/customers/${r.customerId}/assets/${r.id}/edit`}>{r.name}</Link>,
                  r.itemCode || '—',
                  r.serialNo || '—',
                  r.customer,
                  r.site ?? '—',
                  <b>{r.workOrders}</b>,
                  <span className="small">{(r.serviceDates as string[] | null)?.map((x) => fmt(x)).join(', ')}</span>,
                  r.lastService ? formatDateTime(String(r.lastService)) : '—',
                  <span className={`badge badge-${r.warranty === 'Under warranty' ? 'green' : r.warranty === 'Expired' ? 'red' : 'grey'}`}>{r.warranty}</span>,
                  <span className={`badge badge-${r.amc === 'AMC active' ? 'green' : 'grey'}`}>{r.amc}</span>,
                ]),
                ...(ast.serials ?? []).map((r) => [
                  <span className="muted">Serial only</span>,
                  '—',
                  <Link to={`/serials/${encodeURIComponent(String(r.serialNo))}`} className="mono">{r.serialNo}</Link>,
                  r.customer,
                  '—',
                  <b>{r.workOrders}</b>,
                  '',
                  r.lastService ? formatDateTime(String(r.lastService)) : '—',
                  '—',
                  '—',
                ]),
              ]
            : null
        }
        empty="No assets or serial numbers on this project's work orders."
      />
    </>
  );
}

export function ProjectDashboard() {
  const { projectId = '' } = useParams();
  const [name, setName] = useState('');
  return (
    <Dash360View
      endpoint={`/projects/${projectId}/dashboard`}
      title="Project 360° Dashboard"
      intro={(d) => {
        if (d.header.code !== name) setTimeout(() => setName(d.header.code), 0);
        return <Overview d={d} />;
      }}
    >
      {(fq) => (name ? <Analysis projectId={projectId} projectName={name} filterQuery={fq} /> : null)}
    </Dash360View>
  );
}
