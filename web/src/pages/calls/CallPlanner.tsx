/** Call Planner: List, Day timeline, Week by engineer (dispatch), Month, Kanban, Map, Reschedules. */
import { useMoreFilters } from '../../components/MoreFilters';
import { useCallback, useEffect, useMemo, useState, type DragEvent, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  addDays,
  api,
  ApiError,
  CALL_STATUS_BADGE,
  formatMoney,
  getMeta,
  getZones,
  PRIORITY_BADGE,
  SLA_BADGE,
  shortDay,
  todayIST,
  weekday,
  type BoardData,
  type CallList,
  type CallRow,
  type Meta,
  type Zone,
} from '../../api';
import { Can, useCan } from '../../App';
import { SlidersHorizontal } from 'lucide-react';
import { DateRange, ListEmpty, Menu } from '../../components/ListControls';
import { DayView, HistoryView, MapDayView, useScheduler } from './PlannerViews';

const VIEWS = [
  ['list', 'List'],
  ['day', 'Day'],
  ['board', 'Week · by engineer'],
  ['calendar', 'Month'],
  ['kanban', 'Kanban'],
  ['map', 'Map'],
  ['history', 'Reschedules'],
] as const;

export function CallPlanner() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') ?? 'list';
  const [meta, setMeta] = useState<Meta | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [engineers, setEngineers] = useState<{ id: number; engineerName: string }[]>([]);
  const [overdue, setOverdue] = useState(0);

  useEffect(() => {
    api<CallList>('GET', '/calls?overdue=1&status=all&pageSize=10').then((r) => setOverdue(r.total)).catch(() => undefined);
    getMeta().then(setMeta).catch(() => undefined);
    getZones().then(setZones).catch(() => undefined);
    api<{ items: { id: number; engineerName: string }[] }>('GET', '/engineers?page=1').then((r) => setEngineers(r.items)).catch(() => undefined);
  }, []);

  const setView = (v: string) => {
    const next = new URLSearchParams(params);
    next.set('view', v);
    setParams(next);
  };

  return (
    <>
      <div className="wo planner-head">
        <div className="planner-toolbar">
          <nav className="tabs planner-views" aria-label="Views">
            {VIEWS.map(([k, label]) => (
              <a key={k} aria-current={view === k ? 'page' : undefined} href={`?${new URLSearchParams({ ...Object.fromEntries(params), view: k })}`} className={view === k ? 'active' : ''} onClick={(e) => { e.preventDefault(); setView(k); }}>
                {label}
              </a>
            ))}
          </nav>
          <div className="wo-head-actions">
            <Can doc="Rate Card" action="read">
              <Link to="/rate-card" className="btn btn-secondary btn-small btn-ico">
                Rate Card
              </Link>
            </Can>
            <Can doc="Service Call" action="create">
              <Link to="/calls/new" className="btn btn-small btn-ico">
                + New Service Call
              </Link>
            </Can>
          </div>
        </div>
        {overdue > 0 && view !== 'list' && (
          <div className="alert alert-error overdue-alert">
            ⚠ {overdue} visit{overdue === 1 ? ' is' : 's are'} past {overdue === 1 ? 'its' : 'their'} date and not done.{' '}
            <Link to="/planner?view=list&overdue=1&status=all">Show {overdue === 1 ? 'it' : 'them'}</Link>
          </div>
        )}
      </div>
      {view === 'list' && <ListView meta={meta} zones={zones} engineers={engineers} />}
      {view === 'board' && <BoardView zones={zones} />}
      {view === 'calendar' && <CalendarView />}
      {view === 'kanban' && <KanbanView />}
      {view === 'day' && <DayView zones={zones} />}
      {view === 'map' && <MapDayView />}
      {view === 'history' && <HistoryView />}
    </>
  );
}

// ---- Shared bits --------------------------------------------------------------------

const team = (c: CallRow) => (c.engineers.length ? c.engineers.map((e) => (e.isLead ? e.name : `+${e.name}`)).join(' ') : '—');
const when = (c: CallRow) => (c.scheduledDate ? `${shortDay(c.scheduledDate)}${c.slotStart ? ` ${c.slotStart}–${c.slotEnd}` : ''}` : 'Not scheduled');

