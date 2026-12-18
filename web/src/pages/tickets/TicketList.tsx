/**
 * Work Orders list (also the Work Orders tab of a customer): status bar with counts, filters,
 * saved views, sortable / resizable / hideable columns, row selection with bulk assign,
 * Excel and PDF export, server-side paging. Phones get cards instead of a wide table.
 */
import { ArrowDown, ArrowUp, Columns3, Download, MoreHorizontal, Plus, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, formatDateTime, PRIORITY_BADGE, SLA_BADGE, STATUS_BADGE, type TicketCategoryRow, type TicketList as ListData, type TicketRow, type UserOption } from '../../api';
import { Can, useAuth, useCan, useField } from '../../App';
import { Logo, useBranding } from '../../branding';

const STATUSES = ['New', 'Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material', 'Resolved', 'Closed', 'Cancelled'];
const OPEN = STATUSES.slice(0, 6);
const FILTER_KEYS = ['q', 'status', 'priority', 'sla', 'agentId', 'coverage', 'categoryId', 'engineerId', 'from', 'to', 'overdue', 'customerId', 'sort', 'dir', 'pageSize'] as const;
const inr = (n: number | null | undefined) => (n == null ? '' : n.toLocaleString('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }));
const day = (d: string | null | undefined) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

type Col = { key: string; label: string; sort?: string; width: number; render: (t: TicketRow) => ReactNode; num?: boolean; always?: boolean; customerOnly?: boolean; defaultOff?: boolean };
const COLUMNS: Col[] = [
  { key: 'ticketNo', label: 'Work Order', sort: 'ticketNo', width: 140, always: true, render: (t) => <><Link to={`/tickets/${t.id}`} className="mono">{t.ticketNo}</Link><div className="muted small">{formatDateTime(t.createdAt)}</div></> },
  { key: 'customer', label: 'Customer', sort: 'customer', width: 180, customerOnly: true, render: (t) => <Link to={`/customers/${t.customerId}`}>{t.customerName}</Link> },
  { key: 'site', label: 'Site', sort: 'site', width: 150, render: (t) => <>{t.siteName}{t.siteCity && <div className="muted small">{t.siteCity}</div>}</> },
  { key: 'contact', label: 'Contact', width: 140, render: (t) => (t.contactName ? <>{t.contactName}{t.contactMobile && <div className="muted small">{t.contactMobile}</div>}</> : <span className="muted">—</span>) },
  { key: 'subject', label: 'Subject', sort: 'subject', width: 220, render: (t) => t.subject },
  { key: 'category', label: 'Category', sort: 'category', width: 130, render: (t) => t.categoryName },
  { key: 'priority', label: 'Priority', sort: 'priority', width: 84, render: (t) => <span className={PRIORITY_BADGE[t.priority] ?? 'badge'}>{t.priority}</span> },
  { key: 'coverage', label: 'Coverage', sort: 'coverage', width: 100, render: (t) => <span className={t.coverage === 'Chargeable' ? 'badge badge-amber' : 'badge badge-green'}>{t.coverage}</span> },
  { key: 'charge', label: 'Service charge', sort: 'serviceCharge', width: 120, num: true, render: (t) => (t.coverage === 'Chargeable' ? <>{inr(t.serviceCharge) || <span className="muted">—</span>}{t.chargeType && <div className="muted small">{t.chargeType}</div>}</> : <span className="muted">Free</span>) },
  { key: 'engineers', label: 'Engineer', width: 140, render: (t) => t.engineers || <span className="muted">—</span> },
  { key: 'scheduled', label: 'Visit date', sort: 'scheduled', width: 110, render: (t) => (t.scheduledDate ? day(t.scheduledDate) : <span className="muted">—</span>) },
  { key: 'status', label: 'Status', sort: 'status', width: 130, render: (t) => <span className={STATUS_BADGE[t.status] ?? 'badge'}>{t.status}</span> },
  { key: 'sla', label: 'SLA', sort: 'sla', width: 120, render: (t) => <><span className={SLA_BADGE[t.slaStatus] ?? 'badge'}>{t.slaStatus}</span>{(t.slaStatus === 'On track' || t.slaStatus === 'At risk') && <div className="muted small">due {formatDateTime(t.resolutionDueAt)}</div>}</> },
  { key: 'agent', label: 'Agent', sort: 'agent', width: 120, render: (t) => t.agentName || <span className="muted">—</span>, defaultOff: true },
  { key: 'updated', label: 'Last updated', sort: 'updated', width: 140, render: (t) => (t.updatedAt ? formatDateTime(t.updatedAt) : '') },
];

const store = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem(k);
      return v ? (JSON.parse(v) as T) : d;
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode: not remembered */
    }
  },
};

