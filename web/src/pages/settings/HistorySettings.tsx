/** Settings → Work Order history: rules for "Repeated Complaint" in the Create Work Order history panel. */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';

type Rules = { minCount: number; days: number; exactSub: boolean; resolvedOnly: boolean; reopenSeparate: boolean };

export function HistorySettings() {
  const [r, setR] = useState<Rules | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api<Rules>('GET', '/settings/repeat-rules').then(setR).catch(() => undefined);
  }, []);
  if (!r) return <div className="muted">Loading…</div>;
  const save = async () => {
    try {
      setR(await api<Rules>('PUT', '/settings/repeat-rules', r));
      setMsg({ ok: true, text: 'Saved. The history panel uses the new rules at once.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Not saved.' });
    }
  };
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Work Order history: repeat complaints</h1>
          <p className="muted">When does the Create Work Order panel say &ldquo;Repeated Complaint&rdquo;?</p>
        </div>
      </div>
      <div className="card form">
        <div className="field-row">
          <div className="field">
            <label htmlFor="minCount">Repeat from (similar work orders)</label>
            <input id="minCount" type="number" min={1} max={50} value={r.minCount} onChange={(e) => setR({ ...r, minCount: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="days">Within the last (days)</label>
            <input id="days" type="number" min={1} max={3650} value={r.days} onChange={(e) => setR({ ...r, days: Number(e.target.value) })} />
          </div>
        </div>
        <label className="check-item">
          <input type="checkbox" checked={r.exactSub} onChange={(e) => setR({ ...r, exactSub: e.target.checked })} /> Same sub-category needed (off: same category is enough)
        </label>
        <label className="check-item">
          <input type="checkbox" checked={r.resolvedOnly} onChange={(e) => setR({ ...r, resolvedOnly: e.target.checked })} /> Count only resolved / closed work orders
        </label>
        <label className="check-item">
          <input type="checkbox" checked={r.reopenSeparate} onChange={(e) => setR({ ...r, reopenSeparate: e.target.checked })} /> Show reopened work orders separately
        </label>
        <p className="hint small">Similar = same site, same floor (when chosen), same category and sub-category. Cancelled work orders never count. &ldquo;Recurring problem&rdquo; = twice the repeat number over all time.</p>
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
