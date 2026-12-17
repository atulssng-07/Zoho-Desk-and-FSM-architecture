/**
 * Call Planner views added in the redesign: Day timeline (engineer × hour, drag to a time),
 * Map (one day's visits and engineers), Reschedule history. Plus the scheduling hook that
 * the week board and the day timeline share: same conflict warnings, overbook and reschedule rules.
 */
import { useCallback, useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { addDays, api, ApiError, CALL_STATUS_BADGE, formatDateTime, PRIORITY_BADGE, shortDay, todayIST, type BoardData, type CallRow, type LiveBoard, type Zone } from '../../api';
import { useCan } from '../../App';
import { escapeHtml, MapView, type MapMarker } from '../../components/maps';
import { sendSchedule } from './ScheduleForm';

const DRAGGABLE = ['Pending Assignment', 'Scheduled', 'Reschedule Required', 'Awaiting Material', 'Awaiting Approval'];
export const team = (c: CallRow) => (c.engineers.length ? c.engineers.map((e) => (e.isLead ? e.name : `+${e.name}`)).join(' ') : '—');

type Pending = { call: CallRow; date: string; engineerId: number; slot: { start: string | null; end: string | null }; warnings?: string[]; overbook?: string; needsReason?: boolean };

/** Drop a call on an engineer + day (+ time). Shows warnings / overbook / reschedule reason before saving. */
export function useScheduler(onDone: () => void, engineerName: (id: number) => string | undefined) {
  const canOverbook = useCan('Service Call', 'overbook');
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState('');
  const [resch, setResch] = useState({ requestedBy: '', reason: '' });
  const [message, setMessage] = useState('');

  const drop = async (call: CallRow, date: string, engineerId: number, slot: { start: string | null; end: string | null } = { start: call.slotStart, end: call.slotEnd }, confirmWarnings = false, overbookReason = '', r = { requestedBy: '', reason: '' }) => {
    setMessage('');
    if (date < todayIST()) return setMessage('That day is in the past.');
    // Keep the helpers; the engineer it was dropped on leads
    const helpers = call.engineers.filter((e) => !e.isLead && e.id !== engineerId).map((e) => e.id);
    const res = await sendSchedule(call.id, { scheduledDate: date, slotStart: slot.start, slotEnd: slot.end, leadEngineerId: engineerId, helperIds: helpers, confirmWarnings, overbookReason, ...r });
    if (!res) {
      setPending(null);
      setReason('');
      setResch({ requestedBy: '', reason: '' });
      setMessage(`${call.callNo} → ${engineerName(engineerId) ?? 'engineer'}, ${shortDay(date)}${slot.start ? ` ${slot.start}–${slot.end}` : ''}.`);
      onDone();
      return;
    }
    const base = { call, date, engineerId, slot };
    if (res.warnings) setPending({ ...base, warnings: res.warnings.map((w) => w.message), overbook: pending?.overbook });
    else if (res.overbook) setPending({ ...base, overbook: res.overbook, warnings: pending?.warnings });
    else if (res.fields?.requestedBy || res.fields?.reason) setPending({ ...base, warnings: pending?.warnings, overbook: pending?.overbook, needsReason: true });
    else setMessage(res.error ?? Object.values(res.fields ?? {})[0] ?? 'Could not schedule.');
  };

  const panel: ReactNode = pending ? (
    <div className="alert alert-warn" role="alert">
      <b>
        {pending.call.callNo} → {engineerName(pending.engineerId)}, {shortDay(pending.date)}
        {pending.slot.start ? ` ${pending.slot.start}–${pending.slot.end}` : ''}
      </b>
      {pending.warnings?.map((w) => <div key={w}>{w}</div>)}
      {pending.overbook && <div>{pending.overbook}</div>}
      {pending.needsReason && (
        <div className="inline-add" style={{ marginTop: 8 }}>
          <span>Reschedule, asked by</span>
          <select aria-label="Asked by" value={resch.requestedBy} onChange={(e) => setResch((x) => ({ ...x, requestedBy: e.target.value }))}>
            <option value="">Choose…</option>
            <option>Customer</option>
            <option>Engineer</option>
            <option>Office</option>
          </select>
          <input type="text" placeholder="Reason" aria-label="Reschedule reason" value={resch.reason} onChange={(e) => setResch((x) => ({ ...x, reason: e.target.value }))} />
        </div>
      )}
      <div className="inline-add" style={{ marginTop: 8 }}>
        {pending.overbook && canOverbook && <input type="text" placeholder="Reason to overbook" aria-label="Overbook reason" value={reason} onChange={(e) => setReason(e.target.value)} />}
        {(!pending.overbook || canOverbook) && (
          <button
            type="button"
            className="btn btn-small"
            disabled={(!!pending.overbook && reason.trim().length < 5) || (!!pending.needsReason && (!resch.requestedBy || resch.reason.trim().length < 5))}
            onClick={() => void drop(pending.call, pending.date, pending.engineerId, pending.slot, true, reason, resch)}
          >
            {pending.needsReason ? 'Reschedule' : 'Schedule anyway'}
          </button>
        )}
        <button type="button" className="link-btn" onClick={() => setPending(null)}>
          Cancel
        </button>
      </div>
    </div>
  ) : null;
  return { drop, panel, message, setMessage };
}

// ---- Day timeline -------------------------------------------------------------------------

const H0 = 8; // 08:00
const H1 = 20; // 20:00
const SPAN = (H1 - H0) * 60;
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function DayView({ zones }: { zones: Zone[] }) {
  const canAssign = useCan('Service Call', 'assign');
  const [day, setDay] = useState(todayIST());
  const [zoneId, setZoneId] = useState('');
  const [data, setData] = useState<BoardData | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api<BoardData>('GET', `/calls/board?from=${day}&to=${day}${zoneId ? `&zoneId=${zoneId}` : ''}`)
      .then((d) => (setData(d), setError('')))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the day.'));
  }, [day, zoneId]);
  useEffect(() => load(), [load]);
  const nameOf = (id: number) => data?.engineers.find((e) => e.id === id)?.name;
  const { drop, panel, message } = useScheduler(load, nameOf);
  const all = [...(data?.calls ?? []), ...(data?.waiting ?? [])];
  const isToday = day === todayIST();
  const nowMin = (() => {
    const t = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
    return toMin(t);
  })();

  const onDrop = (e: DragEvent<HTMLDivElement>, engineerId: number) => {
    e.preventDefault();
    e.currentTarget.classList.remove('drop-over');
    const id = Number(e.dataTransfer.getData('text/call'));
    const call = all.find((c) => c.id === id);
    if (!call) return;
    // Time from where it was dropped, to the half hour; length = estimate (or the old slot, or 2 h)
    const rect = e.currentTarget.getBoundingClientRect();
    const at = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const start = Math.min(H1 * 60 - 30, H0 * 60 + Math.round((at * SPAN) / 30) * 30);
    const len = call.slotStart && call.slotEnd ? toMin(call.slotEnd) - toMin(call.slotStart) : Math.round(((call.estHours ?? 2) * 60) / 30) * 30 || 120;
    const end = Math.min(H1 * 60, start + Math.max(30, len));
    void drop(call, day, engineerId, { start: toHhmm(start), end: toHhmm(end) });
  };
  const onDropAllDay = (e: DragEvent<HTMLDivElement>, engineerId: number) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.classList.remove('drop-over');
    const call = all.find((c) => c.id === Number(e.dataTransfer.getData('text/call')));
    if (call) void drop(call, day, engineerId, { start: null, end: null });
  };
  const dz = (fn: (e: DragEvent<HTMLDivElement>) => void) =>
    canAssign
      ? {
          onDragOver: (e: DragEvent<HTMLDivElement>) => (e.preventDefault(), e.currentTarget.classList.add('drop-over')),
          onDragLeave: (e: DragEvent<HTMLDivElement>) => e.currentTarget.classList.remove('drop-over'),
          onDrop: fn,
        }
      : {};
  const drag = (c: CallRow) => (canAssign && DRAGGABLE.includes(c.status) ? { draggable: true, onDragStart: (e: DragEvent) => e.dataTransfer.setData('text/call', String(c.id)) } : {});

  return (
    <div className="board-wrap">
      <aside className="board-queue card">
        <h2 className="section-title">Waiting for a date {data && <span className="count">{data.waiting.length}</span>}</h2>
        <p className="hint">{canAssign ? 'Drag onto an engineer at the time you want; onto "All day" for no fixed time.' : 'You can view but not assign.'}</p>
        {data?.waiting.length === 0 && <p className="muted">Nothing waiting.</p>}
        {data?.waiting.map((c) => (
          <div key={c.id} className={`call-card p-${c.priority}`} {...drag(c)}>
            <div className="call-card-head">
              <Link to={`/calls/${c.id}`} className="mono">
                {c.callNo}
              </Link>
              <span className={PRIORITY_BADGE[c.priority] ?? 'badge'}>{c.priority}</span>
            </div>
            <div className="call-card-subject">{c.subject}</div>
            <div className="muted small">
              {c.customerName} · {c.siteName}
              {c.estHours ? ` · ~${c.estHours} h` : ''}
            </div>
          </div>
        ))}
      </aside>
      <div className="board-main">
        <div className="filters">
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setDay(addDays(day, -1))}>
            ← Day
          </button>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setDay(todayIST())}>
            Today
          </button>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setDay(addDays(day, 1))}>
            Day →
          </button>
          <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Day" />
          <b>{new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</b>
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
        {error && <div className="alert alert-error">{error}</div>}
        {panel}
        <div className="tl">
          <div className="tl-row tl-head">
            <div className="tl-eng">Engineer</div>
            <div className="tl-allday">All day</div>
            <div className="tl-lane">
              {Array.from({ length: H1 - H0 + 1 }, (_, i) => (
                <span key={i} className="tl-hour" style={{ left: `${((i * 60) / SPAN) * 100}%` }}>
                  {String(H0 + i).padStart(2, '0')}
                </span>
              ))}
            </div>
          </div>
          {data?.engineers.map((e) => {
            const calls = (data.calls ?? []).filter((c) => c.engineers.some((x) => x.id === e.id));
            const timed = calls.filter((c) => c.slotStart && c.slotEnd);
            const allDay = calls.filter((c) => !c.slotStart);
            const load = calls.length;
            const busyMin = timed.reduce((n, c) => n + Math.max(0, toMin(c.slotEnd!) - toMin(c.slotStart!)), 0);
            // Overlapping slots for one engineer = conflict
            const clash = new Set<number>();
            for (const a of timed) for (const b of timed) if (a.id < b.id && toMin(a.slotStart!) < toMin(b.slotEnd!) && toMin(b.slotStart!) < toMin(a.slotEnd!)) (clash.add(a.id), clash.add(b.id));
            const active = e.status === 'Active';
            return (
              <div key={e.id} className={`tl-row${active ? '' : ' muted-row'}`}>
                <div className="tl-eng">
                  <b>{e.name}</b>
                  <div className="muted small">
                    {e.zone} {!active && `· ${e.status}`}
                  </div>
                  <div className={`load-bar${load >= e.maxJobsPerDay ? ' full' : ''}`} title={`${load} of ${e.maxJobsPerDay} jobs · ${Math.round(busyMin / 6) / 10} h booked`}>
                    <span style={{ width: `${Math.min(100, (load / Math.max(1, e.maxJobsPerDay)) * 100)}%` }} />
                  </div>
                  <div className="muted small">
                    {load}/{e.maxJobsPerDay} jobs · {Math.round(busyMin / 6) / 10} h
                  </div>
                </div>
                <div className="tl-allday" {...(active ? dz((ev) => onDropAllDay(ev, e.id)) : {})}>
                  {allDay.map((c) => (
                    <Link key={c.id} to={`/calls/${c.id}`} className={`tl-chip p-${c.priority} s-${c.status.replace(/\W+/g, '-')}`} title={`${c.callNo} ${c.subject} – ${c.customerName}`} {...drag(c)}>
                      {c.callNo}
                    </Link>
                  ))}
                </div>
                <div className="tl-lane" {...(active ? dz((ev) => onDrop(ev, e.id)) : {})}>
                  {Array.from({ length: H1 - H0 }, (_, i) => (
                    <span key={i} className="tl-grid" style={{ left: `${((i * 60) / SPAN) * 100}%` }} />
                  ))}
                  {isToday && nowMin > H0 * 60 && nowMin < H1 * 60 && <span className="tl-now" style={{ left: `${((nowMin - H0 * 60) / SPAN) * 100}%` }} />}
                  {timed.map((c) => {
                    const s = Math.max(H0 * 60, toMin(c.slotStart!));
                    const en = Math.min(H1 * 60, toMin(c.slotEnd!));
                    return (
                      <Link
                        key={c.id}
                        to={`/calls/${c.id}`}
                        className={`tl-block p-${c.priority} s-${c.status.replace(/\W+/g, '-')}${clash.has(c.id) ? ' clash' : ''}`}
                        style={{ left: `${((s - H0 * 60) / SPAN) * 100}%`, width: `${(Math.max(20, en - s) / SPAN) * 100}%` }}
                        title={`${c.callNo} ${c.slotStart}–${c.slotEnd} · ${c.subject} · ${c.customerName}, ${c.siteName}${clash.has(c.id) ? ' · OVERLAPS another visit' : ''}`}
                        {...drag(c)}
                      >
                        <b>{c.callNo}</b> {c.customerName}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <p className="hint small">Bar colour = priority; red outline = two visits overlap for that engineer; the blue line is now. Drag a block to move it.</p>
      </div>
    </div>
  );
}

// ---- Map ------------------------------------------------------------------------------------

export function MapDayView() {
  const canLive = useCan('Live Location', 'read');
  const [day, setDay] = useState(todayIST());
  const [calls, setCalls] = useState<CallRow[] | null>(null);
  const [live, setLive] = useState<LiveBoard | null>(null);
  const [error, setError] = useState('');
  const [focus, setFocus] = useState<{ lat: number; lng: number } | null>(null);
  useEffect(() => {
    setCalls(null);
    api<{ items: CallRow[] }>('GET', `/calls?from=${day}&to=${day}&status=all&pageSize=500`)
      .then((r) => setCalls(r.items.filter((c) => c.status !== 'Cancelled')))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load visits.'));
    if (canLive && day === todayIST()) api<LiveBoard>('GET', '/live/engineers').then(setLive).catch(() => setLive(null));
    else setLive(null);
  }, [day, canLive]);
  const placed = (calls ?? []).filter((c) => c.siteLat != null && c.siteLng != null);
  const noPin = (calls ?? []).filter((c) => c.siteLat == null || c.siteLng == null);
  const markers = useMemo<MapMarker[]>(() => {
    const m: MapMarker[] = placed.map((c) => ({
      id: `c${c.id}`,
      point: { lat: c.siteLat!, lng: c.siteLng! },
      kind: 'site',
      label: c.callNo,
      popup: `<b>${escapeHtml(c.callNo)}</b> · ${escapeHtml(c.status)}<br>${escapeHtml(c.subject)}<br>${escapeHtml(c.customerName)} – ${escapeHtml(c.siteName)}<br>${c.slotStart ? `${c.slotStart}–${c.slotEnd} · ` : ''}${escapeHtml(team(c))}<br><a href="/calls/${c.id}">Open</a>`,
    }));
    for (const e of live?.engineers ?? []) if (e.position) m.push({ id: `e${e.id}`, point: { lat: e.position.lat, lng: e.position.lng }, kind: e.state === 'at site' ? 'atsite' : e.state === 'on the way' ? 'moving' : e.state === 'live' ? 'live' : 'stale', label: e.name, popup: `<b>${escapeHtml(e.name)}</b>${e.address ? `<br>${escapeHtml(e.address)}` : ''}` });
    return m;
  }, [placed, live]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="map-view">
      <div className="filters">
        <button type="button" className="btn btn-secondary btn-small" onClick={() => setDay(addDays(day, -1))}>
          ← Day
        </button>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => setDay(todayIST())}>
          Today
        </button>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => setDay(addDays(day, 1))}>
          Day →
        </button>
        <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Day" />
        <span className="muted small">
          {calls ? `${calls.length} visit${calls.length === 1 ? '' : 's'} · ${placed.length} on the map` : 'Loading…'}
          {live && ` · ${live.engineers.filter((e) => e.position).length} engineers (live)`}
        </span>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="map-split">
        <MapView markers={markers} height={520} fitKey={`${day}-${placed.length}-${live?.engineers.length ?? 0}`} focus={focus ?? undefined} />
        <div className="map-side card">
          <h2 className="section-title">Visits {shortDay(day)}</h2>
          {calls?.length === 0 && <p className="muted small">No visits this day.</p>}
          <ul className="map-list">
            {(calls ?? []).map((c) => (
              <li key={c.id}>
                <button type="button" className="link-like" onClick={() => c.siteLat != null && c.siteLng != null && setFocus({ lat: c.siteLat, lng: c.siteLng })} disabled={c.siteLat == null}>
                  <b>{c.callNo}</b> <span className={CALL_STATUS_BADGE[c.status] ?? 'badge'}>{c.status}</span>
                </button>
                <div className="small">
                  {c.slotStart ? `${c.slotStart}–${c.slotEnd} · ` : ''}
                  {c.customerName} – {c.siteName}
                </div>
                <div className="small muted">{team(c)}</div>
                {(c.siteLat == null || c.siteLng == null) && <div className="small tone-warn">No site location — not on the map</div>}
              </li>
            ))}
          </ul>
          {noPin.length > 0 && <p className="hint small">{noPin.length} site{noPin.length === 1 ? ' has' : 's have'} no location. Add it on the site page or send the customer the location link.</p>}
        </div>
      </div>
    </div>
  );
}

// ---- Reschedule history ------------------------------------------------------------------------

type Resch = { id: number; callId: number; callNo: string; subject: string; status: string; customerName: string; siteName: string; fromDate: string | null; fromSlot: string; toDate: string; toSlot: string; requestedBy: string; reason: string; byName: string | null; createdAt: string };

export function HistoryView() {
  const [from, setFrom] = useState(addDays(todayIST(), -30));
  const [to, setTo] = useState(todayIST());
  const [by, setBy] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: Resch[]; total: number; pages: number; byWho: { requestedBy: string; n: number }[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setData(null);
    api<typeof data>('GET', `/calls/reschedules?from=${from}&to=${to}&requestedBy=${encodeURIComponent(by)}&page=${page}`)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load.'));
  }, [from, to, by, page]);
  const slot = (d: string | null, s: string) => (d ? `${shortDay(d)}${s ? ` ${s}` : ''}` : 'not scheduled');
  return (
    <>
      <div className="filters">
        <label className="inline small">
          From <input type="date" value={from} onChange={(e) => (setFrom(e.target.value), setPage(1))} />
        </label>
        <label className="inline small">
          To <input type="date" value={to} onChange={(e) => (setTo(e.target.value), setPage(1))} />
        </label>
        <select value={by} onChange={(e) => (setBy(e.target.value), setPage(1))} aria-label="Asked by">
          <option value="">Asked by anyone</option>
          <option>Customer</option>
          <option>Engineer</option>
          <option>Office</option>
        </select>
        {data && (
          <span className="muted small">
            {data.total} reschedule{data.total === 1 ? '' : 's'}
            {data.byWho.length > 0 && ` · ${data.byWho.map((b) => `${b.requestedBy} ${b.n}`).join(' · ')}`}
          </span>
        )}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Visit</th>
              <th>Customer / site</th>
              <th>Moved</th>
              <th>Asked by</th>
              <th>Reason</th>
              <th>Done by</th>
            </tr>
          </thead>
          <tbody>
            {!data && (
              <tr>
                <td colSpan={7} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  No reschedules in this period.
                </td>
              </tr>
            )}
            {data?.items.map((r) => (
              <tr key={r.id}>
                <td className="small">{formatDateTime(r.createdAt)}</td>
                <td>
                  <Link to={`/calls/${r.callId}`} className="mono">
                    {r.callNo}
                  </Link>
                  <div className="small muted">{r.subject}</div>
                </td>
                <td className="small">
                  {r.customerName}
                  <div className="muted">{r.siteName}</div>
                </td>
                <td className="small">
                  {slot(r.fromDate, r.fromSlot)} → <b>{slot(r.toDate, r.toSlot)}</b>
                </td>
                <td>
                  <span className={r.requestedBy === 'Customer' ? 'badge badge-blue' : r.requestedBy === 'Engineer' ? 'badge badge-amber' : 'badge'}>{r.requestedBy}</span>
                </td>
                <td className="small">{r.reason}</td>
                <td className="small">{r.byName ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && data.pages > 1 && (
        <div className="pager">
          <button type="button" className="btn btn-secondary btn-small" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ‹ Previous
          </button>
          <span className="small">
            Page {page} of {data.pages}
          </span>
          <button type="button" className="btn btn-secondary btn-small" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>
            Next ›
          </button>
        </div>
      )}
    </>
  );
}
