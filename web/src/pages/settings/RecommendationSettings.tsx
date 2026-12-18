/** Settings → Engineer Recommendation: scoring weights and override rules for Smart Engineer Recommendations. */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';

type Weights = { skill: number; level: number; experience: number; availability: number; workload: number; zone: number };
type Rec = { enabled: boolean; weights: Weights; allowCategoryOnly: boolean; allowOverride: boolean; requireReason: boolean; minScore: number };

const W: { key: keyof Weights; label: string; hint: string }[] = [
  { key: 'skill', label: 'Skill match', hint: 'Exact skill full, related ¾, category only ⅜' },
  { key: 'level', label: 'Skill level', hint: 'Beginner ¼ … Expert full' },
  { key: 'experience', label: 'Experience', hint: 'Years on the skill, or similar visits done (10 = full)' },
  { key: 'availability', label: 'Availability', hint: 'Free that day / time slot' },
  { key: 'workload', label: 'Low workload', hint: 'Fewer jobs that day = more points' },
  { key: 'zone', label: 'Same zone', hint: 'Engineer zone = site zone' },
];

export function RecommendationSettings() {
  const [r, setR] = useState<Rec | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api<Rec>('GET', '/settings/recommendation').then(setR).catch(() => undefined);
  }, []);
  if (!r) return <div className="muted">Loading…</div>;
  const total = W.reduce((a, x) => a + (Number(r.weights[x.key]) || 0), 0);
  const save = async () => {
    try {
      setR(await api<Rec>('PUT', '/settings/recommendation', r));
      setMsg({ ok: true, text: 'Saved. New recommendations use these rules at once.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Not saved.' });
    }
  };
  const setW = (k: keyof Weights, v: string) => setR({ ...r, weights: { ...r.weights, [k]: Number(v) } });
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Engineer Recommendation Settings</h1>
          <p className="muted">How engineers are ranked when you assign a work order or plan a visit.</p>
        </div>
      </div>
      <div className="card form">
        <label className="check-item">
          <input type="checkbox" checked={r.enabled} onChange={(e) => setR({ ...r, enabled: e.target.checked })} /> Enable skill-based recommendations
        </label>

        <h3 className="small" style={{ marginTop: 12 }}>Scoring weights (total must be 100)</h3>
        <div className="rec-weights">
          {W.map((x) => (
            <div className="field" key={x.key}>
              <label htmlFor={`w-${x.key}`}>{x.label}</label>
              <input id={`w-${x.key}`} type="number" min={0} max={100} value={r.weights[x.key]} onChange={(e) => setW(x.key, e.target.value)} />
              <p className="hint small">{x.hint}</p>
            </div>
          ))}
        </div>
        <p className={total === 100 ? 'small tone-good' : 'small text-error'}>Total: {total} / 100</p>

        <div className="field" style={{ maxWidth: 220 }}>
          <label htmlFor="minScore">Minimum score to be “Recommended”</label>
          <input id="minScore" type="number" min={0} max={100} value={r.minScore} onChange={(e) => setR({ ...r, minScore: Number(e.target.value) })} />
        </div>
        <label className="check-item">
          <input type="checkbox" checked={r.allowCategoryOnly} onChange={(e) => setR({ ...r, allowCategoryOnly: e.target.checked })} /> Count a category-only skill as qualified (e.g. CCTV skill for a CCTV › Camera job)
        </label>
        <label className="check-item">
          <input type="checkbox" checked={r.allowOverride} onChange={(e) => setR({ ...r, allowOverride: e.target.checked })} /> Allow assigning an engineer without the skill (needs the “Override skill recommendation” permission)
        </label>
        <label className="check-item">
          <input type="checkbox" checked={r.requireReason} disabled={!r.allowOverride} onChange={(e) => setR({ ...r, requireReason: e.target.checked })} /> Reason required for such an assignment
        </label>
        {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
        <div className="form-actions">
          <button type="button" className="btn" disabled={total !== 100} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
