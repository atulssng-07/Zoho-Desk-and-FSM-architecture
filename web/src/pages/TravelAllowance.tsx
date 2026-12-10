/** Travel allowance: road km base → site per visit, × rate per km. Approve, pay, export. */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, todayIST, type TravelClaim, type TravelList, type TravelSettings } from '../api';
import { useAuth, useCan } from '../App';
import { LocationEditor } from '../components/LocationEditor';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const STATUS_BADGE: Record<string, string> = { Pending: 'badge badge-amber', Approved: 'badge', Rejected: 'badge badge-red', Paid: 'badge badge-green' };
const METHOD_TEXT: Record<string, string> = { road: 'Road', estimated: 'Estimated', manual: 'Corrected' };
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const monthEnd = (d: string) => {
  const [y, m] = d.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export function TravelAllowance() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const today = todayIST();
  const from = params.get('from') ?? monthStart(today);
  const to = params.get('to') ?? monthEnd(today);
  const status = params.get('status') ?? '';
  const engineerId = params.get('engineerId') ?? '';
  const canApprove = useCan('Travel Allowance', 'approve');
  const canWrite = useCan('Travel Allowance', 'write');
  const own = user?.perms['Travel Allowance']?.read === 'own';

  const [data, setData] = useState<TravelList | null>(null);
  const [settings, setSettings] = useState<TravelSettings | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<TravelClaim | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const query = new URLSearchParams({ from, to, ...(status ? { status } : {}), ...(engineerId ? { engineerId } : {}) }).toString();
  const load = useCallback(() => {
    api<TravelList>('GET', `/travel/claims?${query}`)
      .then((d) => {
        setData(d);
        setPicked(new Set());
      })
      .catch((err) => setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not load.' }));
    api<TravelSettings>('GET', '/travel/settings').then(setSettings).catch(() => undefined);
  }, [query]);
  useEffect(load, [load]);

  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next);
  };

  const decide = async (st: 'Approved' | 'Rejected' | 'Paid' | 'Pending') => {
    const ids = [...picked];
    if (!ids.length) return;
    let note = '';
    if (st === 'Rejected') {
      note = window.prompt('Why are these claims rejected?') ?? '';
      if (note.trim().length < 5) return setMessage({ type: 'error', text: 'Write why the claims are rejected (at least 5 letters).' });
    }
    setBusy(true);
    try {
      const r = await api<{ updated: number }>('POST', '/travel/claims/decide', { ids, status: st, note });
      setMessage({ type: 'success', text: `${r.updated} claim${r.updated === 1 ? '' : 's'} → ${st}.` });
      load();
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof ApiError ? (err.fields.note ?? err.message) : 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };

  const recalc = async (c: TravelClaim) => {
    try {
      const r = await api<TravelClaim>('POST', `/travel/claims/${c.id}/recalculate`);
      setMessage({ type: 'success', text: `${c.callNo}: ${r.oneWayKm} km one way (${METHOD_TEXT[r.method]}).` });
      load();
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not recalculate.' });
    }
  };

  const pickable = (data?.items ?? []).filter((c) => c.status !== 'Paid');
  const allPicked = pickable.length > 0 && pickable.every((c) => picked.has(c.id));
  const pickedClaims = (data?.items ?? []).filter((c) => picked.has(c.id));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{own ? 'My Travel Allowance' : 'Travel Allowance'}</h1>
          <p className="muted">
            Road distance from the engineer&apos;s base to the site and back, × {settings ? rupees(settings.ratePerKm) : '…'} per km. Made when the engineer presses &quot;Reached site&quot;, and for everyone on the visit when the call is completed.
          </p>
        </div>
        <div className="head-actions">
          {!own && (
            <a className="btn btn-secondary" href={`/api/travel/claims?${query}&format=csv`}>
              Download CSV
            </a>
          )}
          {user?.isAdmin && (
            <button type="button" className="btn btn-secondary" onClick={() => setShowSettings((v) => !v)}>
              Settings
            </button>
          )}
        </div>
      </div>

      {settings && !settings.office && <div className="alert alert-warn">Set the office location in Settings: without it, distances can&apos;t be worked out for engineers with no base.</div>}
      {settings && settings.ratePerKm === 0 && <div className="alert alert-warn">The rate per km is ₹0. {user?.isAdmin ? 'Set it in Settings.' : 'Ask an Admin to set it.'}</div>}
      {message && (
        <div className={`alert ${message.type === 'error' ? 'alert-error' : 'alert-success'}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}

      {showSettings && settings && <SettingsForm settings={settings} onSaved={(text) => { setShowSettings(false); setMessage({ type: 'success', text }); load(); }} />}
      {editing && <AdjustForm claim={editing} onDone={(text) => { setEditing(null); if (text) setMessage({ type: 'success', text }); load(); }} />}

      <div className="filters">
        <label className="inline">
          From <input type="date" value={from} onChange={(e) => setFilter('from', e.target.value)} />
        </label>
        <label className="inline">
          To <input type="date" value={to} onChange={(e) => setFilter('to', e.target.value)} />
        </label>
        <select value={status} onChange={(e) => setFilter('status', e.target.value)} aria-label="Status">
          <option value="">Any status</option>
          {['Pending', 'Approved', 'Rejected', 'Paid'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        {!own && data && (
          <select value={engineerId} onChange={(e) => setFilter('engineerId', e.target.value)} aria-label="Engineer">
            <option value="">All engineers</option>
            {data.byEngineer.map((e) => (
              <option key={e.engineerId} value={e.engineerId}>
                {e.engineerName}
              </option>
            ))}
          </select>
        )}
      </div>

      {data && data.byEngineer.length > 0 && (
        <div className="travel-summary">
          {data.byEngineer.map((e) => (
            <button type="button" key={e.engineerId} className={`card travel-sum${String(e.engineerId) === engineerId ? ' active' : ''}`} onClick={() => setFilter('engineerId', String(e.engineerId) === engineerId ? '' : String(e.engineerId))}>
              <strong>{e.engineerName}</strong>
              <span>
                {e.visits} visit{e.visits === 1 ? '' : 's'} · {e.km} km
              </span>
              <b>{rupees(e.amount)}</b>
            </button>
          ))}
          <div className="card travel-sum total">
            <strong>Total</strong>
            <span>{data.totals.km} km</span>
            <b>{rupees(data.totals.amount)}</b>
          </div>
        </div>
      )}

      {canApprove && picked.size > 0 && (
        <div className="card move-bar">
          <span className="small">
            {picked.size} chosen · {rupees(pickedClaims.reduce((s, c) => s + c.amount, 0))}
          </span>
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void decide('Approved')}>
            Approve
          </button>
          <button type="button" className="btn btn-small btn-secondary" disabled={busy} onClick={() => void decide('Paid')}>
            Mark paid
          </button>
          <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => void decide('Rejected')}>
            Reject
          </button>
          <button type="button" className="btn btn-small btn-secondary" disabled={busy} onClick={() => void decide('Pending')}>
            Back to Pending
          </button>
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {canApprove && (
                <th>
                  <input type="checkbox" aria-label="Choose all" checked={allPicked} onChange={(e) => setPicked(e.target.checked ? new Set(pickable.map((c) => c.id)) : new Set())} />
                </th>
              )}
              <th>Date</th>
              {!own && <th>Engineer</th>}
              <th>Visit</th>
              <th>From → site</th>
              <th className="num">Round trip</th>
              <th className="num">Amount</th>
              <th>At site</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={10} className="empty">No travel claims for these dates.</td>
              </tr>
            )}
            {data?.items.map((c) => (
              <tr key={c.id}>
                {canApprove && (
                  <td>
                    {c.status !== 'Paid' && (
                      <input
                        type="checkbox"
                        aria-label={`Choose ${c.callNo} ${c.engineerName}`}
                        checked={picked.has(c.id)}
                        onChange={(e) =>
                          setPicked((p) => {
                            const n = new Set(p);
                            if (e.target.checked) n.add(c.id);
                            else n.delete(c.id);
                            return n;
                          })
                        }
                      />
                    )}
                  </td>
                )}
                <td>{new Date(`${c.visitDate}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</td>
                {!own && <td>{c.engineerName}</td>}
                <td>
                  <Link to={`/calls/${c.callId}`} className="mono">
                    {c.callNo}
                  </Link>
                  <div className="small">{c.customerName}</div>
                  <div className="muted small">
                    {c.siteName}, {c.city}
                  </div>
                </td>
                <td className="small">
                  {c.fromLabel || '—'}
                  <div className="muted">
                    {c.oneWayKm} km one way · {METHOD_TEXT[c.method]}
                  </div>
                  {c.adjustReason && <div className="muted">{c.adjustReason}</div>}
                </td>
                <td className="num">{c.roundTripKm} km</td>
                <td className="num">
                  <b>{rupees(c.amount)}</b>
                  <div className="muted small">× {rupees(c.ratePerKm)}</div>
                </td>
                <td className="small">{c.reachedAt ? `✓ ${new Date(c.reachedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}${c.reachedDistanceM != null ? ` · ${c.reachedDistanceM} m` : ''}` : <span className="warn">No GPS check-in</span>}</td>
                <td>
                  <span className={STATUS_BADGE[c.status]}>{c.status}</span>
                  {c.decisionNote && <div className="muted small">{c.decisionNote}</div>}
                </td>
                <td className="actions">
                  {canWrite && c.status === 'Pending' && (
                    <div className="row-actions">
                      <button type="button" className="link-btn" onClick={() => setEditing(c)}>
                        Correct km
                      </button>
                      <button type="button" className="link-btn" onClick={() => void recalc(c)}>
                        Recalculate
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function AdjustForm({ claim, onDone }: { claim: TravelClaim; onDone: (text: string) => void }) {
  const [km, setKm] = useState(String(claim.oneWayKm));
  const [reason, setReason] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<TravelClaim>('PUT', `/travel/claims/${claim.id}`, { oneWayKm: km, reason });
      onDone(`${claim.callNo} (${claim.engineerName}): ${r.roundTripKm} km round trip = ${rupees(r.amount)}.`);
    } catch (err) {
      setFields(err instanceof ApiError ? { ...err.fields, form: err.message } : { form: 'Could not save.' });
    }
  };
  return (
    <form className="card form" onSubmit={save}>
      <h2 className="section-title">
        Correct km: {claim.callNo}, {claim.engineerName}
      </h2>
      <div className="field-row">
        <div className="field">
          <label htmlFor="km">One-way km</label>
          <input id="km" type="number" min={0} max={2000} step={0.1} value={km} onChange={(e) => setKm(e.target.value)} />
          {fields.oneWayKm && <p className="error">{fields.oneWayKm}</p>}
        </div>
        <div className="field">
          <label htmlFor="reason">Reason</label>
          <input id="reason" type="text" maxLength={300} placeholder="e.g. Road closed, went via Haridwar" value={reason} onChange={(e) => setReason(e.target.value)} />
          {fields.reason && <p className="error">{fields.reason}</p>}
        </div>
      </div>
      <p className="hint">Round trip = 2 × one-way km, × {rupees(claim.ratePerKm)} per km.</p>
      {fields.form && !fields.oneWayKm && !fields.reason && <p className="error">{fields.form}</p>}
      <div className="form-actions">
        <button type="submit" className="btn">
          Save
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => onDone('')}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function SettingsForm({ settings, onSaved }: { settings: TravelSettings; onSaved: (text: string) => void }) {
  const [form, setForm] = useState({
    officeLabel: settings.officeLabel,
    officeLatitude: settings.office ? String(settings.office.lat) : '',
    officeLongitude: settings.office ? String(settings.office.lng) : '',
    ratePerKm: String(settings.ratePerKm),
    officePhone: settings.officePhone,
  });
  const [fields, setFields] = useState<Record<string, string>>({});
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setFields({});
    try {
      const r = await api<TravelSettings & { pendingUpdated: number }>('PUT', '/travel/settings', form);
      onSaved(`Travel settings saved.${r.pendingUpdated ? ` ${r.pendingUpdated} Pending claim${r.pendingUpdated === 1 ? '' : 's'} now use ${rupees(r.ratePerKm)} per km.` : ''}`);
    } catch (err) {
      setFields(err instanceof ApiError ? { ...err.fields, form: err.message } : { form: 'Could not save.' });
    }
  };
  return (
    <form className="card form" onSubmit={save}>
      <h2 className="section-title">Travel settings (Admin)</h2>
      <div className="field-row">
        <div className="field">
          <label htmlFor="ratePerKm">Rate per km (₹)</label>
          <input id="ratePerKm" type="number" min={0} max={1000} step={0.5} value={form.ratePerKm} onChange={(e) => setForm((f) => ({ ...f, ratePerKm: e.target.value }))} />
          {fields.ratePerKm && <p className="error">{fields.ratePerKm}</p>}
          <p className="hint">Paid on the round trip. Changing it updates Pending claims too.</p>
        </div>
        <div className="field">
          <label htmlFor="officePhone">Office phone (shown to customers on the tracking page)</label>
          <input id="officePhone" type="tel" value={form.officePhone} onChange={(e) => setForm((f) => ({ ...f, officePhone: e.target.value }))} />
          {fields.officePhone && <p className="error">{fields.officePhone}</p>}
        </div>
      </div>
      <div className="field">
        <label htmlFor="officeLabel">Office (default start point for engineers with no base)</label>
        <input id="officeLabel" type="text" maxLength={140} value={form.officeLabel} onChange={(e) => setForm((f) => ({ ...f, officeLabel: e.target.value }))} />
        {fields.officeLabel && <p className="error">{fields.officeLabel}</p>}
      </div>
      <LocationEditor
        latitude={form.officeLatitude}
        longitude={form.officeLongitude}
        errors={{ latitude: fields.officeLatitude }}
        allowClear={false}
        height={260}
        onChange={(la, lo) => setForm((f) => ({ ...f, officeLatitude: la, officeLongitude: lo }))}
      />
      {fields.form && Object.keys(fields).length === 1 && <p className="error">{fields.form}</p>}
      <div className="form-actions">
        <button type="submit" className="btn">
          Save settings
        </button>
      </div>
    </form>
  );
}
