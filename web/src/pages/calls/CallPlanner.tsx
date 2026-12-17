/** Phase 2: Call Planner. Every service call in one place: List, Dispatch Board, Calendar, Kanban. */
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
import { sendSchedule } from './ScheduleForm';

const VIEWS = [
  ['list', 'List'],
  ['board', 'Dispatch Board'],
  ['calendar', 'Calendar'],
  ['kanban', 'Kanban'],
] as const;

export function CallPlanner() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') ?? 'list';
  const [meta, setMeta] = useState<Meta | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [engineers, setEngineers] = useState<{ id: number; engineerName: string }[]>([]);

  useEffect(() => {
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
      <div className="page-head">
        <div>
          <h1>Call Planner</h1>
          <p className="muted">Every service call and site visit, from new to completed. Nothing drops off this list when its status changes.</p>
        </div>
        <div className="row-actions">
          <Can doc="Rate Card" action="read">
            <Link to="/rate-card" className="btn btn-secondary">
              Rate Card
            </Link>
          </Can>
          <Can doc="Service Call" action="create">
            <Link to="/calls/new" className="btn">
              + New service call
            </Link>
          </Can>
        </div>
      </div>
      <nav className="tabs" aria-label="Views">
        {VIEWS.map(([k, label]) => (
          <a key={k} href={`?view=${k}`} className={view === k ? 'active' : ''} onClick={(e) => { e.preventDefault(); setView(k); }}>
            {label}
          </a>
        ))}
      </nav>
      {view === 'list' && <ListView meta={meta} zones={zones} engineers={engineers} />}
      {view === 'board' && <BoardView zones={zones} />}
      {view === 'calendar' && <CalendarView />}
      {view === 'kanban' && <KanbanView />}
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

function ListView({ meta, zones, engineers }: { meta: Meta | null; zones: Zone[]; engineers: { id: number; engineerName: string }[] }) {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const [data, setData] = useState<CallList | null>(null);
  const [search, setSearch] = useState(get('q'));
  const [error, setError] = useState('');
  const keys = ['q', 'status', 'callType', 'priority', 'coverage', 'engineerId', 'zoneId', 'material', 'approval', 'from', 'to', 'unscheduled', 'invoice', 'completedOn', 'overdue', 'customerId', 'page'];
  const query = keys.map((k) => `${k}=${encodeURIComponent(get(k))}`).join('&');

  useEffect(() => {
    setData(null);
    const q = new URLSearchParams();
    for (const k of keys) if (get(k)) q.set(k, get(k));
    if (!get('status')) q.set('status', 'open');
    if (get('status') === 'all') q.delete('status');
    api<CallList>('GET', `/calls?${q}`).then(setData).catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load calls.'));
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
  const sel = (k: string, label: string, options: (string | [string, string])[]) => (
    <select value={get(k)} onChange={(e) => update({ [k]: e.target.value })} aria-label={label}>
      <option value="">{label}</option>
      {options.map((o) => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o}>{o}</option>))}
    </select>
  );

  return (
    <>
      {error && <div className="alert alert-error">{error}</div>}
      <form className="filters" onSubmit={submit}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Call / work order no., subject, customer, site" aria-label="Search calls" />
        <select value={get('status') || 'open'} onChange={(e) => update({ status: e.target.value === 'open' ? '' : e.target.value })} aria-label="Status">
          <option value="open">Open calls</option>
          <option value="closed">Completed / cancelled</option>
          <option value="all">All calls</option>
          {(meta?.callStatuses ?? []).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        {sel('callType', 'Any type', meta?.optionsAll.callTypes ?? [])}
        {sel('priority', 'Any priority', ['P1', 'P2', 'P3', 'P4'])}
        {sel('coverage', 'Any coverage', ['Warranty', 'AMC', 'Chargeable'])}
        {sel('engineerId', 'Any engineer', engineers.map((e) => [String(e.id), e.engineerName] as [string, string]))}
        {sel('zoneId', 'Any zone', zones.map((z) => [String(z.id), z.name] as [string, string]))}
        {sel('material', 'Material: any', meta?.materialStatuses ?? [])}
        {sel('approval', 'Approval: any', ['Pending', 'Approved', 'Rejected', 'Not needed'])}
        <label className="small muted">
          From <input type="date" value={get('from')} onChange={(e) => update({ from: e.target.value })} aria-label="Scheduled from" />
        </label>
        <label className="small muted">
          to <input type="date" value={get('to')} onChange={(e) => update({ to: e.target.value })} aria-label="Scheduled to" />
        </label>
        <label className="check-item small">
          <input type="checkbox" checked={!!get('unscheduled')} onChange={(e) => update({ unscheduled: e.target.checked ? '1' : '' })} /> Not scheduled
        </label>
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        <Link to="/planner?view=list" className="link small">
          Clear
        </Link>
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

      <div className="table-wrap">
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
            {!data && (
              <tr>
                <td colSpan={12} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={12} className="empty">
                  No calls found.
                </td>
              </tr>
            )}
            {data?.items.map((c) => (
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
      {data && data.pages > 1 && (
        <div className="step-links">
          {data.page > 1 && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(data.page - 1) })}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {data.page} of {data.pages} · {data.total} calls
          </span>
          {data.page < data.pages && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(data.page + 1) })}>
              Next →
            </button>
          )}
        </div>
      )}
    </>
  );
}