type View = { name: string; query: string };

export function TicketList({ customerId }: { customerId?: number }) {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const status = get('status') || 'open';
  const page = Number(get('page') || '1') || 1;
  const pageSize = Number(get('pageSize') || '25') || 25;

  const [data, setData] = useState<ListData | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [categories, setCategories] = useState<TicketCategoryRow[]>([]);
  const [engineers, setEngineers] = useState<{ id: number; engineerName: string }[]>([]);
  const [search, setSearch] = useState(get('q'));
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [printRows, setPrintRows] = useState<TicketRow[] | null>(null);

  const uid = user?.id ?? 0;
  const colKey = `hdp.wo.cols.${uid}`;
  const widthKey = `hdp.wo.widths.${uid}`;
  const viewsKey = `hdp.wo.views.${uid}`;
  const canExport = useCan('Ticket', 'export');
  const canPrint = useCan('Ticket', 'print');
  const seeCharge = useField('Ticket', 'serviceCharge');
  const allCols = COLUMNS.filter((c) => !(customerId && c.customerOnly) && (seeCharge || c.key !== 'charge'));
  const [hidden, setHidden] = useState<string[]>(() => store.get(colKey, COLUMNS.filter((c) => c.defaultOff).map((c) => c.key)));
  const [widths, setWidths] = useState<Record<string, number>>(() => store.get(widthKey, {}));
  const [views, setViews] = useState<View[]>(() => store.get(viewsKey, []));
  const cols = allCols.filter((c) => c.always || !hidden.includes(c.key));

  const apiQuery = useMemo(() => {
    const q = new URLSearchParams();
    for (const k of FILTER_KEYS) if (get(k)) q.set(k, get(k));
    q.set('status', status === 'all' ? '' : status);
    if (!q.get('status')) q.delete('status');
    if (customerId) q.set('customerId', String(customerId));
    return q;
  }, [params, customerId]); // eslint-disable-line react-hooks/exhaustive-deps
  const listUrl = `/tickets?${apiQuery}&page=${page}&pageSize=${pageSize}&withCounts=1`;

  const load = useCallback(
    (quiet = false) => {
      if (!quiet) setBusy(true);
      return api<ListData>('GET', listUrl)
        .then((d) => (setData(d), setError('')))
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load work orders.'))
        .finally(() => setBusy(false));
    },
    [listUrl],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => setSearch(get('q')), [params]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setSelected(new Set()), [listUrl]);
  useEffect(() => {
    api<UserOption[]>('GET', '/user-options').then(setUsers).catch(() => undefined);
    api<TicketCategoryRow[]>('GET', '/ticket-categories').then((r) => setCategories(r.filter((c) => !c.parentId))).catch(() => undefined);
    if (user?.perms.Engineer?.read) api<{ items: { id: number; engineerName: string }[] }>('GET', '/engineers?page=1').then((r) => setEngineers(r.items)).catch(() => undefined);
  }, [user]);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
    if (!('page' in changes)) next.delete('page');
    setParams(next);
  };
  const sortBy = (key: string) => {
    const cur = get('sort');
    const dir = get('dir') || 'desc';
    update(cur === key ? { sort: key, dir: dir === 'desc' ? 'asc' : 'desc' } : { sort: key, dir: key === 'customer' || key === 'site' || key === 'subject' || key === 'priority' ? 'asc' : 'desc' });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    update({ q: search.trim() });
  };
  const toggleCol = (k: string) => {
    const next = hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k];
    setHidden(next);
    store.set(colKey, next);
  };
  const setWidth = (k: string, w: number) => {
    const next = { ...widths, [k]: Math.max(60, Math.min(600, Math.round(w))) };
    setWidths(next);
    store.set(widthKey, next);
  };
  const saveView = () => {
    const name = window.prompt('Name this view (it keeps the current filters and sort):', '')?.trim();
    if (!name) return;
    const q = new URLSearchParams(params);
    q.delete('page');
    const next = [...views.filter((v) => v.name !== name), { name, query: q.toString() }].slice(-20);
    setViews(next);
    store.set(viewsKey, next);
  };
  const removeView = (name: string) => {
    const next = views.filter((v) => v.name !== name);
    setViews(next);
    store.set(viewsKey, next);
  };

  const exportHref = (ids?: number[]) => {
    const q = new URLSearchParams(apiQuery);
    if (ids?.length) q.set('ids', ids.join(','));
    return `/api/tickets/export.xlsx?${q}`;
  };
  const printPdf = async (ids?: number[]) => {
    setMsg(null);
    try {
      const q = new URLSearchParams(apiQuery);
      if (ids?.length) q.set('ids', ids.join(','));
      const r = await api<ListData>('GET', `/tickets?${q}&page=1&pageSize=200&print=1`);
      flushSync(() => setPrintRows(r.items));
      if (r.total > r.items.length) setMsg({ ok: true, text: `The PDF has the first ${r.items.length} of ${r.total}. Use Excel for all rows.` });
      window.print();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? err.message : 'Could not prepare the PDF.' });
    } finally {
      setPrintRows(null);
    }
  };
  const bulkAssign = async (agentId: string) => {
    if (!selected.size) return;
    try {
      const r = await api<{ updated: number; skipped: { ticketNo: string; reason: string }[] }>('POST', '/tickets/bulk-assign', { ids: [...selected], agentId: agentId ? Number(agentId) : null });
      setMsg({ ok: true, text: `${r.updated} work order${r.updated === 1 ? '' : 's'} assigned.${r.skipped.length ? ` Skipped: ${r.skipped.map((s) => `${s.ticketNo} (${s.reason})`).join(', ')}.` : ''}` });
      setSelected(new Set());
      void load(true);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? err.message : 'Could not assign.' });
    }
  };

  const counts = new Map((data?.counts ?? []).map((c) => [c.status, c.n]));
  const openCount = OPEN.reduce((n, s) => n + (counts.get(s) ?? 0), 0);
  const allCount = [...counts.values()].reduce((a, b) => a + b, 0);
  const pageIds = data?.items.map((t) => t.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const anyFilter = ['q', 'priority', 'sla', 'agentId', 'coverage', 'categoryId', 'engineerId', 'from', 'to', 'overdue', 'customerId'].some((k) => get(k));
  const canWrite = !!user?.perms.Ticket?.write;
  const newUrl = customerId ? `/tickets/new?customerId=${customerId}` : '/tickets/new';
  const first = data ? (data.page - 1) * data.pageSize + 1 : 0;
  const last = data ? Math.min(data.total, data.page * data.pageSize) : 0;

  return (
    <div className="wo">
      <div className={customerId ? 'section-head' : 'page-head'}>
        <div>
          {customerId ? <h2 className="section-title">Work Orders</h2> : <h1>Work Orders {data && <span className="count-pill">{data.total}</span>}</h1>}
          {!customerId && <p className="muted">Customer complaints and requests. Open ones first; click a column to sort.</p>}
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-secondary btn-small btn-ico" onClick={() => void load()} title="Refresh" aria-label="Refresh" disabled={busy}>
            <RefreshCw size={15} className={busy ? 'spin' : ''} />
          </button>
          {(canExport || canPrint) && (
            <Menu label={<><Download size={15} aria-hidden="true" /> Export</>}>
              {canExport && (
                <a href={exportHref()} download>
                  Excel (.xlsx) — all {data?.total ?? ''} matching
                </a>
              )}
              {canPrint && (
                <button type="button" onClick={() => void printPdf()}>
                  PDF (print) — up to 200 rows
                </button>
              )}
            </Menu>
          )}
          <Can doc="Ticket" action="create">
            <Link to={newUrl} className="btn btn-small btn-ico">
              <Plus size={15} aria-hidden="true" /> New work order
            </Link>
          </Can>
        </div>
      </div>

      <div className="status-bar" role="tablist" aria-label="Status">
        <StatusTab on={status === 'open'} label="Open" n={openCount} onClick={() => update({ status: '' })} />
        {STATUSES.map((s) => (
          <StatusTab key={s} on={status === s} label={s} n={counts.get(s) ?? 0} onClick={() => update({ status: s })} />
        ))}
        <StatusTab on={status === 'all'} label="All" n={allCount} onClick={() => update({ status: 'all' })} />
      </div>

      <form className="filters wo-filters" onSubmit={submit}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Work order no., subject, customer, site, caller, mobile" aria-label="Search work orders" className="wo-search" />
        <select value={get('priority')} onChange={(e) => update({ priority: e.target.value })} aria-label="Priority">
          <option value="">Any priority</option>
          {['P1', 'P2', 'P3', 'P4'].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <select value={get('sla')} onChange={(e) => update({ sla: e.target.value })} aria-label="SLA">
          <option value="">Any SLA</option>
          {['On track', 'At risk', 'Breached', 'Met'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={get('coverage')} onChange={(e) => update({ coverage: e.target.value })} aria-label="Coverage">
          <option value="">Any coverage</option>
          {['AMC', 'Warranty', 'Chargeable'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={get('categoryId')} onChange={(e) => update({ categoryId: e.target.value })} aria-label="Category">
          <option value="">Any category</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.categoryName}
            </option>
          ))}
        </select>
        {engineers.length > 0 && (
          <select value={get('engineerId')} onChange={(e) => update({ engineerId: e.target.value })} aria-label="Engineer">
            <option value="">Any engineer</option>
            {engineers.map((e) => (
              <option key={e.id} value={e.id}>
                {e.engineerName}
              </option>
            ))}
          </select>
        )}
        <select value={get('agentId')} onChange={(e) => update({ agentId: e.target.value })} aria-label="Agent">
          <option value="">Any agent</option>
          {user && <option value={user.id}>Mine</option>}
          {users
            .filter((u) => u.isActive && u.id !== user?.id)
            .map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName || u.username}
              </option>
            ))}
        </select>
        <label className="inline small">
          Logged <input type="date" value={get('from')} onChange={(e) => update({ from: e.target.value })} aria-label="Logged from" />
          – <input type="date" value={get('to')} onChange={(e) => update({ to: e.target.value })} aria-label="Logged to" />
        </label>
        <label className="inline small">
          <input type="checkbox" checked={!!get('overdue')} onChange={(e) => update({ overdue: e.target.checked ? '1' : '' })} /> Overdue
        </label>
        <button type="submit" className="btn btn-secondary btn-small">
          Search
        </button>
        {anyFilter && (
          <button type="button" className="link-btn small" onClick={() => setParams(new URLSearchParams(status === 'open' ? {} : { status }))}>
            Clear filters
          </button>
        )}
        <span className="spacer" />
        <Menu label={<><Save size={15} aria-hidden="true" /> Views</>} right>
          <button type="button" onClick={saveView}>
            Save current view…
          </button>
          {views.map((v) => (
            <span key={v.name} className="menu-row">
              <Link to={`?${v.query}`}>{v.name}</Link>
              <button type="button" className="icon-only" onClick={() => removeView(v.name)} aria-label={`Delete view ${v.name}`} title="Delete">
                <Trash2 size={14} />
              </button>
            </span>
          ))}
          {!views.length && <small className="muted menu-note">Saved views are kept on this computer.</small>}
        </Menu>
        <Menu label={<><Columns3 size={15} aria-hidden="true" /> Columns</>} right>
          {allCols
            .filter((c) => !c.always)
            .map((c) => (
              <label key={c.key} className="menu-check">
                <input type="checkbox" checked={!hidden.includes(c.key)} onChange={() => toggleCol(c.key)} /> {c.label}
              </label>
            ))}
          <button type="button" onClick={() => (setHidden([]), store.set(colKey, []), setWidths({}), store.set(widthKey, {}))}>
            Show all, reset widths
          </button>
        </Menu>
      </form>

      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {selected.size > 0 && (
        <div className="bulk-bar" role="region" aria-label="Selected work orders">
          <b>{selected.size} selected</b>
          {canWrite && (
            <label className="inline small">
              Assign to
              <select defaultValue="" onChange={(e) => e.target.value !== '' && void bulkAssign(e.target.value === 'none' ? '' : e.target.value)} aria-label="Assign selected to">
                <option value="" disabled>
                  choose…
                </option>
                <option value="none">Nobody (unassign)</option>
                {users
                  .filter((u) => u.isActive)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName || u.username}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {canExport && (
            <a className="btn btn-secondary btn-small" href={exportHref([...selected])} download>
              Excel
            </a>
          )}
          <button type="button" className="btn btn-secondary btn-small" hidden={!canPrint} onClick={() => void printPdf([...selected])}>
            PDF
          </button>
          <button type="button" className="link-btn small" onClick={() => setSelected(new Set())}>
            <X size={13} aria-hidden="true" /> Clear
          </button>
        </div>
      )}

      <div className="table-wrap wo-table-wrap">
        <table className="wo-table">
          <colgroup>
            <col style={{ width: 36 }} />
            {cols.map((c) => (
              <col key={c.key} style={{ width: widths[c.key] ?? c.width }} />
            ))}
            <col style={{ width: 48 }} />
          </colgroup>
          <thead>
            <tr>
              <th className="sel">
                <input type="checkbox" checked={allOnPage} onChange={() => setSelected(allOnPage ? new Set([...selected].filter((id) => !pageIds.includes(id))) : new Set([...selected, ...pageIds]))} aria-label="Select all on this page" />
              </th>
              {cols.map((c) => {
                const on = get('sort') === c.sort;
                return (
                  <th key={c.key} className={c.num ? 'num' : undefined} aria-sort={on ? (get('dir') === 'asc' ? 'ascending' : 'descending') : undefined}>
                    {c.sort ? (
                      <button type="button" className={`th-sort${on ? ' on' : ''}`} onClick={() => sortBy(c.sort!)}>
                        {c.label}
                        {on && (get('dir') === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                      </button>
                    ) : (
                      c.label
                    )}
                    <Resizer onResize={(dx, start) => setWidth(c.key, start + dx)} start={widths[c.key] ?? c.width} />
                  </th>
                );
              })}
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {!data && !error && (
              <tr>
                <td colSpan={cols.length + 2}>
                  <div className="sk sk-line" />
                  <div className="sk sk-line" />
                  <div className="sk sk-line" />
                </td>
              </tr>
            )}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={cols.length + 2} className="empty">
                  No work orders match. {anyFilter && 'Try clearing the filters.'}
                </td>
              </tr>
            )}
            {data?.items.map((t) => (
              <tr key={t.id} className={selected.has(t.id) ? 'row-selected' : undefined}>
                <td className="sel">
                  <input type="checkbox" checked={selected.has(t.id)} onChange={() => setSelected((s) => (s.has(t.id) ? (s.delete(t.id), new Set(s)) : new Set(s).add(t.id)))} aria-label={`Select ${t.ticketNo}`} />
                </td>
                {cols.map((c) => (
                  <td key={c.key} className={c.num ? 'num' : undefined}>
                    {c.render(t)}
                  </td>
                ))}
                <td>
                  <RowMenu t={t} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Phones: cards */}
      <div className="wo-cards">
        {data?.items.map((t) => (
          <Link key={t.id} to={`/tickets/${t.id}`} className="card wo-card">
            <div className="wo-card-top">
              <span className="mono">{t.ticketNo}</span>
              <span className={PRIORITY_BADGE[t.priority] ?? 'badge'}>{t.priority}</span>
              <span className={STATUS_BADGE[t.status] ?? 'badge'}>{t.status}</span>
            </div>
            <b>{t.subject}</b>
            <span className="small muted">
              {!customerId && `${t.customerName} · `}
              {t.siteName}
            </span>
            <span className="small">
              <span className={SLA_BADGE[t.slaStatus] ?? 'badge'}>{t.slaStatus}</span> {t.engineers && `· ${t.engineers}`} {t.scheduledDate && `· visit ${day(t.scheduledDate)}`}
            </span>
          </Link>
        ))}
      </div>

      {data && data.total > 0 && (
        <div className="pager">
          <span className="small muted">
            {first}–{last} of {data.total}
          </span>
          <select value={pageSize} onChange={(e) => update({ pageSize: e.target.value === '25' ? '' : e.target.value })} aria-label="Rows per page">
            {[25, 50, 100, 200].map((n) => (
              <option key={n} value={n}>
                {n} per page
              </option>
            ))}
          </select>
          <button type="button" className="btn btn-secondary btn-small" disabled={data.page <= 1} onClick={() => update({ page: String(data.page - 1) })}>
            ‹ Previous
          </button>
          <span className="small">
            Page {data.page} of {data.pages}
          </span>
          <button type="button" className="btn btn-secondary btn-small" disabled={data.page >= data.pages} onClick={() => update({ page: String(data.page + 1) })}>
            Next ›
          </button>
        </div>
      )}

      {printRows && <PrintSheet rows={printRows} cols={cols} filters={describe(params)} />}
    </div>
  );
}

function describe(p: URLSearchParams) {
  const parts: string[] = [];
  const s = p.get('status');
  parts.push(s === 'all' ? 'All statuses' : s || 'Open');
  for (const [k, label] of [['priority', ''], ['sla', 'SLA '], ['coverage', ''], ['from', 'from '], ['to', 'to '], ['q', 'search ']] as const) if (p.get(k)) parts.push(`${label}${p.get(k)}`);
  if (p.get('overdue')) parts.push('overdue');
  return parts.join(' · ');
}

function StatusTab({ on, label, n, onClick }: { on: boolean; label: string; n: number; onClick: () => void }) {
  return (
    <button type="button" role="tab" aria-selected={on} className={`status-tab${on ? ' on' : ''}`} onClick={onClick}>
      {label} <span className="count">{n}</span>
    </button>
  );
}

function Menu({ label, children, right }: { label: ReactNode; children: ReactNode; right?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onClick = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);
  return (
    <div className="qcreate" ref={box}>
      <button type="button" className="btn btn-secondary btn-small btn-ico" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">
        {label}
      </button>
      {open && (
        <div className={`menu-panel${right ? ' right' : ''}`} role="menu" onClick={(e) => (e.target as HTMLElement).closest('a,button:not(.icon-only)') && setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

function RowMenu({ t }: { t: TicketRow }) {
  const { user } = useAuth();
  const closed = ['Resolved', 'Closed', 'Cancelled'].includes(t.status);
  return (
    <Menu label={<MoreHorizontal size={16} aria-label="Actions" />} right>
      <Link to={`/tickets/${t.id}`}>Open</Link>
      {!closed && user?.perms.Ticket?.write && <Link to={`/tickets/${t.id}/edit`}>Edit</Link>}
      {!closed && user?.perms['Service Call']?.create && <Link to={`/tickets/${t.id}/assign`}>Assign engineer</Link>}
      {!closed && user?.perms['Service Call']?.create && <Link to={`/calls/new?ticketId=${t.id}`}>Plan a visit</Link>}
      <Link to={`/customers/${t.customerId}`}>Customer</Link>
    </Menu>
  );
}

/** Drag the right edge of a column heading to change its width (remembered). */
function Resizer({ start, onResize }: { start: number; onResize: (dx: number, start: number) => void }) {
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = start;
    const move = (ev: PointerEvent) => onResize(ev.clientX - x0, w0);
    const up = () => (window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up));
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return <span className="col-resize" onPointerDown={down} aria-hidden="true" />;
}

/** Printable sheet (browser's "Save as PDF"): logo, company, filters, the visible columns. */
function PrintSheet({ rows, cols, filters }: { rows: TicketRow[]; cols: Col[]; filters: string }) {
  const { branding } = useBranding();
  return (
    <div className="print-sheet">
      <div className="print-head">
        <Logo height={34} showName={false} />
        <div>
          <b>{branding.companyName}</b>
          <div>
            Work Orders · {rows.length} · {filters} · printed {new Date().toLocaleString('en-IN')}
          </div>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} className={c.num ? 'num' : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.id}>
              {cols.map((c) => (
                <td key={c.key} className={c.num ? 'num' : undefined}>
                  {c.render(t)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
