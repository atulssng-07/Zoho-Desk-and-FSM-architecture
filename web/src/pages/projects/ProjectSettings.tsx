/** Settings → Projects (ERPNext): is a project required on work orders; may a project of another customer be used. */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';

type S = { required: boolean; allowMismatch: boolean };

export function ProjectSettings() {
  const [s, setS] = useState<S | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api<S>('GET', '/settings/projects').then(setS).catch(() => undefined);
  }, []);
  if (!s) return <p className="loading">Loading…</p>;
  const save = async () => {
    try {
      setS(await api<S>('PUT', '/settings/projects', s));
      setMsg({ ok: true, text: 'Saved.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Not saved.' });
    }
  };
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Projects (ERPNext)</h1>
          <p className="muted">How the ERPNext project is used on work orders.</p>
        </div>
      </div>
      <div className="card form" style={{ maxWidth: 640 }}>
        <label className="check-item">
          <input type="checkbox" checked={s.required} onChange={(e) => setS({ ...s, required: e.target.checked })} /> Project required on every new work order
        </label>
        <label className="check-item">
          <input type="checkbox" checked={s.allowMismatch} onChange={(e) => setS({ ...s, allowMismatch: e.target.checked })} /> Allow a project of another customer (needs Write on Project and a reason)
        </label>
        <p className="hint small">Projects come from ERPNext (Projects → Sync). Existing work orders are not changed by these settings.</p>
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
