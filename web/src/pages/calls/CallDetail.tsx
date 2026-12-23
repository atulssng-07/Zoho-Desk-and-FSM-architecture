/** One service call: overview, schedule and engineers, charges and approval, billing, files, timeline. */
import { VerifyBadge } from '../performance/Performance';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import {
  api,
  ApiError,
  CALL_STATUS_BADGE,
  formatDateTime,
  formatMoney,
  getMeta,
  PRIORITY_BADGE,
  shortDay,
  type CallDetail as Call,
  type ChargeLine,
  type Contact,
  type CustomerDetailData,
  type Meta,
  type ShareLink,
  type Rate,
} from '../../api';
import { ShareBox } from '../../components/LocationEditor';
import { TripCard } from '../../components/TripCard';
import { ScheduleForm } from './ScheduleForm';
import { useValidDefault, withSaved } from '../../options';
import { RecordShell } from '../../components/RecordShell';
import { ADD, AddOptionDialog } from '../../components/QuickAdd';
import { useCan, useField } from '../../App';
import { ReportCard } from '../reports/ReportCard';

const TABS = [
  ['overview', 'Overview'],
  ['schedule', 'Schedule & Engineers'],
  ['charges', 'Charges & Approval'],
  ['billing', 'Billing'],
  ['timeline', 'Timeline'],
] as const;

