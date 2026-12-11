/** Schedule / assign a call: date, time slot, lead and helpers, with engineer suggestions. */
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, todayIST, type Suggestion } from '../../api';

type Props = {
  callId: number;
  initial: { scheduledDate: string | null; slotStart: string | null; slotEnd: string | null; leadId: number | null; helperIds: number[] };
  canOverbook: boolean;
  /** 'Reschedule Required': work was left pending; the new date needs a reason */
  status?: string;
  onDone: () => void;
  onCancel?: () => void;
};

type Warning = { kind: string; message: string };

/** Sends a schedule; returns null when saved, or what needs the user's answer. */
export async function sendSchedule(callId: number, body: object): Promise<{ warnings?: Warning[]; overbook?: string; error?: string; fields?: Record<string, string> } | null> {
  try {
    await api('PUT', `/calls/${callId}/schedule`, body);
    return null;
  } catch (err) {
    if (err instanceof ApiError) {
      if (Array.isArray(err.data.warnings)) return { warnings: err.data.warnings as Warning[] };
      if (err.fields.overbookReason) return { overbook: err.fields.overbookReason };
      return { error: Object.keys(err.fields).length ? undefined : err.message, fields: err.fields };
    }
    return { error: 'Could not reach the server.' };
  }
}

export function ScheduleForm({ callId, initial, canOverbook, status, onDone, onCancel }: Props) {
  const [date, setDate] = useState(initial.scheduledDate ?? todayIST());
  const [wholeDay, setWholeDay] = useState(!initial.slotStart);
  const [start, setStart] = useState(initial.slotStart ?? '10:00');
  const [end, setEnd] = useState(initial.slotEnd ?? '12:00');
  const [lead, setLead] = useState<number | null>(initial.leadId);
  const [helpers, setHelpers] = useState<number[]>(initial.helperIds);
  const [list, setList] = useState<Suggestion[]>([]);
  const [warnings, setWarnings] = useState<Warning[] | null>(null);
  const [overbook, setOverbook] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [requestedBy, setRequestedBy] = useState('');
  const [why, setWhy] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!date) return;
    api<Suggestion[]>('GET', `/calls/${callId}/suggest?date=${date}`).then(setList).catch(() => setList([]));
  }, [callId, date]);

  const submit = async (e?: FormEvent, confirmWarnings = false) => {
    e?.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    const res = await sendSchedule(callId, {
      scheduledDate: date,
      slotStart: wholeDay ? null : start,
      slotEnd: wholeDay ? null : end,
      leadEngineerId: lead,
      helperIds: helpers,
      overbookReason: reason,
      confirmWarnings,
      requestedBy,
      reason: why,
    });
    setBusy(false);
    if (!res) return onDone();
    if (res.warnings) setWarnings(res.warnings);
    else if (res.overbook) setOverbook(res.overbook);
    else {
      setFields(res.fields ?? {});
      if (res.error) setError(res.error);
    }
  };

  const clear = async () => {
    if (!window.confirm('Remove the date and engineers? The call goes back to Pending Assignment.')) return;
    const res = await sendSchedule(callId, { scheduledDate: null, leadEngineerId: null });
    if (!res) onDone();
    else setError(res.error ?? 'Could not clear.');
  };

  const err = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);
  // A planned visit moving to another date/time (or work left pending) is a reschedule: who asked, why
  const newSlot = wholeDay ? '' : `${start}${end}`;
  const oldSlot = initial.slotStart ? `${initial.slotStart}${initial.slotEnd}` : '';
  const isReschedule = status === 'Reschedule Required' || (!!initial.scheduledDate && (date !== initial.scheduledDate || newSlot !== oldSlot));

  return (
    <form className="form" onSubmit={submit} noValidate>
      <div className="field-row three">
        <div className="field">
          <label htmlFor="sDate">
            Visit date <span className="req">*</span>
          </label>
          <input id="sDate" type="date" value={date} min={todayIST()} onChange={(e) => { setDate(e.target.value); setWarnings(null); setOverbook(null); }} />
          {err('scheduledDate')}
        </div>
        <div className="field">
          <label htmlFor="sStart">Time slot</label>
          <div className="inline-add">
            <input id="sStart" type="time" value={start} disabled={wholeDay} onChange={(e) => setStart(e.target.value)} aria-label="Slot start" />
            <span>–</span>
            <input type="time" value={end} disabled={wholeDay} onChange={(e) => setEnd(e.target.value)} aria-label="Slot end" />
          </div>
          <label className="check-item small">
            <input type="checkbox" checked={wholeDay} onChange={(e) => setWholeDay(e.target.checked)} /> Whole day (no fixed time)
          </label>
          {err('slotStart')}
          {err('slotEnd')}
        </div>
      </div>

      {isReschedule && (
        <div className="reschedule-box">
          <strong>Reschedule</strong>
          <div className="field-row">
            <div className="field">
              <label htmlFor="rBy">
                Asked by <span className="req">*</span>
              </label>
              <select id="rBy" value={requestedBy} onChange={(e) => setRequestedBy(e.target.value)} className={fields.requestedBy ? 'invalid' : undefined}>
                <option value="">Choose…</option>
                <option>Customer</option>
                <option>Engineer</option>
                <option>Office</option>
              </select>
              {err('requestedBy')}
            </div>
            <div className="field">
              <label htmlFor="rWhy">
                Reason <span className="req">*</span>
              </label>
              <input id="rWhy" type="text" maxLength={300} placeholder="e.g. Customer busy on Monday / work pending, 12 cameras left" value={why} onChange={(e) => setWhy(e.target.value)} className={fields.reason ? 'invalid' : undefined} />
              {err('reason')}
            </div>
          </div>
          <p className="hint">Engineers are told the new date. Every reschedule is kept in the call history.</p>
        </div>
      )}

      <table className="child-table suggest">
        <thead>
          <tr>
            <th>Lead</th>
            <th>Helper</th>
            <th>Engineer</th>
            <th>Skill</th>
            <th>Zone</th>
            <th>Jobs that day</th>
          </tr>
        </thead>
        <tbody>
          {list.map((e) => (
            <tr key={e.id} className={!e.available ? 'muted-row' : e.full ? 'warn-row' : ''}>
              <td>
                <input type="radio" name="lead" aria-label={`Lead: ${e.name}`} checked={lead === e.id} disabled={!e.available} onChange={() => { setLead(e.id); setHelpers((h) => h.filter((x) => x !== e.id)); }} />
              </td>
              <td>
                <input type="checkbox" aria-label={`Helper: ${e.name}`} checked={helpers.includes(e.id)} disabled={!e.available || lead === e.id} onChange={() => setHelpers((h) => (h.includes(e.id) ? h.filter((x) => x !== e.id) : [...h, e.id]))} />
              </td>
              <td>
                <b>{e.name}</b> {!e.available && <span className="badge badge-grey">{e.status}</span>}
                {e.canLead && <span className="badge badge-blue" style={{ marginLeft: 4 }}>Lead</span>}
                {e.designation && <div className="muted small">{e.designation}</div>}
              </td>
              <td>{e.skillLevel ? `Level ${e.skillLevel}` : <span className="muted">—</span>}</td>
              <td>{e.sameZone ? <b>{e.zone} ✓</b> : e.zone}</td>
              <td>
                {e.jobs} / {e.maxJobsPerDay} {e.full && <span className="badge badge-amber">Full</span>}
                {e.slots.filter((s) => s.start).map((s) => (
                  <div key={s.callNo} className="muted small">
                    {s.callNo} {s.start}–{s.end}
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Sorted by: available, skill for this category, same zone, fewest jobs that day.</p>
      {err('leadEngineerId')}
      {error && <p className="error" role="alert">{error}</p>}

      {warnings && (
        <div className="alert alert-warn" role="alert">
          <b>Please check:</b>
          <ul>
            {warnings.map((w, n) => (
              <li key={n}>{w.message}</li>
            ))}
          </ul>
          <button type="button" className="btn btn-small" onClick={() => submit(undefined, true)} disabled={busy}>
            Schedule anyway
          </button>
        </div>
      )}
      {overbook && (
        <div className="alert alert-warn" role="alert">
          <b>Over the daily limit.</b> {overbook}
          {canOverbook ? (
            <div className="inline-add" style={{ marginTop: 8 }}>
              <input type="text" placeholder="Reason to overbook, e.g. P1 at main gate" aria-label="Overbook reason" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button type="button" className="btn btn-small" onClick={() => submit(undefined, !!warnings)} disabled={busy || reason.trim().length < 5}>
                Overbook
              </button>
            </div>
          ) : (
            <p>Choose another engineer or day.</p>
          )}
        </div>
      )}

      <div className="form-actions">
        <button type="submit" className="btn" disabled={busy || !lead}>
          {busy ? 'Saving…' : isReschedule ? 'Reschedule' : initial.scheduledDate ? 'Save schedule' : 'Schedule'}
        </button>
        {onCancel && (
          <button type="button" className="link-btn" onClick={onCancel}>
            Cancel
          </button>
        )}
        <span className="spacer" />
        {initial.scheduledDate && (
          <button type="button" className="link-btn text-error" onClick={clear}>
            Remove schedule
          </button>
        )}
      </div>
    </form>
  );
}
