/** 1.8 SLA Policy: add or edit, with one row per priority and a due-time check. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError, formatDateTime, type DueTimes, type SlaPolicy, type UserOption } from '../api';
import { useGoWithFlash } from '../App';

type Rule = {
  priority: string;
  responseHrs: string;
  resolutionHrs: string;
  businessHoursOnly: boolean;
  includeSaturday: boolean;
  escalateL1UserId: string;
  escalateL2UserId: string;
};
type Form = { policyName: string; isDefault: boolean; isActive: boolean; notes: string; rules: Rule[] };

// Starting times for a new policy - change them to your own
const STARTING: Rule[] = [
  { priority: 'P1', responseHrs: '2', resolutionHrs: '8', businessHoursOnly: false, includeSaturday: false, escalateL1UserId: '', escalateL2UserId: '' },
  { priority: 'P2', responseHrs: '4', resolutionHrs: '24', businessHoursOnly: true, includeSaturday: true, escalateL1UserId: '', escalateL2UserId: '' },
  { priority: 'P3', responseHrs: '8', resolutionHrs: '48', businessHoursOnly: true, includeSaturday: false, escalateL1UserId: '', escalateL2UserId: '' },
  { priority: 'P4', responseHrs: '24', resolutionHrs: '72', businessHoursOnly: true, includeSaturday: false, escalateL1UserId: '', escalateL2UserId: '' },
];

const nowLocal = () => {
  const d = new Date(Date.now() + 330 * 60_000);
  return d.toISOString().slice(0, 16);
};

export function SlaPolicyForm() {
  const { policyId } = useParams();
  const editing = !!policyId;
  const go = useGoWithFlash();
  const listUrl = '/sla';

  const [users, setUsers] = useState<UserOption[]>([]);
  const [current, setCurrent] = useState<SlaPolicy | null>(null);
  const [form, setForm] = useState<Form>({ policyName: '', isDefault: false, isActive: true, notes: '', rules: STARTING });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [check, setCheck] = useState({ priority: 'P2', start: nowLocal() });
  const [due, setDue] = useState<DueTimes | null>(null);
  const [dueError, setDueError] = useState('');

  useEffect(() => {
    Promise.all([api<UserOption[]>('GET', '/user-options'), editing ? api<SlaPolicy>('GET', `/sla-policies/${policyId}`) : Promise.resolve(null)])
      .then(([us, p]) => {
        setUsers(us);
        if (p) {
          setCurrent(p);
          setForm({
            policyName: p.policyName,
            isDefault: p.isDefault,
            isActive: p.isActive,
            notes: p.notes,
            rules: STARTING.map((s) => {
              const r = p.rules.find((x) => x.priority === s.priority);
              return r
                ? {
                    priority: r.priority, responseHrs: String(r.responseHrs), resolutionHrs: String(r.resolutionHrs),
                    businessHoursOnly: r.businessHoursOnly, includeSaturday: r.includeSaturday,
                    escalateL1UserId: String(r.escalateL1UserId), escalateL2UserId: String(r.escalateL2UserId),
                  }
                : s;
            }),
          });
        }
        setLoaded(true);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the page.'));
  }, [policyId, editing]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setRule = (n: number, change: Partial<Rule>) => setForm((f) => ({ ...f, rules: f.rules.map((r, i) => (i === n ? { ...r, ...change } : r)) }));

  /** Same escalation people on every priority, as a shortcut. */
  const copyEscalation = () => {
    const first = form.rules[0]!;
    setForm((f) => ({ ...f, rules: f.rules.map((r) => ({ ...r, escalateL1UserId: first.escalateL1UserId, escalateL2UserId: first.escalateL2UserId })) }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    const body = {
      ...form,
      rules: form.rules.map((r) => ({
        ...r,
        escalateL1UserId: r.escalateL1UserId ? Number(r.escalateL1UserId) : null,
        escalateL2UserId: r.escalateL2UserId ? Number(r.escalateL2UserId) : null,
      })),
    };
    try {
      if (editing) await api('PUT', `/sla-policies/${policyId}`, body);
      else await api('POST', '/sla-policies', body);
      go(listUrl, { type: 'success', text: editing ? 'SLA policy updated.' : 'SLA policy added.' });
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const runCheck = async () => {
    setDue(null);
    setDueError('');
    try {
      setDue(await api<DueTimes>('GET', `/sla/due?policyId=${policyId}&priority=${check.priority}&start=${encodeURIComponent(check.start)}`));
    } catch (err) {
      setDueError(err instanceof ApiError ? Object.values(err.fields)[0] ?? err.message : 'Could not reach the server.');
    }
  };

  const err = (key: string) =>
    fields[key] ? (
      <p className="error" id={`${key}-error`}>
        {fields[key]}
      </p>
    ) : null;
  const bad = (key: string) => ({ 'aria-invalid': !!fields[key], className: fields[key] ? 'invalid' : undefined });

  const userChoices = (selected: string) => users.filter((u) => u.isActive || String(u.id) === selected);

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted">
            <Link to={listUrl} className="link">
              ← SLA Policies
            </Link>
          </p>
          <h1>{editing ? `Edit ${current?.policyName ?? 'policy'}` : 'Add SLA policy'}</h1>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="card form form-wide" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="policyName">
            Policy Name <span className="req">*</span>
          </label>
          <input id="policyName" type="text" maxLength={80} placeholder="e.g. Standard, Premium AMC" value={form.policyName} onChange={(e) => set('policyName', e.target.value)} {...bad('policyName')} />
          {err('policyName')}
        </div>

        <fieldset className="gps">
          <legend>
            Times per priority <span className="req">*</span>
          </legend>
          <p className="hint">
            Hours count only in office hours (see Business hours) unless <b>Office hours only</b> is off: then the clock runs 24x7. Tick <b>Sat</b> to count
            Saturday for that priority. L1 is told at breach, L2 at 150% of the resolution time.
          </p>
          <div className="table-scroll">
            <table className="child-table sla-rules">
              <thead>
                <tr>
                  <th>Priority</th>
                  <th>First response (h)</th>
                  <th>Resolution (h)</th>
                  <th>Office hours only</th>
                  <th>Sat</th>
                  <th>Escalate L1 to</th>
                  <th>Escalate L2 to</th>
                </tr>
              </thead>
              <tbody>
                {form.rules.map((r, n) => {
                  const k = (f: string) => `rules.${r.priority}.${f}`;
                  return (
                    <tr key={r.priority}>
                      <td>
                        <b>{r.priority}</b>
                        {err(`rules.${r.priority}`)}
                      </td>
                      <td>
                        <input type="number" min={0.25} step={0.25} aria-label={`${r.priority} first response hours`} value={r.responseHrs} onChange={(e) => setRule(n, { responseHrs: e.target.value })} {...bad(k('responseHrs'))} />
                        {err(k('responseHrs'))}
                      </td>
                      <td>
                        <input type="number" min={0.25} step={0.25} aria-label={`${r.priority} resolution hours`} value={r.resolutionHrs} onChange={(e) => setRule(n, { resolutionHrs: e.target.value })} {...bad(k('resolutionHrs'))} />
                        {err(k('resolutionHrs'))}
                      </td>
                      <td className="center">
                        <input type="checkbox" aria-label={`${r.priority} office hours only`} checked={r.businessHoursOnly} onChange={(e) => setRule(n, { businessHoursOnly: e.target.checked, includeSaturday: e.target.checked && r.includeSaturday })} />
                        {!r.businessHoursOnly && <div className="muted small">24x7</div>}
                      </td>
                      <td className="center">
                        <input type="checkbox" aria-label={`${r.priority} include Saturday`} checked={r.includeSaturday} disabled={!r.businessHoursOnly} onChange={(e) => setRule(n, { includeSaturday: e.target.checked })} />
                      </td>
                      <td>
                        <select aria-label={`${r.priority} escalate L1 to`} value={r.escalateL1UserId} onChange={(e) => setRule(n, { escalateL1UserId: e.target.value })} {...bad(k('escalateL1UserId'))}>
                          <option value="">Choose…</option>
                          {userChoices(r.escalateL1UserId).map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.fullName || u.username}
                            </option>
                          ))}
                        </select>
                        {err(k('escalateL1UserId'))}
                      </td>
                      <td>
                        <select aria-label={`${r.priority} escalate L2 to`} value={r.escalateL2UserId} onChange={(e) => setRule(n, { escalateL2UserId: e.target.value })} {...bad(k('escalateL2UserId'))}>
                          <option value="">Choose…</option>
                          {userChoices(r.escalateL2UserId).map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.fullName || u.username}
                            </option>
                          ))}
                        </select>
                        {err(k('escalateL2UserId'))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button type="button" className="link-btn add-inline" onClick={copyEscalation}>
            Use P1's escalation people for all priorities
          </button>
        </fieldset>

        <div className="field">
          <label htmlFor="notes">Notes</label>
          <textarea id="notes" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} {...bad('notes')} />
          {err('notes')}
        </div>

        <div className="field check">
          <input id="isDefault" type="checkbox" checked={form.isDefault} disabled={!!current?.isDefault} onChange={(e) => set('isDefault', e.target.checked)} />
          <label htmlFor="isDefault">Default policy (used when a work order has no AMC)</label>
        </div>
        {current?.isDefault && <p className="hint">To change the default, open another policy and make it the default.</p>}
        {err('isDefault')}

        <div className="field check">
          <input id="isActive" type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} />
          <label htmlFor="isActive">Active (can be chosen on AMC contracts)</label>
        </div>
        {err('isActive')}

        <div className="form-actions">
          <button type="submit" className="btn" disabled={busy || !loaded}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add policy'}
          </button>
          <Link to={listUrl} className="link">
            Cancel
          </Link>
        </div>
      </form>

      {editing && (
        <div className="card form form-wide" style={{ marginTop: 16 }}>
          <h2 className="section-title">Check due times</h2>
          <p className="hint">Uses the saved policy, business hours and holidays. Save your changes first.</p>
          <div className="inline-add">
            <select aria-label="Priority to check" value={check.priority} onChange={(e) => setCheck({ ...check, priority: e.target.value })}>
              {['P1', 'P2', 'P3', 'P4'].map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
            <input type="datetime-local" aria-label="Work Order logged at" value={check.start} onChange={(e) => setCheck({ ...check, start: e.target.value })} />
            <button type="button" className="btn btn-small" onClick={runCheck}>
              Check
            </button>
          </div>
          {dueError && <p className="error">{dueError}</p>}
          {due && (
            <dl className="due-list">
              <dt>First response due</dt>
              <dd>{formatDateTime(due.responseDue)}</dd>
              <dt>Resolution due (L1 escalation)</dt>
              <dd>{formatDateTime(due.resolutionDue)}</dd>
              <dt>L2 escalation</dt>
              <dd>{formatDateTime(due.escalateL2At)}</dd>
            </dl>
          )}
        </div>
      )}
    </>
  );
}