function CallDetailInner() {
  // Permission levels: charge figures only for users who may see them
  const seeEstimate = useField('Service Call', 'estimate');
  const seeBilling = useField('Service Call', 'billing');
  const { callId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'overview';
  const [c, setC] = useState<Call | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [move, setMove] = useState<string | null>(params.get('move'));
  const [leaving, setLeaving] = useState(false)

  const load = useCallback(
    () =>
      api<Call>('GET', `/calls/${callId}`)
        .then(setC)
        .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the call.')),
    [callId],
  );
  useEffect(() => {
    void load();
    getMeta().then(setMeta).catch(() => undefined);
  }, [load]);

  const setTab = (t: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', t);
    next.delete('move');
    setParams(next);
  };
  const done = (text: string) => {
    setMessage(text);
    setMove(null);
    void load();
  };

  if (!c) return error ? <div className="alert alert-error">{error}</div> : <p className="loading">Loading…</p>;
  const lead = c.engineers.find((e) => e.isLead);
  // Engineer (or coordinator) can stop for the day once the work has started or the team reached the site
  const canLeave = !!c && c.can.complete && (c.status === 'In Progress' || (c.status === 'Scheduled' && c.engineers.some((e) => e.reachedAt)));
  const lastDay = c?.visitDays?.[c.visitDays.length - 1];

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted">
            {c.ticket && (
              <>
                <Link to={`/tickets/${c.ticket.id}`} className="link">
                  Work Order {c.ticket.ticketNo}
                </Link>
                {c.ticket.projectId && (
                  <>
                    {' · '}
                    {c.ticket.projectKey ? (
                      <Link to={`/projects/${c.ticket.projectKey}`} className="link" title="Project 360° Dashboard">
                        Project {c.ticket.projectName ?? c.ticket.projectId}
                      </Link>
                    ) : (
                      <span>Project {c.ticket.projectName ?? c.ticket.projectId}</span>
                    )}
                  </>
                )}
                {c.ticket.serialNo && (
                  <>
                    {' · '}
                    <Link to={`/serials/${encodeURIComponent(c.ticket.serialNo)}`} className="link" title="Serial number and warranty">
                      Serial {c.ticket.serialNo}
                      {c.ticket.warrantyStatus ? ` (${c.ticket.warrantyStatus})` : ''}
                    </Link>
                  </>
                )}
              </>
            )}
          </p>
          <h1>
            <span className="mono">{c.callNo}</span> {c.subject}
          </h1>
          <div className="row-actions">
            <span className={CALL_STATUS_BADGE[c.status] ?? 'badge'}>{c.status}</span>
            <span className={PRIORITY_BADGE[c.priority] ?? 'badge'}>{c.priority}</span>
            <span className="badge badge-grey">{c.callType}</span>
            <span className={c.coverage === 'Chargeable' ? 'badge badge-amber' : 'badge'}>{c.coverage}</span>
            {c.coverage === 'Chargeable' && <span className={c.approvalStatus === 'Approved' ? 'badge' : 'badge badge-amber'}>Approval: {c.approvalStatus}</span>}
          </div>
        </div>
        <div className="call-when card">
          <div className="muted small">Visit</div>
          <b>{c.scheduledDate ? `${shortDay(c.scheduledDate)}${c.slotStart ? `, ${c.slotStart}–${c.slotEnd}` : ', whole day'}` : 'Not scheduled'}</b>
          <div className="small">{lead ? `${lead.name}${c.engineers.length > 1 ? ` +${c.engineers.length - 1}` : ''}` : 'No engineer'}</div>
        </div>
      </div>

      {message && (
        <div className="alert alert-success" role="status">
          {message}
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <ReportCard callId={c.id} status={c.status} />

      {c.allowedMoves.length > 0 && (
        <div className="card move-bar">
          <span className="muted small">Move to:</span>
          {c.allowedMoves.map((m) => (
            <button key={m} type="button" className={`btn btn-small ${m === 'Cancelled' ? 'btn-danger' : m === 'Completed' ? '' : 'btn-secondary'}`} onClick={() => setMove(m)}>
              {c.status === 'Completed' && m === 'In Progress' ? 'Reopen' : m === 'Cancelled' ? 'Cancel call' : m === 'Completed' ? 'Complete' : m}
            </button>
          ))}
          {c.status === 'Pending Assignment' && c.can.assign && (
            <button type="button" className="btn btn-small" onClick={() => setTab('schedule')}>
              Schedule / assign
            </button>
          )}
          {canLeave && (
            <button type="button" className="btn btn-small btn-secondary" onClick={() => setLeaving(true)}>
              ⏸ Leave for today (work pending)
            </button>
          )}
          {c.can.assign && ['Scheduled', 'In Progress', 'Reschedule Required', 'Awaiting Material', 'Awaiting Approval'].includes(c.status) && (
            <button type="button" className={`btn btn-small${c.status === 'Reschedule Required' ? '' : ' btn-secondary'}`} onClick={() => setTab('schedule')}>
              📅 Reschedule
            </button>
          )}
        </div>
      )}
      {c.status === 'Reschedule Required' && (
        <div className="alert alert-warn" role="status">
          <b>Work pending: this visit needs a new date.</b>
          {lastDay && (
            <div className="small">
              {lastDay.reason} · Pending: {lastDay.pendingWork}
              {lastDay.note ? ` · ${lastDay.note}` : ''}
            </div>
          )}
          {c.can.assign && (
            <button type="button" className="btn btn-small" style={{ marginTop: 8 }} onClick={() => setTab('schedule')}>
              Choose a new date
            </button>
          )}
        </div>
      )}
      {leaving && <LeaveForm c={c} onDone={(t) => { setLeaving(false); done(t); }} onCancel={() => setLeaving(false)} />}
      {move && <MoveForm c={c} to={move} onDone={done} onCancel={() => setMove(null)} />}

      <nav className="tabs" aria-label="Call sections">
        {TABS.filter(([k]) => (k !== 'charges' || seeEstimate) && (k !== 'billing' || seeBilling)).map(([k, label]) => (
          <a key={k} href={`?tab=${k}`} className={tab === k ? 'active' : ''} onClick={(e) => { e.preventDefault(); setTab(k); }}>
            {label}
            {k === 'timeline' && <span className="count">{c.timeline.length}</span>}
          </a>
        ))}
      </nav>

      {tab === 'overview' && c.engineers.some((e) => e.isMe) && <TripCard callId={c.id} onChanged={load} />}
      {tab === 'overview' && <Tracking c={c} />}
      {tab === 'overview' && <Overview c={c} meta={meta} onSaved={() => done('Call updated.')} />}
      {tab === 'schedule' && (
        <div className="card">
          {c.can.assign && !['Completed', 'Cancelled'].includes(c.status) ? (
            <ScheduleForm
              callId={c.id}
              initial={{ scheduledDate: c.scheduledDate, slotStart: c.slotStart, slotEnd: c.slotEnd, leadId: lead?.id ?? null, helperIds: c.engineers.filter((e) => !e.isLead).map((e) => e.id) }}
              canOverbook={c.can.overbook}
              status={c.status}
              onDone={() => done('Schedule saved.')}
            />
          ) : (
            <dl className="kv">
              <dt>Date</dt>
              <dd>{c.scheduledDate ? shortDay(c.scheduledDate) : '—'}</dd>
              <dt>Time</dt>
              <dd>{c.slotStart ? `${c.slotStart}–${c.slotEnd}` : 'Whole day'}</dd>
              <dt>Engineers</dt>
              <dd>{c.engineers.map((e) => `${e.name}${e.isLead ? ' (lead)' : ''}`).join(', ') || '—'}</dd>
            </dl>
          )}
        </div>
      )}
      {tab === 'schedule' && <VisitHistory c={c} />}
      {tab === 'charges' && seeEstimate && <Charges c={c} meta={meta} onSaved={(t) => done(t)} />}
      {tab === 'billing' && seeBilling && <Billing c={c} meta={meta} onSaved={() => done('Billing saved.')} />}
      {tab === 'timeline' && <Timeline c={c} onAdded={load} />}
    </>
  );
}

// ---- Status move form ------------------------------------------------------------------------

function MoveForm({ c, to, onDone, onCancel }: { c: Call; to: string; onDone: (t: string) => void; onCancel: () => void }) {
  const [note, setNote] = useState('');
  const [workDone, setWorkDone] = useState('');
  const [actual, setActual] = useState(c.approvedAmount ? String(c.approvedAmount) : c.estimatedTotal ? String(c.estimatedTotal) : '');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const reopen = c.status === 'Completed' && to === 'In Progress';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFields({});
    setError('');
    try {
      await api('POST', `/calls/${c.id}/status`, { status: to, note, workDone, actualCharge: actual || null });
      onDone(reopen ? 'Work reopened.' : `Status changed to ${to}.`);
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        if (!Object.keys(err.fields).length) setError(err.message);
      } else setError('Could not reach the server.');
    }
  };

  return (
    <form className="card form" onSubmit={submit} noValidate>
      <h2 className="section-title">{reopen ? 'Reopen the work' : `${c.status} → ${to}`}</h2>
      {to === 'Completed' && (
        <>
          <div className="field">
            <label htmlFor="workDone">
              Work done on site <span className="req">*</span>
            </label>
            <textarea id="workDone" rows={3} value={workDone} onChange={(e) => setWorkDone(e.target.value)} />
            {fields.workDone && <p className="error">{fields.workDone}</p>}
          </div>
          {c.coverage === 'Chargeable' && (
            <div className="field">
              <label htmlFor="actual">
                Actual charge (₹) <span className="req">*</span>
              </label>
              <input id="actual" type="number" min={0} step="0.01" value={actual} onChange={(e) => setActual(e.target.value)} />
              <p className="hint">Approved: {c.approvedAmount ? formatMoney(c.approvedAmount) : '—'}. Completing does not create an invoice; Accounts does that under Billing.</p>
              {fields.actualCharge && <p className="error">{fields.actualCharge}</p>}
            </div>
          )}
        </>
      )}
      <div className="field">
        <label htmlFor="moveNote">
          {to === 'Cancelled' ? 'Reason for cancelling' : reopen ? 'Why is the work reopened?' : 'Note (optional)'}
          {(to === 'Cancelled' || reopen) && <span className="req"> *</span>}
        </label>
        <textarea id="moveNote" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        {fields.note && <p className="error">{fields.note}</p>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="submit" className={`btn ${to === 'Cancelled' ? 'btn-danger' : ''}`}>
          {reopen ? 'Reopen' : `Move to ${to}`}
        </button>
        <button type="button" className="link-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---- Overview (details, contact, material) --------------------------------------------------------

const LEAVE_REASONS = ['More time needed', 'Customer not available', 'Material needed', 'Site not ready', 'Other'];

/** Stop for today with work pending: what was done, what is left. The office then gives a new date. */
function LeaveForm({ c, onDone, onCancel }: { c: Call; onDone: (text: string) => void; onCancel: () => void }) {
  const [f, setF] = useState({ reason: '', workDone: '', pendingWork: '', note: '' });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    try {
      await api('POST', `/calls/${c.id}/leave`, f);
      onDone('Saved. The office will give a new date for the pending work.');
    } catch (err) {
      setFields(err instanceof ApiError ? (Object.keys(err.fields).length ? err.fields : { form: err.message }) : { form: 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };
  const e2 = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);
  return (
    <form className="card form" onSubmit={save} noValidate>
      <h2 className="section-title">Leave for today: work pending</h2>
      <div className="field">
        <label htmlFor="lReason">
          Why is it not finished? <span className="req">*</span>
        </label>
        <select id="lReason" value={f.reason} onChange={(x) => setF({ ...f, reason: x.target.value })}>
          <option value="">Choose…</option>
          {LEAVE_REASONS.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        {e2('reason')}
      </div>
      <div className="field">
        <label htmlFor="lDone">
          Work done today {c.status === 'In Progress' && <span className="req">*</span>}
        </label>
        <textarea id="lDone" rows={2} placeholder="e.g. Cabled 12 of 24 cameras" value={f.workDone} onChange={(x) => setF({ ...f, workDone: x.target.value })} />
        {e2('workDone')}
      </div>
      <div className="field">
        <label htmlFor="lPending">
          Still to do <span className="req">*</span>
        </label>
        <textarea id="lPending" rows={2} placeholder="e.g. Cable 12 cameras, configure NVR" value={f.pendingWork} onChange={(x) => setF({ ...f, pendingWork: x.target.value })} />
        {e2('pendingWork')}
      </div>
      <div className="field">
        <label htmlFor="lNote">Note for the office</label>
        <input id="lNote" type="text" placeholder="e.g. Need ladder, customer free after 2 pm" value={f.note} onChange={(x) => setF({ ...f, note: x.target.value })} />
      </div>
      {e2('form')}
      <p className="hint">The call moves to Reschedule Required; the coordinator gets a notification and gives the next date.</p>
      <div className="form-actions">
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'Saving…' : 'Save and leave for today'}
        </button>
        <button type="button" className="link-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Day-by-day work log and every reschedule. */
function VisitHistory({ c }: { c: Call }) {
  if (!c.visitDays.length && !c.reschedules.length) return null;
  const when = (d: string | null, slot: string) => (d ? `${shortDay(d)}${slot ? `, ${slot}` : ''}` : 'no date');
  return (
    <div className="card">
      <h2 className="section-title">
        Visit history {c.reschedules.length > 0 && <span className="count">Rescheduled {c.reschedules.length}×</span>}
      </h2>
      {c.visitDays.length > 0 && (
        <>
          <h3 className="small">Days worked (left with work pending)</h3>
          <ul className="visit-days">
            {c.visitDays.map((d) => (
              <li key={d.id}>
                <b>{shortDay(d.visitDate)}</b> · {d.engineerNames} · {d.reason}
                {d.workDone && <div className="small">Done: {d.workDone}</div>}
                <div className="small">Pending: {d.pendingWork}</div>
                {d.note && <div className="muted small">{d.note}</div>}
              </li>
            ))}
          </ul>
        </>
      )}
      {c.reschedules.length > 0 && (
        <table className="child-table">
          <thead>
            <tr>
              <th>From</th>
              <th>To</th>
              <th>Asked by</th>
              <th>Reason</th>
              <th>By</th>
            </tr>
          </thead>
          <tbody>
            {c.reschedules.map((r) => (
              <tr key={r.id}>
                <td>{when(r.fromDate, r.fromSlot)}</td>
                <td>{when(r.toDate, r.toSlot)}</td>
                <td>{r.requestedBy}</td>
                <td>{r.reason}</td>
                <td className="small">
                  {r.byName ?? ''}
                  <div className="muted">{new Date(r.createdAt).toLocaleDateString('en-IN')}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Site location, who is on the way, and the customer's tracking link. */
function Tracking({ c }: { c: Call }) {
  const [share, setShare] = useState<ShareLink | null>(null);
  const [err, setErr] = useState('');
  const hasPin = c.site?.latitude != null;
  const open = !['Completed', 'Cancelled'].includes(c.status);
  const getLink = async (reset = false) => {
    setErr('');
    try {
      setShare(await api<ShareLink>(reset ? 'POST' : 'GET', `/calls/${c.id}/track-link${reset ? '/reset' : ''}`));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Could not get the link.');
    }
  };
  const tt = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '');
  return (
    <div className="card tracking-card">
      <div className="section-head">
        <h2 className="section-title">Location &amp; tracking</h2>
      </div>
      <p className="small">
        {hasPin ? (
          <>📍 Site location: {c.site?.locationSource}{c.site?.locationSetAt ? `, ${new Date(c.site.locationSetAt).toLocaleDateString('en-IN')}` : ''} · geo-fence {c.site?.geofenceM} m</>
        ) : (
          <span className="warn">
            No site location yet. <Link to={`/customers/${c.customerId}/sites/${c.siteId}/edit`}>Ask the customer for it</Link> (the engineer can also save it at the site).
          </span>
        )}
      </p>
      {c.engineers.length > 0 && (
        <ul className="trip-list">
          {c.engineers.map((e) => (
            <li key={e.id}>
              <strong>{e.name}</strong>
              {e.isLead ? ' (lead)' : ''}:{' '}
              {e.reachedAt
                ? `reached ${tt(e.reachedAt)}${e.reachedDistanceM != null ? `, ${e.reachedDistanceM >= 1000 ? `${(e.reachedDistanceM / 1000).toFixed(1)} km` : `${e.reachedDistanceM} m`} from pin` : ''}`
                : e.onTheWayAt
                  ? `on the way since ${tt(e.onTheWayAt)}`
                  : 'not started'}
              {' · '}
              {e.verification ? (
                <>
                  <VerifyBadge v={e.verification.status} reviewed={e.verification.reviewed} />
                  {e.verification.distanceM != null && <span className="small muted"> {e.verification.distanceM} m from site</span>}
                </>
              ) : e.lystlocId ? (
                <span className="small muted">Lystloc {e.lystlocId}: waiting for check-in</span>
              ) : (
                <span className="small tone-warn">no Lystloc ID</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && !share && (
        <button type="button" className="btn btn-secondary btn-small" onClick={() => void getLink()}>
          📲 Customer tracking link
        </button>
      )}
      {share && (
        <>
          <ShareBox title="Send this to the customer" link={share} note="The customer sees the visit status, and the engineer on the map only while on the way. The link stops 24 hours after the visit ends." />
          {c.can.write && (
            <button type="button" className="link-btn small" onClick={() => window.confirm('Make a new link? The old link stops working.') && void getLink(true)}>
              Make a new link (old one stops)
            </button>
          )}
        </>
      )}
      {err && <p className="error">{err}</p>}
    </div>
  );
}

function Overview({ c, meta, onSaved }: { c: Call; meta: Meta | null; onSaved: () => void }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [form, setForm] = useState({
    subject: c.subject, description: c.description, contactId: c.contactId ? String(c.contactId) : '', priority: c.priority,
    estHours: c.estHours ? String(c.estHours) : '', materialStatus: c.materialStatus, materialNotes: c.materialNotes, erpnextVisitRef: c.erpnextVisitRef,
  });
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});

  useEffect(() => {
    api<CustomerDetailData>('GET', `/customers/${c.customerId}`).then((d) => setContacts(d.contacts)).catch(() => undefined);
  }, [c.customerId]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setFields({});
    try {
      await api('PUT', `/calls/${c.id}`, { ...form, contactId: form.contactId ? Number(form.contactId) : null, coordinatorId: c.coordinatorId });
      setEditing(false);
      onSaved();
    } catch (err) {
      setFields(err instanceof ApiError ? err.fields : { form: 'Could not reach the server.' });
    }
  };
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const err = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);
  const mapUrl = c.site?.latitude && c.site?.longitude ? `https://www.google.com/maps/search/?api=1&query=${c.site.latitude},${c.site.longitude}` : null;

  return (
    <div className="detail-grid" style={{ marginTop: 0 }}>
      <div className="card">
        <div className="section-head">
          <h2 className="section-title">Customer &amp; site</h2>
        </div>
        <dl className="kv">
          <dt>Customer</dt>
          <dd>
            <Link to={`/customers/${c.customerId}`}>{c.customer?.customerName}</Link>
            {c.customer?.status === 'Blocked' && <span className="badge badge-red" style={{ marginLeft: 6 }}>Blocked</span>}
          </dd>
          <dt>Site</dt>
          <dd>
            {c.site?.siteName} <span className="muted small">{c.site?.siteCode}</span>
            <div className="muted small">
              {c.site?.address}, {c.site?.city} · {c.site?.zone}
            </div>
            {mapUrl && (
              <a href={mapUrl} target="_blank" rel="noreferrer" className="small">
                Open in Google Maps
              </a>
            )}
            {c.site?.accessNotes && <div className="small">Access: {c.site.accessNotes}</div>}
          </dd>
          <dt>Contact</dt>
          <dd>
            {c.contact ? (
              <>
                {c.contact.contactName} {c.contact.mobile && <a href={`tel:${c.contact.mobile}`}>{c.contact.mobile}</a>}
              </>
            ) : (
              '—'
            )}
          </dd>
          <dt>Category</dt>
          <dd>
            {c.categoryName} {c.skillName && <span className="muted small">(skill: {c.skillName})</span>}
          </dd>
          <dt>Coordinator</dt>
          <dd>{c.coordinatorName ?? '—'}</dd>
          {c.parentCall && (
            <>
              <dt>Follow-up of</dt>
              <dd>
                <Link to={`/calls/${c.parentCall.id}`}>{c.parentCall.callNo}</Link>
              </dd>
            </>
          )}
          {c.followUps.length > 0 && (
            <>
              <dt>Follow-ups</dt>
              <dd>
                {c.followUps.map((f) => (
                  <div key={f.id}>
                    <Link to={`/calls/${f.id}`}>{f.callNo}</Link> <span className="muted small">{f.status}</span>
                  </div>
                ))}
              </dd>
            </>
          )}
          {c.completedAt && (
            <>
              <dt>Completed</dt>
              <dd>
                {formatDateTime(c.completedAt)}
                {c.completedByName && <span className="muted"> · by {c.completedByName}</span>}
                <div className="small">{c.workDone}</div>
              </dd>
            </>
          )}
          {c.cancelReason && (
            <>
              <dt>Cancelled</dt>
              <dd>{c.cancelReason}</dd>
            </>
          )}
        </dl>
        {c.status === 'Completed' && (
          <Link to={`/calls/new?parentCallId=${c.id}`} className="btn btn-secondary btn-small">
            + Plan a follow-up visit
          </Link>
        )}
      </div>

      <div className="card">
        <div className="section-head">
          <h2 className="section-title">Job details</h2>
          {c.can.write && !editing && c.status !== 'Cancelled' && (
            <button type="button" className="link-btn" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
        </div>
        {!editing ? (
          <dl className="kv">
            <dt>Problem</dt>
            <dd className="pre">{c.description || '—'}</dd>
            <dt>Est. time</dt>
            <dd>{c.estHours ? `${c.estHours} h` : '—'}</dd>
            <dt>Material</dt>
            <dd>
              {c.materialStatus}
              {c.materialNotes && <div className="small">{c.materialNotes}</div>}
            </dd>
            <dt>ERPNext visit</dt>
            <dd>{c.erpnextVisitRef || <span className="muted">— (Phase 3)</span>}</dd>
          </dl>
        ) : (
          <form className="form" onSubmit={save} noValidate>
            <div className="field">
              <label htmlFor="subject">Subject</label>
              <input id="subject" type="text" maxLength={120} value={form.subject} onChange={(e) => set('subject', e.target.value)} />
              {err('subject')}
            </div>
            <div className="field">
              <label htmlFor="description">Problem / job details</label>
              <textarea id="description" rows={3} value={form.description} onChange={(e) => set('description', e.target.value)} />
            </div>
            <div className="field-row three">
              <div className="field">
                <label htmlFor="contactId">Contact</label>
                <select id="contactId" value={form.contactId} onChange={(e) => set('contactId', e.target.value)}>
                  <option value="">—</option>
                  {contacts.map((ct) => (
                    <option key={ct.id} value={ct.id}>
                      {ct.contactName} {ct.mobile && `(${ct.mobile})`}
                    </option>
                  ))}
                </select>
                {err('contactId')}
              </div>
              <div className="field">
                <label htmlFor="priority">Priority</label>
                <select id="priority" value={form.priority} onChange={(e) => set('priority', e.target.value)}>
                  {['P1', 'P2', 'P3', 'P4'].map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="estHours">Est. hours</label>
                <input id="estHours" type="number" min={0.25} step={0.25} value={form.estHours} onChange={(e) => set('estHours', e.target.value)} />
                {err('estHours')}
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="materialStatus">Material status</label>
                <select id="materialStatus" value={form.materialStatus} onChange={(e) => set('materialStatus', e.target.value)}>
                  {(meta?.materialStatuses ?? []).map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="materialNotes">Material needed</label>
                <input id="materialNotes" type="text" value={form.materialNotes} onChange={(e) => set('materialNotes', e.target.value)} placeholder="e.g. 2 x 4MP dome camera, 1 PoE switch" />
                {err('materialNotes')}
              </div>
            </div>
            <div className="field">
              <label htmlFor="erpnextVisitRef">ERPNext Maintenance Visit (if made by hand)</label>
              <input id="erpnextVisitRef" type="text" maxLength={140} value={form.erpnextVisitRef} onChange={(e) => set('erpnextVisitRef', e.target.value)} />
            </div>
            <div className="form-actions">
              <button type="submit" className="btn">
                Save
              </button>
              <button type="button" className="link-btn" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// ---- Charges and approval ----------------------------------------------------------------------

function Charges({ c, meta, onSaved }: { c: Call; meta: Meta | null; onSaved: (t: string) => void }) {
  const [rates, setRates] = useState<Rate[]>([]);
  const [lines, setLines] = useState<ChargeLine[]>(c.lines.map((l) => ({ ...l })));
  const [taxRate, setTaxRate] = useState(String(c.taxRate));
  const [chargeType, setChargeType] = useState(c.coverage === 'Chargeable' ? c.chargeType : 'Visit charge');
  const [coverage, setCoverage] = useState(c.coverage);
  const [reason, setReason] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [appr, setAppr] = useState({ status: 'Approved', approvedByName: c.contact?.contactName ?? '', method: 'Phone', approvedAmount: '', note: '' });
  const [apprFields, setApprFields] = useState<Record<string, string>>({});
  const setMethod = useCallback((v: string) => setAppr((a) => ({ ...a, method: v })), []);
  useValidDefault(false, appr.method, meta?.approvalMethods, setMethod);
  const editable = c.can.charges && c.status !== 'Cancelled' && c.invoiceStatus !== 'Invoiced';
  // "+ Add …" in the Charge Type / line type dropdowns (Admin: Dropdown Option write)
  const canAddOption = useCan('Dropdown Option', 'write');
  const [adding, setAdding] = useState<null | 'chargeType' | number>(null);
  const [added, setAdded] = useState<{ chargeTypes: string[]; chargeLineTypes: string[] }>({ chargeTypes: [], chargeLineTypes: [] });
  const chargeTypeList = [...new Set([...withSaved(meta?.chargeTypes ?? ['Visit charge', 'Quoted'], c.chargeType, !c.chargeType.startsWith('Free')), ...added.chargeTypes])];
  const lineTypeList = (v: string) => [...new Set([...withSaved(meta?.chargeLineTypes, v, true), ...added.chargeLineTypes])];

  useEffect(() => {
    api<{ rates: Rate[] }>('GET', '/rate-card').then((r) => setRates(r.rates.filter((x) => x.isActive))).catch(() => undefined);
  }, []);

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const amount = (l: ChargeLine) => r2(Number(l.qty || 0) * Number(l.rate || 0));
  const gross = r2(lines.filter((l) => l.lineType !== 'Discount').reduce((s, l) => s + amount(l), 0));
  const discount = r2(lines.filter((l) => l.lineType === 'Discount').reduce((s, l) => s + amount(l), 0));
  const taxable = r2(gross - discount);
  const tax = r2((taxable * Number(taxRate || 0)) / 100);
  const total = r2(taxable + tax);
  const setLine = (n: number, ch: Partial<ChargeLine>) => setLines((ls) => ls.map((l, i) => (i === n ? { ...l, ...ch } : l)));

  const save = async () => {
    setFields({});
    setError('');
    try {
      await api('PUT', `/calls/${c.id}/charges`, { chargeType, taxRate, lines: lines.map((l) => ({ lineType: l.lineType, description: l.description, qty: l.qty, rate: l.rate })), coverage, coverageReason: reason });
      onSaved('Charges saved.');
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        if (!Object.keys(err.fields).length) setError(err.message);
      } else setError('Could not reach the server.');
    }
  };
  const saveApproval = async (e: FormEvent) => {
    e.preventDefault();
    setApprFields({});
    try {
      await api('POST', `/calls/${c.id}/approval`, { ...appr, approvedAmount: appr.approvedAmount || null });
      onSaved(`Customer ${appr.status.toLowerCase()} the charge.`);
    } catch (err) {
      setApprFields(err instanceof ApiError ? (Object.keys(err.fields).length ? err.fields : { form: err.message }) : { form: 'Could not reach the server.' });
    }
  };

  return (
    <div className="card">
      {adding !== null && (
        <AddOptionDialog
          listKey={adding === 'chargeType' ? 'chargeTypes' : 'chargeLineTypes'}
          label={adding === 'chargeType' ? 'Charge Type' : 'Charge Line Type'}
          onCancel={() => setAdding(null)}
          onAdded={(v) => {
            if (adding === 'chargeType') {
              setAdded((a) => ({ ...a, chargeTypes: [...a.chargeTypes, v] }));
              setChargeType(v);
            } else {
              setAdded((a) => ({ ...a, chargeLineTypes: [...a.chargeLineTypes, v] }));
              setLine(adding, { lineType: v });
            }
            setAdding(null);
          }}
        />
      )}
      <div className="field-row three">
        <div className="field">
          <label htmlFor="coverage">Coverage</label>
          <select id="coverage" value={coverage} disabled={!editable} onChange={(e) => setCoverage(e.target.value)}>
            {['Warranty', 'AMC', 'Chargeable'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          {coverage !== c.coverage && (
            <input type="text" placeholder="Reason for changing coverage" aria-label="Reason for changing coverage" value={reason} onChange={(e) => setReason(e.target.value)} style={{ marginTop: 6 }} />
          )}
          {fields.coverageReason && <p className="error">{fields.coverageReason}</p>}
        </div>
        <div className="field">
          <label htmlFor="chargeType">Charge type</label>
          {coverage === 'Chargeable' ? (
            <select id="chargeType" value={chargeType} disabled={!editable} onChange={(e) => (e.target.value === ADD ? setAdding('chargeType') : setChargeType(e.target.value))}>
              {chargeTypeList.map((t) => (
                <option key={t}>{t}</option>
              ))}
              {canAddOption && (
                <option value={ADD} className="add-option">
                  + Add Charge Type…
                </option>
              )}
            </select>
          ) : (
            <input id="chargeType" type="text" readOnly value={coverage === 'AMC' ? 'Free (AMC)' : 'Free (Warranty)'} />
          )}
          {fields.chargeType && <p className="error">{fields.chargeType}</p>}
        </div>
        <div className="field">
          <label htmlFor="taxRate">GST %</label>
          <input id="taxRate" type="number" min={0} max={50} step="0.01" disabled={!editable} value={taxRate} onChange={(e) => setTaxRate(e.target.value)} />
          {fields.taxRate && <p className="error">{fields.taxRate}</p>}
        </div>
      </div>

      <table className="child-table charges">
        <thead>
          <tr>
            <th>Charge</th>
            <th>Description</th>
            <th>Qty</th>
            <th>Rate (₹)</th>
            <th className="num">Amount</th>
            <th aria-label="Remove" />
          </tr>
        </thead>
        <tbody>
          {lines.map((l, n) => (
            <tr key={n}>
              <td>
                <select aria-label={`Line ${n + 1} type`} value={l.lineType} disabled={!editable} onChange={(e) => (e.target.value === ADD ? setAdding(n) : setLine(n, { lineType: e.target.value }))}>
                  {lineTypeList(l.lineType).map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                  {canAddOption && (
                    <option value={ADD} className="add-option">
                      + Add type…
                    </option>
                  )}
                </select>
              </td>
              <td>
                <input type="text" aria-label={`Line ${n + 1} description`} value={l.description} disabled={!editable} onChange={(e) => setLine(n, { description: e.target.value })} />
              </td>
              <td>
                <input type="number" aria-label={`Line ${n + 1} qty`} min={0.01} step="0.01" value={l.qty} disabled={!editable} onChange={(e) => setLine(n, { qty: Number(e.target.value) })} />
                {fields[`lines.${n}.qty`] && <p className="error">{fields[`lines.${n}.qty`]}</p>}
              </td>
              <td>
                <input type="number" aria-label={`Line ${n + 1} rate`} min={0} step="0.01" value={l.rate} disabled={!editable} onChange={(e) => setLine(n, { rate: Number(e.target.value) })} />
                {fields[`lines.${n}.rate`] && <p className="error">{fields[`lines.${n}.rate`]}</p>}
              </td>
              <td className="num">
                {l.lineType === 'Discount' ? '−' : ''}
                {formatMoney(amount(l))}
              </td>
              <td>
                {editable && (
                  <button type="button" className="link-btn text-error" aria-label={`Remove line ${n + 1}`} onClick={() => setLines((ls) => ls.filter((_, i) => i !== n))}>
                    ✕
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4} className="num">Charges</td>
            <td className="num">{formatMoney(gross)}</td>
            <td />
          </tr>
          {discount > 0 && (
            <tr>
              <td colSpan={4} className="num">Discount</td>
              <td className="num">−{formatMoney(discount)}</td>
              <td />
            </tr>
          )}
          <tr>
            <td colSpan={4} className="num">Taxable amount</td>
            <td className="num">{formatMoney(taxable)}</td>
            <td />
          </tr>
          <tr>
            <td colSpan={4} className="num">GST {taxRate}%</td>
            <td className="num">{formatMoney(tax)}</td>
            <td />
          </tr>
          <tr className="total-row">
            <td colSpan={4} className="num">Total estimate</td>
            <td className="num">{formatMoney(total)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
      {fields.lines && <p className="error">{fields.lines}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {editable && (
        <div className="inline-add" style={{ margin: '8px 0 16px' }}>
          <select
            aria-label="Add from rate card"
            value=""
            onChange={(e) => {
              const r = rates.find((x) => String(x.id) === e.target.value);
              if (r) setLines((ls) => [...ls, { lineType: r.lineType, description: r.name, qty: 1, rate: r.rate }]);
            }}
          >
            <option value="">+ Add from Rate Card…</option>
            {rates.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} – {formatMoney(r.rate)} {r.unit}
              </option>
            ))}
          </select>
          <button type="button" className="link-btn" onClick={() => setLines((ls) => [...ls, { lineType: 'Visit charge', description: '', qty: 1, rate: 0 }])}>
            + Add blank line
          </button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={save}>
            Save charges
          </button>
        </div>
      )}
      {!editable && c.invoiceStatus === 'Invoiced' && <p className="hint">Invoiced: the estimate is locked.</p>}

      {c.coverage === 'Chargeable' && (
        <div className="approval-box">
          <h2 className="section-title">Customer approval</h2>
          {c.approvedAt ? (
            <p>
              <span className={c.approvalStatus === 'Approved' ? 'badge' : 'badge badge-red'}>{c.approvalStatus}</span>{' '}
              {c.approvedAmount ? formatMoney(c.approvedAmount) : ''} by <b>{c.approvedByName}</b> ({c.approvalMethod}), {formatDateTime(c.approvedAt)}
              {c.approvalNote && <span className="muted"> – {c.approvalNote}</span>}
            </p>
          ) : (
            <p className="muted">Not recorded yet. Work can't start until the customer approves the estimate.</p>
          )}
          {c.approvalStatus === 'Pending' && c.approvedAt && <p className="hint">The estimate changed after the last approval: approval is needed again.</p>}
          {c.can.approve && c.status !== 'Cancelled' && c.approvalStatus !== 'Approved' && (
            <form className="form" onSubmit={saveApproval} noValidate>
              <div className="field-row three">
                <div className="field">
                  <label htmlFor="apprStatus">Answer</label>
                  <select id="apprStatus" value={appr.status} onChange={(e) => setAppr({ ...appr, status: e.target.value })}>
                    <option>Approved</option>
                    <option>Rejected</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="apprBy">Approved by (customer)</label>
                  <input id="apprBy" type="text" value={appr.approvedByName} onChange={(e) => setAppr({ ...appr, approvedByName: e.target.value })} />
                  {apprFields.approvedByName && <p className="error">{apprFields.approvedByName}</p>}
                </div>
                <div className="field">
                  <label htmlFor="apprMethod">How</label>
                  <select id="apprMethod" value={appr.method} onChange={(e) => setAppr({ ...appr, method: e.target.value })}>
                    {(meta?.approvalMethods ?? []).map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                  {apprFields.method && <p className="error">{apprFields.method}</p>}
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="apprAmt">Approved amount (₹)</label>
                  <input id="apprAmt" type="number" min={0} step="0.01" placeholder={String(c.estimatedTotal)} value={appr.approvedAmount} onChange={(e) => setAppr({ ...appr, approvedAmount: e.target.value })} />
                  {apprFields.approvedAmount && <p className="error">{apprFields.approvedAmount}</p>}
                </div>
                <div className="field">
                  <label htmlFor="apprNote">Note</label>
                  <input id="apprNote" type="text" value={appr.note} onChange={(e) => setAppr({ ...appr, note: e.target.value })} />
                  {apprFields.note && <p className="error">{apprFields.note}</p>}
                </div>
              </div>
              {apprFields.form && <p className="error">{apprFields.form}</p>}
              <p className="hint">Attach the customer's WhatsApp / email / signed copy in Attachments (sidebar) as proof.</p>
              <button type="submit" className="btn">
                Record answer
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

// ---- Billing ---------------------------------------------------------------------------------------

function Billing({ c, meta, onSaved }: { c: Call; meta: Meta | null; onSaved: () => void }) {
  const [form, setForm] = useState({ actualCharge: c.actualCharge === null ? '' : String(c.actualCharge), invoiceStatus: c.invoiceStatus, invoiceRef: c.invoiceRef, paymentStatus: c.paymentStatus });
  const [fields, setFields] = useState<Record<string, string>>({});
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setFields({});
    try {
      await api('PUT', `/calls/${c.id}/billing`, { ...form, actualCharge: form.actualCharge || null });
      onSaved();
    } catch (err) {
      setFields(err instanceof ApiError ? (Object.keys(err.fields).length ? err.fields : { form: err.message }) : { form: 'Could not reach the server.' });
    }
  };
  const err = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);
  const amounts: [string, number | null][] = [
    ['Estimated', c.estimatedTotal],
    ['Approved', c.approvedAmount],
    ['Actual', c.actualCharge],
  ];
  return (
    <div className="card">
      <div className="amounts">
        {amounts.map(([k, v]) => (
          <div key={k}>
            <div className="muted small">{k}</div>
            <b>{v === null ? '—' : formatMoney(v)}</b>
          </div>
        ))}
        <div>
          <div className="muted small">Invoice</div>
          <b>{c.invoiceStatus}</b> {c.invoiceRef && <span className="mono small">{c.invoiceRef}</span>}
        </div>
        <div>
          <div className="muted small">Payment</div>
          <b>{c.paymentStatus}</b>
        </div>
      </div>
      {c.can.billing ? (
        <form className="form" onSubmit={save} noValidate>
          <div className="field-row">
            <div className="field">
              <label htmlFor="actualCharge">Actual charge (₹)</label>
              <input id="actualCharge" type="number" min={0} step="0.01" value={form.actualCharge} onChange={(e) => setForm({ ...form, actualCharge: e.target.value })} />
              {err('actualCharge')}
            </div>
            <div className="field">
              <label htmlFor="invoiceStatus">Invoice status</label>
              <select id="invoiceStatus" value={form.invoiceStatus} onChange={(e) => setForm({ ...form, invoiceStatus: e.target.value })}>
                {(meta?.invoiceStatuses ?? []).map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              {err('invoiceStatus')}
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="invoiceRef">ERPNext Sales Invoice no.</label>
              <input id="invoiceRef" type="text" maxLength={140} placeholder="e.g. ACC-SINV-2026-00012" value={form.invoiceRef} onChange={(e) => setForm({ ...form, invoiceRef: e.target.value })} />
              {err('invoiceRef')}
            </div>
            <div className="field">
              <label htmlFor="paymentStatus">Payment status</label>
              <select id="paymentStatus" value={form.paymentStatus} onChange={(e) => setForm({ ...form, paymentStatus: e.target.value })}>
                {(meta?.paymentStatuses ?? []).map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              {err('paymentStatus')}
            </div>
          </div>
          {err('form')}
          <p className="hint">The invoice is made in ERPNext; type its number here. Automatic ERPNext invoices come in Phase 3.</p>
          <button type="submit" className="btn">
            Save billing
          </button>
        </form>
      ) : (
        <p className="hint">Only roles with "Invoice &amp; payment" can change this.</p>
      )}
    </div>
  );
}

// ---- Timeline -----------------------------------------------------------------------------------

function Timeline({ c, onAdded }: { c: Call; onAdded: () => void }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api('POST', `/calls/${c.id}/activities`, { message: note });
      setNote('');
      onAdded();
    } catch (err) {
      setError(err instanceof ApiError ? err.fields.message ?? err.message : 'Could not reach the server.');
    }
  };
  return (
    <div className="card">
      {c.can.write && (
        <form className="inline-add" onSubmit={add} noValidate style={{ marginBottom: 12 }}>
          <input type="text" placeholder="Add a note…" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
          <button type="submit" className="btn btn-small">
            Add
          </button>
          {error && <p className="error">{error}</p>}
        </form>
      )}
      <ul className="timeline">
        {c.timeline.map((a) => (
          <li key={a.id} className={`tl-${a.activityType.replace(/\s+/g, '-').toLowerCase()}`}>
            <div className="tl-head">
              <span className="badge badge-grey">{a.activityType}</span>
              <span className="muted small">
                {formatDateTime(a.createdAt)} · {a.userName || a.username || 'System'}
              </span>
            </div>
            <div className="pre">{a.message}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Page with the form sidebar (Assigned To, files) and Comments / Activity. */
export function CallDetail() {
  const { callId } = useParams();
  return (
    <RecordShell recordKey="call" id={callId ? Number(callId) : null}>
      <CallDetailInner />
    </RecordShell>
  );
}
