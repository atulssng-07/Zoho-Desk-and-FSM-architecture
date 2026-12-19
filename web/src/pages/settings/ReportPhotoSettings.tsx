/** Settings → Service Report Photos: which of the three photo categories an engineer must add. */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';

type Rules = { before: boolean; afterWhenDone: boolean; afterWhenChargeable: boolean; equipment: boolean };

export function ReportPhotoSettings() {
  const [r, setR] = useState<Rules | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api<Rules>('GET', '/settings/report-photos').then(setR).catch(() => undefined);
  }, []);
  if (!r) return <div className="muted">Loading…</div>;
  const save = async () => {
    try {
      setR(await api<Rules>('PUT', '/settings/report-photos', r));
      setMsg({ ok: true, text: 'Saved. Reports use these rules at once (already submitted reports are not changed).' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Not saved.' });
    }
  };
  const box = (k: keyof Rules, label: string) => (
    <label className="check-item">
      <input type="checkbox" checked={r[k]} onChange={(e) => setR({ ...r, [k]: e.target.checked })} /> {label}
    </label>
  );
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Service Report Photos</h1>
          <p className="muted">Engineers add photos under Before Service, After Service and Equipment / Installation. Choose which are required.</p>
        </div>
      </div>
      <div className="card form">
        {box('before', 'Before Service photo required on every report')}
        {box('afterWhenDone', 'After Service photo required when the work is done (Fully / Partially Operational, Temporarily Restored)')}
        {box('afterWhenChargeable', 'After Service photo required on chargeable visits')}
        {box('equipment', 'Equipment / Installation photo required on every report')}
        <p className="hint small">If a required photo cannot be taken, the engineer writes the reason. The report can then be submitted and the coordinator checks the exception when verifying.</p>
        {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