function CallCard({ c, draggable, onDragStart }: { c: CallRow; draggable?: boolean; onDragStart?: (e: DragEvent) => void }) {
  return (
    <div className={`call-card p-${c.priority}`} draggable={draggable} onDragStart={onDragStart}>
      <div className="call-card-head">
        <Link to={`/calls/${c.id}`} className="mono">
          {c.callNo}
        </Link>
        <span className={PRIORITY_BADGE[c.priority] ?? 'badge'}>{c.priority}</span>
      </div>
      <div className="call-card-subject">{c.subject}</div>
      <div className="muted small">
        {c.customerName} · {c.siteName}
      </div>
      <div className="muted small">
        {c.slotStart ? `${c.slotStart}–${c.slotEnd}` : c.scheduledDate ? 'Whole day' : c.categoryName} · {c.coverage}
        {c.approvalStatus === 'Pending' && <span className="badge badge-amber" style={{ marginLeft: 4 }}>Approval</span>}
      </div>
    </div>
  );
}

// ---- List view ----------------------------------------------------------------------

const advancedKeys = ['callType', 'coverage', 'zoneId', 'material', 'approval', 'unscheduled'];

function ListView({ meta, zones, engineers }: { meta: Meta | null; zones: Zone[]; engineers: { id: number; engineerName: string }[] }) {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const [data, setData] = useState<CallList | null>(null);
  const [search, setSearch] = useState(get('q'));
  const [error, setError] = useState('');
  const keys = ['q', 'status', 'callType', 'priority', 'coverage', 'engineerId', 'zoneId', 'material', 'approval', 'from', 'to', 'unscheduled', 'invoice', 'completedOn', 'overdue', 'customerId', 'page'];
  const query = keys.map((k) => `${k}=${encodeURIComponent(get(k))}`).join('&');

  const [draft, setDraft] = useState<Record<string, string>>({});
  const [onlyClosed, setOnlyClosed] = useState(false);
  const activeCount = advancedKeys.filter(key => get(key)).length;
  const explicit = keys.some(key => key !== 'status' && get(key));
  const status = get('status') || 'open';
  const searchParam = get('q');
  useEffect(() => setSearch(searchParam), [searchParam]);
  const reset = (all = false) => {
    setSearch('');
    setParams(all ? { view: 'list', status: 'all' } : { view: 'list' });
  };

  useEffect(() => {
    let current = true;
    setData(null);
    setError('');
    const q = new URLSearchParams();
    for (const k of keys) if (get(k)) q.set(k, get(k));
    if (!get('status')) q.set('status', 'open');
    if (get('status') === 'all') q.delete('status');
    api<CallList>('GET', `/calls?${q}`)
      .then(result => {
        if (!current) return;
        setData(result);
        setOnlyClosed(false);
        // A default Open list can be empty even when completed calls exist.
        if (!result.total && !explicit && status === 'open') {
          api<CallList>('GET', '/calls?pageSize=10')
            .then(probe => { if (current) setOnlyClosed(probe.total > 0); })
            .catch(() => { /* Keep the Open result if the optional probe fails. */ });
        }
      })
      .catch(e => { if (current) setError(e instanceof ApiError ? e.message : 'Could not load calls.'); });
    return () => { current = false; };
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    update({ q: search.trim() });
  };
  const more = useMoreFilters(['priority', 'engineerId', 'from', 'to'].filter((k) => get(k)).length, 'Engineer & date');
  const select = (key: string, label: string, options: (string | [string, string])[], extra = '') => {
    const advanced = advancedKeys.includes(key);
    return (
      <label className={`wo-filter-group${extra}`}>
        <span className="wo-filter-label">{label}</span>
        <select value={advanced ? draft[key] ?? '' : get(key)} aria-label={label} onChange={e => {
          const value = e.target.value;
          if (advanced) setDraft(prev => ({ ...prev, [key]: value }));
          else update({ [key]: value });
        }}>
          <option value="">Any {label.toLowerCase()}</option>
          {options.map(o => Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o}>{o}</option>)}
        </select>
      </label>
    );
  };

  return (
    <div className="wo service-list">
      <form className={`wo-toolbar planner-filters${more.moreClass}`} onSubmit={submit}>
        <label className="wo-filter-group wo-filter-search">
          <span className="wo-filter-label">Search</span>
          <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search call, work order, customer or site..." aria-label="Search calls" />
        </label>
        <label className="wo-filter-group">
          <span className="wo-filter-label">Call status</span>
          <select value={status} onChange={e => update({ status: e.target.value === 'open' ? '' : e.target.value })} aria-label="Call status">
            <option value="open">Open calls</option>
            <option value="closed">Completed / cancelled</option>
            <option value="all">All calls</option>
            {(meta?.callStatuses ?? []).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        {more.toggle}
        {select('priority', 'Priority', ['P1', 'P2', 'P3', 'P4'], ' wo-filter-more')}
        {select('engineerId', 'Engineer', engineers.map(e => [String(e.id), e.engineerName]), ' wo-filter-more')}
        <div className="wo-filter-group wo-filter-date wo-filter-more">
          <span className="wo-filter-label">Scheduled date</span>
          <DateRange from={get('from')} to={get('to')} apply={update} />
        </div>
        <button type="submit" className="btn btn-secondary btn-small">Search</button>
        <div className="planner-tools">
          <Menu right dialog="More Filters" onOpen={() => setDraft(Object.fromEntries(advancedKeys.map(k => [k, get(k)])))}
            label={<><SlidersHorizontal size={14} />More Filters{activeCount > 0 && ` (${activeCount})`}</>}>
            {select('callType', 'Call type', meta?.optionsAll.callTypes ?? [])}
            {select('coverage', 'Coverage', ['Warranty', 'AMC', 'Chargeable'])}
            {select('zoneId', 'Zone', zones.map(z => [String(z.id), z.name]))}
            {select('material', 'Material status', meta?.materialStatuses ?? [])}
            {select('approval', 'Approval status', ['Pending', 'Approved', 'Rejected', 'Not needed'])}
            <label className="inline small">
              <input type="checkbox" checked={!!draft.unscheduled} onChange={e => setDraft({ ...draft, unscheduled: e.target.checked ? '1' : '' })} /> Not scheduled
            </label>
            <button type="button" onClick={() => update(draft)}>Apply</button>
            <button type="button" onClick={() => update(Object.fromEntries(advancedKeys.map(k => [k, ''])))}>Clear</button>
          </Menu>
          <button type="button" className="link-btn small list-reset" onClick={() => reset()}>Reset</button>
        </div>
      </form>
      {(['invoice', 'completedOn', 'overdue', 'customerId'] as const).some((k) => get(k)) && (
        <p className="filter-chips small">
          Filtered:{' '}
          {(['invoice', 'completedOn', 'overdue', 'customerId'] as const)
            .filter((k) => get(k))
            .map((k) => (
              <span key={k} className="chip">
                {{ invoice: `Invoice: ${get(k)}`, completedOn: `Completed on ${get(k)}`, overdue: 'Overdue (visit date passed)', customerId: `Customer #${get(k)}` }[k]}
                <button type="button" onClick={() => update({ [k]: '' })} aria-label={`Remove ${k} filter`}>
                  ×
                </button>
              </span>
            ))}
        </p>
      )}

      {error ? <div role="alert" className="alert alert-error">{error}</div> : !data ? (
        <div role="status" className="muted">Loading…</div>
      ) : !data.items.length ? (
        <ListEmpty filtered={explicit || onlyClosed || !['open', 'all'].includes(status)} clear={() => reset(true)} />
      ) : (
        <div className="table-wrap list-scroll" role="region" aria-label="Service calls" tabIndex={0}>
          <table className="planner-table">
            <thead>
              <tr>
                <th>Call</th>
                <th>Customer / Site</th>
                <th>Contact</th>
                <th>Type · Category</th>
                <th>Subject</th>
                <th>Priority</th>
                <th>Coverage · Charge</th>
                <th>Engineer</th>
                <th>Scheduled</th>
                <th>Status</th>
                <th>SLA</th>
                <th>Material</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id}>
                  <td className="mono">
                    <Link to={`/calls/${c.id}`}>{c.callNo}</Link>
                    {c.ticketNo && (
                      <div className="small">
                        <Link to={`/tickets/${c.ticketId}`}>{c.ticketNo}</Link>
                      </div>
                    )}
                  </td>
                  <td>
                    {c.customerName}
                    <div className="muted small">
                      {c.siteName}, {c.city} · {c.zone}
                    </div>
                  </td>
                  <td>
                    {c.contactName ?? '—'}
                    {c.contactMobile && (
                      <div className="small">
                        <a href={`tel:${c.contactMobile}`}>{c.contactMobile}</a>
                      </div>
                    )}
                  </td>
                  <td>
                    {c.callType}
                    <div className="muted small">{c.categoryName}</div>
                  </td>
                  <td>{c.subject}</td>
                  <td>
                    <span className={PRIORITY_BADGE[c.priority] ?? 'badge'}>{c.priority}</span>
                  </td>
                  <td>
                    {c.coverage}
                    <div className="muted small">
                      {c.coverage === 'Chargeable' ? `${formatMoney(c.estimatedTotal)} · ${c.approvalStatus}` : c.chargeType}
                    </div>
                  </td>
                  <td>{team(c)}</td>
                  <td>{c.scheduledDate ? when(c) : <span className="badge badge-amber">Not scheduled</span>}</td>
                  <td>
                    <span className={CALL_STATUS_BADGE[c.status] ?? 'badge'}>{c.status}</span>
                  </td>
                  <td>{c.slaStatus ? <span className={SLA_BADGE[c.slaStatus] ?? 'badge'}>{c.slaStatus}</span> : <span className="muted">—</span>}</td>
                  <td className="small">{c.materialStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.pages > 1 && (
        <div className="pager">
          {data.page > 1 && (
            <button type="button" className="btn btn-secondary btn-small" onClick={() => update({ page: String(data.page - 1) })}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {data.page} of {data.pages} · {data.total} calls
          </span>
          {data.page < data.pages && (
            <button type="button" className="btn btn-secondary btn-small" onClick={() => update({ page: String(data.page + 1) })}>
              Next →
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---- Dispatch board: engineers x days, drag and drop ----------------------------------------------

const mondayOf = (iso: string) => addDays(iso, -((weekday(iso) + 6) % 7));

function BoardView({ zones }: { zones: Zone[] }) {
  const canAssign = useCan('Service Call', 'assign');
  const [start, setStart] = useState(mondayOf(todayIST()));
  const [zoneId, setZoneId] = useState('');
  const [data, setData] = useState<BoardData | null>(null);
  const days = useMemo(() => Array.from({ length: 7 }, (_, n) => addDays(start, n)), [start]);
  const today = todayIST();

  const load = useCallback(() => {
    api<BoardData>('GET', `/calls/board?from=${start}&to=${addDays(start, 6)}${zoneId ? `&zoneId=${zoneId}` : ''}`)
      .then(setData)
      .catch((e) => setMessage(e instanceof ApiError ? e.message : 'Could not load the board.'));
  }, [start, zoneId]); // eslint-disable-line react-hooks/exhaustive-deps
  const { drop, panel, message, setMessage } = useScheduler(() => load(), (id) => data?.engineers.find((e) => e.id === id)?.name);
  useEffect(() => load(), [load]);

  const onDrop = (e: DragEvent, date: string, engineerId: number) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).classList.remove('drop-over');
    const id = Number(e.dataTransfer.getData('text/call'));
    const call = [...(data?.calls ?? []), ...(data?.waiting ?? [])].find((c) => c.id === id);
    if (!call) return;
    void drop(call, date, engineerId);
  };
  const dragProps = (c: CallRow) => ({
    draggable: canAssign && ['Pending Assignment', 'Scheduled', 'Reschedule Required', 'Awaiting Material', 'Awaiting Approval'].includes(c.status),
    onDragStart: (e: DragEvent) => e.dataTransfer.setData('text/call', String(c.id)),
  });
  const cellProps = (date: string, engineerId: number) =>
    canAssign
      ? {
          onDragOver: (e: DragEvent) => { e.preventDefault(); (e.currentTarget as HTMLElement).classList.add('drop-over'); },
          onDragLeave: (e: DragEvent) => (e.currentTarget as HTMLElement).classList.remove('drop-over'),
          onDrop: (e: DragEvent) => onDrop(e, date, engineerId),
        }
      : {};

  return (
    <div className="board-wrap">
      <aside className="board-queue card">
        <h2 className="section-title">Waiting for a date {data && <span className="count">{data.waiting.length}</span>}</h2>
        <p className="hint">{canAssign ? 'Drag a call onto an engineer and day.' : 'You can view the board but not assign.'}</p>
        {data?.waiting.length === 0 && <p className="muted">Nothing waiting.</p>}
        {data?.waiting.map((c) => (
          <CallCard key={c.id} c={c} {...dragProps(c)} />
        ))}
      </aside>
      <div className="board-main">
        <div className="filters">
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setStart(addDays(start, -7))}>
            ← Week
          </button>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setStart(mondayOf(todayIST()))}>
            This week
          </button>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setStart(addDays(start, 7))}>
            Week →
          </button>
          <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} aria-label="Zone">
            <option value="">All zones</option>
            {zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
              </option>
            ))}
          </select>
          <span className="muted small" role="status">
            {message}
          </span>
        </div>

        {panel}

        <div className="table-scroll">
          <table className="board">
            <thead>
              <tr>
                <th>Engineer</th>
                {days.map((d) => (
                  <th key={d} className={d === today ? 'today' : weekday(d) === 0 ? 'off' : ''}>
                    {shortDay(d)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data?.engineers.map((e) => (
                <tr key={e.id} className={e.status !== 'Active' ? 'muted-row' : ''}>
                  <th className="board-eng">
                    {e.name}
                    <div className="muted small">
                      {e.zone} · max {e.maxJobsPerDay}/day {e.status !== 'Active' && `· ${e.status}`}
                    </div>
                    {(() => {
                      const week = (data?.calls ?? []).filter((c) => c.engineers.some((x) => x.id === e.id)).length;
                      const cap = e.maxJobsPerDay * 6;
                      return (
                        <div className="small" title={`${week} jobs this week of about ${cap} (6 working days × ${e.maxJobsPerDay})`}>
                          <div className={`load-bar${week >= cap ? ' full' : ''}`}>
                            <span style={{ width: `${Math.min(100, (week / Math.max(1, cap)) * 100)}%` }} />
                          </div>
                          {week} job{week === 1 ? '' : 's'} this week
                        </div>
                      );
                    })()}
                  </th>
                  {days.map((d) => {
                    const calls = (data?.calls ?? []).filter((c) => c.scheduledDate === d && c.engineers.some((x) => x.id === e.id));
                    const full = calls.length >= e.maxJobsPerDay;
                    return (
                      <td key={d} className={`board-cell ${d === today ? 'today' : ''} ${full ? 'full' : ''}`} {...(e.status === 'Active' ? cellProps(d, e.id) : {})}>
                        {calls.map((c) => (
                          <CallCard key={c.id} c={c} {...dragProps(c)} />
                        ))}
                        {calls.length > 0 && (
                          <div className={`cell-load${full ? ' full' : ''}`} title={`${calls.length} of ${e.maxJobsPerDay} jobs`}>
                            <i>
                              <span style={{ width: `${Math.min(100, (calls.length / Math.max(1, e.maxJobsPerDay)) * 100)}%` }} />
                            </i>
                            <small>
                              {calls.length}/{e.maxJobsPerDay}
                            </small>
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            {data && (
              <tfoot>
                <tr>
                  <th>Jobs per day</th>
                  {days.map((d) => {
                    const n = (data.calls ?? []).filter((c) => c.scheduledDate === d).length;
                    const cap = data.engineers.filter((e) => e.status === 'Active').reduce((a, e) => a + e.maxJobsPerDay, 0);
                    return (
                      <td key={d} className="small" title={`${n} jobs of ${cap} engineer slots`}>
                        <b>{n}</b> <span className="muted">/ {cap}</span>
                      </td>
                    );
                  })}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}

// ---- Calendar (month) ------------------------------------------------------------------------------

function CalendarView() {
  const [month, setMonth] = useState(todayIST().slice(0, 7));
  const [data, setData] = useState<CallRow[] | null>(null);
  const first = `${month}-01`;
  const gridStart = mondayOf(first);
  const days = Array.from({ length: 42 }, (_, n) => addDays(gridStart, n));
  const last = days[41]!;
  const today = todayIST();

  useEffect(() => {
    setData(null);
    api<CallList>('GET', `/calls?from=${gridStart}&to=${last}&pageSize=500`)
      .then((r) => setData(r.items.filter((c) => c.status !== 'Cancelled')))
      .catch(() => setData([]));
  }, [gridStart, last]);

  const shift = (n: number) => {
    const d = new Date(`${first}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    setMonth(d.toISOString().slice(0, 7));
  };
  const title = new Date(`${first}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (
    <div className="card">
      <div className="filters">
        <button type="button" className="btn btn-secondary btn-small" onClick={() => shift(-1)}>
          ←
        </button>
        <b style={{ minWidth: 140, textAlign: 'center' }}>{title}</b>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => shift(1)}>
          →
        </button>
        <button type="button" className="link-btn" onClick={() => setMonth(todayIST().slice(0, 7))}>
          Today
        </button>
      </div>
      <div className="month-grid">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="month-head">
            {d}
          </div>
        ))}
        {days.map((d) => {
          const calls = (data ?? []).filter((c) => c.scheduledDate === d);
          return (
            <div key={d} className={`month-cell ${d.slice(0, 7) !== month ? 'other' : ''} ${d === today ? 'today' : ''}`}>
              <div className="month-day">{Number(d.slice(8))}</div>
              {calls.slice(0, 4).map((c) => (
                <Link key={c.id} to={`/calls/${c.id}`} className={`month-chip p-${c.priority} ${c.status === 'Completed' ? 'done' : ''}`} title={`${c.callNo} ${c.subject} – ${c.customerName} (${team(c)})`}>
                  {c.slotStart ?? ''} {c.customerName}
                </Link>
              ))}
              {calls.length > 4 && (
                <Link to={`/planner?view=list&status=all&from=${d}&to=${d}`} className="small">
                  +{calls.length - 4} more
                </Link>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---- Kanban -------------------------------------------------------------------------------------

const COLUMNS = ['Pending Assignment', 'Scheduled', 'In Progress', 'Reschedule Required', 'Awaiting Material', 'Awaiting Approval', 'Completed'];
// Moves that need no extra details can be done by dragging; the rest open the call
const QUICK: Record<string, string[]> = {
  Scheduled: ['In Progress', 'Awaiting Material', 'Awaiting Approval'],
  'In Progress': ['Awaiting Material', 'Awaiting Approval'],
  'Awaiting Material': ['Scheduled', 'In Progress'],
  'Awaiting Approval': ['Scheduled', 'In Progress'],
};

function KanbanView() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<CallRow[] | null>(null);
  const [message, setMessage] = useState('');
  const since = addDays(todayIST(), -7);

  const load = useCallback(() => {
    Promise.all([api<CallList>('GET', '/calls?status=open&pageSize=500'), api<CallList>(`GET`, `/calls?status=Completed&from=${since}&pageSize=200`)])
      .then(([a, b]) => setRows([...a.items, ...b.items]))
      .catch(() => setRows([]));
  }, [since]);
  useEffect(() => load(), [load]);

  const onDrop = async (e: DragEvent, to: string) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).classList.remove('drop-over');
    const id = Number(e.dataTransfer.getData('text/call'));
    const c = rows?.find((r) => r.id === id);
    if (!c || c.status === to) return;
    if (!(QUICK[c.status] ?? []).includes(to)) {
      navigate(`/calls/${c.id}?move=${encodeURIComponent(to)}`);
      return;
    }
    try {
      await api('POST', `/calls/${c.id}/status`, { status: to });
      setMessage(`${c.callNo}: ${c.status} → ${to}`);
      load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not move.');
    }
  };

  return (
    <>
      <p className="muted small" role="status">
        {message || 'Drag a card to move it. Moves that need details (schedule, complete, cancel) open the call. Completed shows the last 7 days.'}
      </p>
      <div className="kanban">
        {COLUMNS.map((col) => {
          const cards = (rows ?? []).filter((r) => r.status === col);
          return (
            <div
              key={col}
              className="kanban-col"
              onDragOver={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).classList.add('drop-over'); }}
              onDragLeave={(e) => (e.currentTarget as HTMLElement).classList.remove('drop-over')}
              onDrop={(e) => onDrop(e, col)}
            >
              <div className="kanban-head">
                {col} <span className="count">{cards.length}</span>
              </div>
              {cards.map((c) => (
                <CallCard key={c.id} c={c} draggable onDragStart={(e) => e.dataTransfer.setData('text/call', String(c.id))} />
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}
