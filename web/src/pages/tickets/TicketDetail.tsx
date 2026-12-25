/** 1.9 Ticket page: details, SLA, status moves, feedback and the timeline (1.11). */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { WhatsAppSend } from '../../components/WhatsAppSend';
import { api, ApiError, CALL_STATUS_BADGE, formatDate, formatDateTime, formatMoney, getMeta, PRIORITY_BADGE, shortDay, SLA_BADGE, STATUS_BADGE, type Meta, type Ticket } from '../../api';
import { Can, useCan } from '../../App';

const MOVE_LABEL: Record<string, string> = {
  Acknowledged: 'Acknowledge',
  'In Progress': 'In Progress',
  'Visit Required': 'Visit Required',
  'On Hold: Customer': 'Hold: Customer',
  'On Hold: Material': 'Hold: Material',
  Resolved: 'Resolve',
  Closed: 'Close',
  Cancelled: 'Cancel work order',
};

import { RecordShell } from '../../components/RecordShell';
import { FeedbackRequestPanel } from './FeedbackRequest';
import { ProjectInfoCard } from './ProjectInfo';
import { ErpSyncLine } from '../settings/ErpWoSync';

function TicketDetailInner() {
  const { ticketId } = useParams();
  const [t, setT] = useState<Ticket | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [move, setMove] = useState<string | null>(null);
  const [moveForm, setMoveForm] = useState({ note: '', resolutionType: '', resolutionNotes: '' });
  const [moveFields, setMoveFields] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{ serviceRating: number; experienceRating: number; comment: string; engineers: Record<number, number> }>({ serviceRating: 0, experienceRating: 0, comment: '', engineers: {} });
  const [wa, setWa] = useState<null | { kind?: 'created' | 'update' | 'feedback'; intro?: string }>(null);
  const [params, setParams] = useSearchParams();
  const [changeFb, setChangeFb] = useState(false);
  const canWa = useCan('Communication', 'whatsapp');
  const canFeedback = useCan('Customer Feedback', 'read');
  const [feedbackError, setFeedbackError] = useState('');
  const [note, setNote] = useState({ activityType: 'Note', message: '' });
  const [noteError, setNoteError] = useState('');

  const load = useCallback(
    () =>
      api<Ticket>('GET', `/tickets/${ticketId}`)
        .then(setT)
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the work order.')),
    [ticketId],
  );
  useEffect(() => {
    void load();
    getMeta().then(setMeta).catch(() => undefined);
  }, [load]);
  // Just logged: offer to tell the customer on WhatsApp
  useEffect(() => {
    if (params.get('wa') !== 'created') return;
    if (canWa) setWa({ kind: 'created', intro: 'Work Order logged. Let the customer know on WhatsApp.' });
    const next = new URLSearchParams(params);
    next.delete('wa');
    setParams(next, { replace: true });
  }, [params, setParams, canWa]);

  const startMove = (to: string) => {
    setMove(to);
    setMoveForm({ note: '', resolutionType: '', resolutionNotes: '' });
    setMoveFields({});
    setError('');
  };

  const doMove = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMoveFields({});
    setError('');
    try {
      await api('POST', `/tickets/${ticketId}/status`, { status: move, ...moveForm, resolutionType: moveForm.resolutionType || null });
      setMessage(`Status changed to ${move}.`);
      if (move === 'Resolved' && canWa) setWa({ kind: 'feedback', intro: 'Work Order resolved. Send the feedback link so the customer can rate the service and the engineer.' });
      setMove(null);
      await load();
    } catch (err) {
      if (err instanceof ApiError) {
        setMoveFields(err.fields);
        if (!Object.keys(err.fields).length) setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const saveFeedback = async (e: FormEvent) => {
    e.preventDefault();
    setFeedbackError('');
    try {
      await api('POST', `/tickets/${ticketId}/feedback`, {
        serviceRating: feedback.serviceRating || null,
        experienceRating: feedback.experienceRating || null,
        comment: feedback.comment,
        engineers: Object.entries(feedback.engineers).map(([engineerId, rating]) => ({ engineerId: Number(engineerId), rating })),
      });
      setMessage('Feedback recorded. The work order can now be closed.');
      setChangeFb(false);
      await load();
    } catch (err) {
      setFeedbackError(err instanceof ApiError ? Object.values(err.fields)[0] ?? err.message : 'Could not reach the server.');
    }
  };

  const addNote = async (e: FormEvent) => {
    e.preventDefault();
    setNoteError('');
    try {
      await api('POST', `/tickets/${ticketId}/activities`, note);
      setNote({ activityType: note.activityType, message: '' });
      await load();
    } catch (err) {
      setNoteError(err instanceof ApiError ? err.fields.message ?? err.message : 'Could not reach the server.');
    }
  };

  if (!t) return error ? <div className="alert alert-error">{error}</div> : <p className="loading">Loading…</p>;

  const open = !['Resolved', 'Closed', 'Cancelled'].includes(t.status);
  const editable = !['Closed', 'Cancelled'].includes(t.status) && t.canEdit;
  const reopen = (to: string) => (t.status === 'Resolved' || t.status === 'Closed') && to === 'In Progress';
  const moves = t.allowedMoves.filter((m) => !(t.status === 'Closed' && !t.canReopen));
  const r = (k: string) =>
    moveFields[k] ? (
      <p className="error" id={`${k}-error`}>
        {moveFields[k]}
      </p>
    ) : null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            <span className="mono">{t.ticketNo}</span> {t.subject}
          </h1>
          <div className="row-actions">
            <span className={STATUS_BADGE[t.status] ?? 'badge'}>{t.status}</span>
            <span className={PRIORITY_BADGE[t.priority] ?? 'badge'}>{t.priority}</span>
            <span className={SLA_BADGE[t.slaStatus] ?? 'badge'}>SLA: {t.slaStatus}</span>
            {t.reopenCount > 0 && <span className="badge badge-amber">Reopened {t.reopenCount}×</span>}
          </div>
        </div>
        <div className="head-actions">
          {t.canWork && canWa && (
            <button type="button" className="btn btn-whatsapp" onClick={() => setWa({})}>
              WhatsApp
            </button>
          )}
          {editable && (
            <Link to={`/tickets/${t.id}/edit`} className="btn btn-secondary">
              Edit work order
            </Link>
          )}
        </div>
      </div>
      {wa && <WhatsAppSend ticketId={t.id} kind={wa.kind} intro={wa.intro} onClose={() => setWa(null)} onSent={() => void load()} />}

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
      {t.customer?.status === 'Blocked' && (
        <div className="alert alert-warn" role="status">
          This customer is <b>Blocked</b> in ERPNext.
        </div>
      )}

      {/* Status moves */}
      {moves.length > 0 && (
        <div className="card move-bar">
          <span className="muted small">Move to:</span>
          {moves.map((m) => (
            <button
              key={m}
              type="button"
              className={`btn btn-small ${m === 'Cancelled' ? 'btn-danger' : m === 'Resolved' || m === 'Closed' ? '' : 'btn-secondary'}`}
              onClick={() => startMove(m)}
              disabled={m === 'Closed' && !t.feedbackAt}
              title={m === 'Closed' && !t.feedbackAt ? 'Record feedback first' : undefined}
            >
              {reopen(m) ? 'Reopen' : MOVE_LABEL[m] ?? m}
            </button>
          ))}
        </div>
      )}

      {move && (
        <form className="card form" onSubmit={doMove} noValidate>
          <h2 className="section-title">{reopen(move) ? 'Reopen work order' : `${t.status} → ${move}`}</h2>
          {move === 'Resolved' && (
            <>
              <div className="field">
                <label htmlFor="resolutionType">
                  Resolution Type <span className="req">*</span>
                </label>
                <select id="resolutionType" value={moveForm.resolutionType} onChange={(e) => setMoveForm({ ...moveForm, resolutionType: e.target.value })} aria-invalid={!!moveFields.resolutionType}>
                  <option value="">Choose…</option>
                  {(meta?.resolutionTypes ?? []).map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                {r('resolutionType')}
              </div>
              <div className="field">
                <label htmlFor="resolutionNotes">
                  Resolution Notes <span className="req">*</span>
                </label>
                <textarea id="resolutionNotes" rows={3} value={moveForm.resolutionNotes} onChange={(e) => setMoveForm({ ...moveForm, resolutionNotes: e.target.value })} aria-invalid={!!moveFields.resolutionNotes} />
                {r('resolutionNotes')}
              </div>
            </>
          )}
          <div className="field">
            <label htmlFor="moveNote">
              {move === 'Cancelled' ? 'Reason for cancelling' : reopen(move) ? 'What is still wrong?' : 'Note (optional)'}
              {(move === 'Cancelled' || reopen(move)) && <span className="req"> *</span>}
            </label>
            <textarea id="moveNote" rows={2} value={moveForm.note} onChange={(e) => setMoveForm({ ...moveForm, note: e.target.value })} aria-invalid={!!moveFields.note} />
            {r('note')}
          </div>
          {move === 'On Hold: Customer' && <p className="hint">The SLA clock pauses until the work order moves on.</p>}
          {move === 'On Hold: Material' && <p className="hint">The SLA clock keeps running (counts against us).</p>}
          <div className="form-actions">
            <button type="submit" className={`btn ${move === 'Cancelled' ? 'btn-danger' : ''}`} disabled={busy}>
              {busy ? 'Saving…' : reopen(move) ? 'Reopen' : `Move to ${move}`}
            </button>
            <button type="button" className="link-btn" onClick={() => setMove(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <ErpSyncLine key={`${t.id}-${t.status}-${t.priority}`} ticketId={t.id} />

      {/* Feedback, needed before closing */}
      {(t.feedbackAt || t.status === 'Resolved' || t.status === 'Closed') && (
        <section className="card" id="customer-feedback">
          <div className="section-head">
            <h2 className="section-title">Customer Feedback {t.feedbackAt ? '' : '(needed before closing)'}</h2>
          </div>
          {canFeedback && <FeedbackRequestPanel ticketId={t.id} onChanged={() => void load()} />}
          {t.feedbackAt && canFeedback && t.feedbackSource === 'Customer link' ? null : t.feedbackAt ? (
            <div className="fb-result">
              <div className="fb-row">
                <span>Service</span>
                <Stars n={t.feedbackRating} />
              </div>
              {t.feedbackExperience && (
                <div className="fb-row">
                  <span>Overall experience</span>
                  <Stars n={t.feedbackExperience} />
                </div>
              )}
              {t.engineerRatings.map((e) => (
                <div className="fb-row" key={e.engineerId}>
                  <span>Engineer · {e.name}</span>
                  <Stars n={e.rating} />
                </div>
              ))}
              {t.feedbackComment && <p className="fb-comment">“{t.feedbackComment}”</p>}
              <p className="muted small">
                {t.feedbackSource === 'Customer link' ? `Given by the customer from the link${t.feedbackBy ? ` (${t.feedbackBy})` : ''}` : `Entered by ${t.feedbackBy || 'staff'}`} · {formatDateTime(t.feedbackAt)}
              </p>
            </div>
          ) : (
            <p className="hint">Send the feedback link on WhatsApp — the customer answers on their phone — or enter what they said on the phone below.</p>
          )}
          {t.status === 'Resolved' && t.canWork && t.feedbackAt && !changeFb && (
            <button type="button" className="link-btn small" onClick={() => setChangeFb(true)}>
              Change feedback
            </button>
          )}
          {t.status === 'Resolved' && t.canWork && (!t.feedbackAt || changeFb) && (
            <form className="form fb-form" onSubmit={saveFeedback} noValidate>
              <h3 className="small">{t.feedbackAt ? 'Change feedback' : 'Enter feedback taken on the phone'}</h3>
              <RateRow label="Service" value={feedback.serviceRating} onChange={(n) => setFeedback({ ...feedback, serviceRating: n })} />
              <RateRow label="Overall experience" value={feedback.experienceRating} onChange={(n) => setFeedback({ ...feedback, experienceRating: n })} />
              {t.team.map((e) => (
                <RateRow key={e.id} label={`Engineer · ${e.name}`} value={feedback.engineers[e.id] ?? 0} onChange={(n) => setFeedback({ ...feedback, engineers: { ...feedback.engineers, [e.id]: n } })} />
              ))}
              <input type="text" maxLength={2000} placeholder="Customer's words (optional)" aria-label="Feedback comment" value={feedback.comment} onChange={(e) => setFeedback({ ...feedback, comment: e.target.value })} />
              <div className="form-actions">
                <button type="submit" className="btn btn-small">
                  {t.feedbackAt ? 'Update feedback' : 'Save feedback'}
                </button>
              </div>
              {feedbackError && <p className="error">{feedbackError}</p>}
            </form>
          )}
        </section>
      )}

      {t.projectId && <ProjectInfoCard ticketId={t.id} mismatchReason={t.projectMismatchReason} />}

      <div className="detail-grid">
        <div className="card">
          <h2 className="section-title">Issue</h2>
          <dl className="kv">
            <dt>Customer</dt>
            <dd>
              <Link to={`/customers/${t.customerId}`}>{t.customer?.customerName}</Link>
            </dd>
            <dt>Site</dt>
            <dd>
              {t.site?.siteName} <span className="muted small">{t.site?.siteCode}, {t.site?.city}</span>
              {t.site?.accessNotes && <div className="muted small">Access: {t.site.accessNotes}</div>}
            </dd>
            {t.floorName && (
              <>
                <dt>Floor</dt>
                <dd>{t.floorName}</dd>
              </>
            )}
            <dt>Contact</dt>
            <dd>
              {t.contact?.contactName} {t.contact?.mobile && <a href={`tel:${t.contact.mobile}`}>{t.contact.mobile}</a>}
            </dd>
            {(t.callerName || t.callerMobile) && (
              <>
                <dt>Caller</dt>
                <dd>
                  {t.callerName} {t.callerMobile && <a href={`tel:${t.callerMobile}`}>{t.callerMobile}</a>}
                </dd>
              </>
            )}
            <dt>Category</dt>
            <dd>
              {t.categoryName} › {t.subcategoryName}
            </dd>
            <dt>Source</dt>
            <dd>{t.source}</dd>
            {t.affectedCount !== null && (
              <>
                <dt>Devices / users affected</dt>
                <dd>{t.affectedCount}</dd>
              </>
            )}
            <dt>Assets</dt>
            <dd>
              {t.assets.length === 0 && <span className="muted">—</span>}
              {t.assets.map((a) => (
                <div key={a.id}>
                  <Link to={`/customers/${t.customerId}/assets/${a.id}/edit`} className="mono">
                    {a.assetCode}
                  </Link>{' '}
                  {a.category} · {a.brand} {a.modelNo} {a.locationDetail && <span className="muted small">– {a.locationDetail}</span>}
                </div>
              ))}
            </dd>
          </dl>
          <p className="pre">{t.description}</p>
        </div>

        <div className="card">
          <h2 className="section-title">SLA and coverage</h2>
          <dl className="kv">
            <dt>SLA policy</dt>
            <dd>{t.slaPolicyName}</dd>
            <dt>First response due</dt>
            <dd>
              {formatDateTime(t.responseDueAt)}
              {t.firstResponseAt ? <div className="muted small">Responded {formatDateTime(t.firstResponseAt)}</div> : null}
            </dd>
            <dt>Resolution due</dt>
            <dd>
              {formatDateTime(t.resolutionDueAt)}
              {t.slaPausedMinutes > 0 && <div className="muted small">Includes {t.slaPausedMinutes} min paused (On Hold: Customer)</div>}
              {t.holdStartedAt && <div className="muted small">Clock paused since {formatDateTime(t.holdStartedAt)}</div>}
            </dd>
            <dt>Coverage</dt>
            <dd>
              {t.coverage} {t.coverageOverridden && <span className="badge badge-amber">changed by hand</span>}
            </dd>
            <dt>AMC</dt>
            <dd>{t.amcNo ? <Link to={`/customers/${t.customerId}/amc/${t.amcId}`}>{t.amcNo}</Link> : <span className="muted">—</span>}</dd>
            <dt>Charge</dt>
            <dd>
              {t.chargeType}
              {t.serviceCharge !== null && <> · {formatMoney(t.serviceCharge)}</>}
            </dd>
            <dt>Agent</dt>
            <dd>{t.agentName ?? <span className="muted">Not assigned</span>}</dd>
            <dt>Site visit</dt>
            <dd>{t.visitNeeded ? 'Needed' : 'No'}</dd>
            <dt>Logged</dt>
            <dd>{formatDateTime(t.createdAt)}</dd>
            {t.resolvedAt && (
              <>
                <dt>Resolved</dt>
                <dd>
                  {formatDateTime(t.resolvedAt)} · {t.resolutionType}
                  <div className="muted small">{t.resolutionNotes}</div>
                </dd>
              </>
            )}
            {t.closedAt && (
              <>
                <dt>Closed</dt>
                <dd>{formatDate(t.closedAt.slice(0, 10))}</dd>
              </>
            )}
            {t.parentTicketId && (
              <>
                <dt>Related work order</dt>
                <dd>
                  <Link to={`/tickets/${t.parentTicketId}`}>{t.parentTicketNo}</Link>
                </dd>
              </>
            )}
            {t.serialNo && (
              <>
                <dt>Serial number</dt>
                <dd>
                  <Link to={`/serials/${encodeURIComponent(t.serialNo)}`} className="mono">
                    {t.serialNo}
                  </Link>
                  {t.serialInfo && (
                    <div className="small muted">
                      {t.serialInfo.itemName || t.serialInfo.itemCode} · {t.serialInfo.warrantyStatus}
                      {t.serialInfo.warrantyExpiry ? ` (till ${new Date(`${t.serialInfo.warrantyExpiry}T00:00:00`).toLocaleDateString('en-IN')})` : ''}
                      {t.serialInfo.deliveryNote ? ` · ${t.serialInfo.deliveryNote}` : ''}
                      {t.serialInfo.salesOrder ? ` · ${t.serialInfo.salesOrder}` : ''}
                      {t.serialInfo.ownership !== 'Matches' ? ` · ownership: ${t.serialInfo.ownership}` : ''} · checked {new Date(t.serialInfo.checkedAt).toLocaleDateString('en-IN')}
                    </div>
                  )}
                </dd>
              </>
            )}
            {t.fsmWoId && (
              <>
                <dt>Zoho FSM WO</dt>
                <dd>{t.fsmWoId}</dd>
              </>
            )}
          </dl>
        </div>
      </div>

      {/* Site visits (Call Planner) */}
      <div className="card" style={{ marginTop: 16 }}>
        <div className="section-head">
          <h2 className="section-title">Site visits {t.visits.length > 0 && <span className="count">{t.visits.length}</span>}</h2>
          {!['Resolved', 'Closed', 'Cancelled'].includes(t.status) && (
            <span className="head-actions">
              <Can doc="Service Call" action="assign">
                <Link to={`/tickets/${t.id}/assign`} className="btn btn-small">
                  + Assign engineer
                </Link>
              </Can>
              <Can doc="Service Call" action="create">
                <Link to={`/calls/new?ticketId=${t.id}`} className="btn btn-small btn-secondary">
                  Plan a visit (details)
                </Link>
              </Can>
            </span>
          )}
        </div>
        {t.visits.length === 0 ? (
          <p className="muted">{t.visitNeeded ? 'A site visit is needed but not planned yet.' : 'No site visit.'}</p>
        ) : (
          <ul className="file-list">
            {t.visits.map((v) => (
              <li key={v.id}>
                <Link to={`/calls/${v.id}`} className="mono">
                  {v.callNo}
                </Link>{' '}
                <span className={CALL_STATUS_BADGE[v.status] ?? 'badge'}>{v.status}</span>{' '}
                <span className="muted small">
                  {v.callType} · {v.scheduledDate ? `${shortDay(v.scheduledDate)}${v.slotStart ? ` ${v.slotStart}` : ''}` : 'not scheduled'}
                  {v.rescheduleCount ? ` · rescheduled ${v.rescheduleCount}× (last: ${v.lastReason})` : ''}
                </span>{' '}
                {v.reportId ? (
                  <Link to={`/service-reports/${v.reportId}`} className={`chip ${v.reportStatus === 'Verified' ? 'st-verified' : v.reportStatus === 'Submitted' ? 'st-submitted' : v.reportStatus === 'Rejected' ? 'st-rejected' : 'st-draft'}`} title="Service report">
                    📄 {v.reportNo} · {v.reportStatus === 'Submitted' ? 'to verify' : v.reportStatus?.toLowerCase()}
                  </Link>
                ) : v.status === 'Completed' ? (
                  <span className="chip chip-warn" title="Completed without a service report">No report</span>
                ) : null}{' '}
                {['Scheduled', 'In Progress', 'Reschedule Required', 'Awaiting Material', 'Awaiting Approval'].includes(v.status) && (
                  <Can doc="Service Call" action="assign">
                    <Link to={`/calls/${v.id}?tab=schedule`} className={`btn btn-small${v.status === 'Reschedule Required' ? '' : ' btn-secondary'}`}>
                      📅 Reschedule
                    </Link>
                  </Can>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Timeline */}
      <div className="card" style={{ marginTop: 16 }}>
        <h2 className="section-title">Timeline</h2>
        <form className="inline-add" onSubmit={addNote} noValidate style={{ marginBottom: 12 }} hidden={!t.canWork}>
          <select aria-label="Activity type" value={note.activityType} onChange={(e) => setNote({ ...note, activityType: e.target.value })}>
            {['Note', 'Call', 'WhatsApp', 'Email'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <input type="text" maxLength={5000} placeholder="Add a note, or what was said on the call…" aria-label="Note" value={note.message} onChange={(e) => setNote({ ...note, message: e.target.value })} />
          <button type="submit" className="btn btn-small">
            Add
          </button>
          {noteError && <p className="error">{noteError}</p>}
        </form>
        <ul className="timeline">
          {t.timeline.map((a) => (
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
        {!open && t.status === 'Closed' && !t.canReopen && (
          <p className="hint">Closed more than 7 days ago. A repeat complaint is a new work order with Related Work Order = {t.ticketNo}.</p>
        )}
      </div>
    </>
  );
}

/** Page with the form sidebar (Assigned To, files) and Comments / Activity. */
export function TicketDetail() {
  const { ticketId } = useParams();
  return (
    <RecordShell recordKey="ticket" id={ticketId ? Number(ticketId) : null}>
      <TicketDetailInner />
    </RecordShell>
  );
}

const RATE_LABELS = ['Very poor', 'Poor', 'OK', 'Good', 'Excellent'];

function Stars({ n }: { n: number | null }) {
  const v = n ?? 0;
  return (
    <span className="stars" aria-label={`${v} of 5`} title={RATE_LABELS[v - 1]}>
      {'★'.repeat(v)}
      <span className="stars-off">{'★'.repeat(5 - v)}</span> <span className="muted small">{v ? RATE_LABELS[v - 1] : ''}</span>
    </span>
  );
}

function RateRow({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <div className="fb-row">
      <span>{label}</span>
      <span className="star-pick" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button type="button" key={n} role="radio" aria-checked={value === n} className={n <= value ? 'on' : ''} title={RATE_LABELS[n - 1]} onClick={() => onChange(n)}>
            ★
          </button>
        ))}
        <span className="muted small">{value ? RATE_LABELS[value - 1] : ''}</span>
      </span>
    </div>
  );
}