// ---- Dispatch board: engineers x days, drag and drop ----------------------------------------------

const mondayOf = (iso: string) => addDays(iso, -((weekday(iso) + 6) % 7));

function BoardView({ zones }: { zones: Zone[] }) {
  const canAssign = useCan('Service Call', 'assign');
  const canOverbook = useCan('Service Call', 'overbook');
  const [start, setStart] = useState(mondayOf(todayIST()));
  const [zoneId, setZoneId] = useState('');
  const [data, setData] = useState<BoardData | null>(null);
  const [pending, setPending] = useState<{ call: CallRow; date: string; engineerId: number; warnings?: string[]; overbook?: string; needsReason?: boolean } | null>(null);
  const [reason, setReason] = useState('');
  const [resch, setResch] = useState({ requestedBy: '', reason: '' });
  const [message, setMessage] = useState('');
  const days = useMemo(() => Array.from({ length: 7 }, (_, n) => addDays(start, n)), [start]);
  const today = todayIST();

  const load = useCallback(() => {
    api<BoardData>('GET', `/calls/board?from=${start}&to=${addDays(start, 6)}${zoneId ? `&zoneId=${zoneId}` : ''}`)
      .then(setData)
      .catch((e) => setMessage(e instanceof ApiError ? e.message : 'Could not load the board.'));
  }, [start, zoneId]);
  useEffect(() => load(), [load]);

  const drop = async (call: CallRow, date: string, engineerId: number, confirmWarnings = false, overbookReason = '', resch: { requestedBy: string; reason: string } = { requestedBy: '', reason: '' }) => {
    setMessage('');
    // Keep the slot and helpers; the dropped-on engineer becomes the lead
    const helpers = call.engineers.filter((e) => !e.isLead && e.id !== engineerId).map((e) => e.id);
    const res = await sendSchedule(call.id, { scheduledDate: date, slotStart: call.slotStart, slotEnd: call.slotEnd, leadEngineerId: engineerId, helperIds: helpers, confirmWarnings, overbookReason, ...resch });
    if (!res) {
      setPending(null);
      setReason('');
      setResch({ requestedBy: '', reason: '' });
      setMessage(`${call.callNo} scheduled for ${shortDay(date)}.`);
      load();
      return;
    }
    if (res.warnings) setPending({ call, date, engineerId, warnings: res.warnings.map((w) => w.message), overbook: pending?.overbook });
    else if (res.overbook) setPending({ call, date, engineerId, overbook: res.overbook, warnings: pending?.warnings });
    else if (res.fields?.requestedBy || res.fields?.reason) setPending({ call, date, engineerId, warnings: pending?.warnings, overbook: pending?.overbook, needsReason: true });
    else setMessage(res.error ?? Object.values(res.fields ?? {})[0] ?? 'Could not schedule.');
  };

  const onDrop = (e: DragEvent, date: string, engineerId: number) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).classList.remove('drop-over');
    const id = Number(e.dataTransfer.getData('text/call'));
    const call = [...(data?.calls ?? []), ...(data?.waiting ?? [])].find((c) => c.id === id);
    if (!call) return;
    if (date < today) return setMessage('That day is in the past.');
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

        {pending && (
          <div className="alert alert-warn" role="alert">
            <b>
              {pending.call.callNo} → {data?.engineers.find((e) => e.id === pending.engineerId)?.name}, {shortDay(pending.date)}
            </b>
            {pending.warnings?.map((w) => <div key={w}>{w}</div>)}
            {pending.overbook && <div>{pending.overbook}</div>}
            {pending.needsReason && (
              <div className="inline-add" style={{ marginTop: 8 }}>
                <span>Reschedule, asked by</span>
                <select aria-label="Asked by" value={resch.requestedBy} onChange={(e) => setResch((r) => ({ ...r, requestedBy: e.target.value }))}>
                  <option value="">Choose…</option>
                  <option>Customer</option>
                  <option>Engineer</option>
                  <option>Office</option>
                </select>
                <input type="text" placeholder="Reason" aria-label="Reschedule reason" value={resch.reason} onChange={(e) => setResch((r) => ({ ...r, reason: e.target.value }))} />
              </div>
            )}
            <div className="inline-add" style={{ marginTop: 8 }}>
              {pending.overbook && canOverbook && <input type="text" placeholder="Reason to overbook" aria-label="Overbook reason" value={reason} onChange={(e) => setReason(e.target.value)} />}
              {(!pending.overbook || canOverbook) && (
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={(!!pending.overbook && reason.trim().length < 5) || (!!pending.needsReason && (!resch.requestedBy || resch.reason.trim().length < 5))}
                  onClick={() => drop(pending.call, pending.date, pending.engineerId, true, reason, resch)}
                >
                  {pending.needsReason ? 'Reschedule' : 'Schedule anyway'}
                </button>
              )}
              <button type="button" className="link-btn" onClick={() => setPending(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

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
                          <div className="muted small">
                            {calls.length}/{e.maxJobsPerDay}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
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
