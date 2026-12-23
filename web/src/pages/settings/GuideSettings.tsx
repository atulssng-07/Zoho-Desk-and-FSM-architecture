/** Settings → Interface Customization → Module Instructions: edit the help box of every module (Admin). */
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../api';
import { ModuleInstructionBox, useGuides } from '../../components/PageNav';

type G = { key: string; module: string; title: string; summary: string; steps: string[]; notes: string[]; enabled: boolean; version: number; customised: boolean; hiddenBy: number; defaults: { title: string; summary: string; steps: string[]; notes: string[] } };
type Data = { enabled: boolean; defaultState: 'expanded' | 'collapsed'; guides: G[] };
type Draft = { title: string; summary: string; steps: string; notes: string; enabled: boolean; showAgain: boolean };

const toDraft = (g: G): Draft => ({ title: g.title, summary: g.summary, steps: g.steps.join('\n'), notes: g.notes.join('\n'), enabled: g.enabled, showAgain: false });
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export function GuideSettings() {
  const { reload } = useGuides();
  const [data, setData] = useState<Data | null>(null);
  const [key, setKey] = useState<string>('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');

  useEffect(() => {
    api<Data>('GET', '/settings/guides')
      .then((d) => {
        setData(d);
        setKey(d.guides[0]?.key ?? '');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load.'));
  }, []);
  const g = data?.guides.find((x) => x.key === key);
  useEffect(() => {
    if (g) setDraft(toDraft(g));
    setFields({});
    setMsg(null);
  }, [key, g?.version, g?.customised]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const out: Record<string, G[]> = {};
    for (const x of data?.guides ?? []) if (!filter || `${x.module} ${x.title}`.toLowerCase().includes(filter.toLowerCase())) (out[x.module] ??= []).push(x);
    return out;
  }, [data, filter]);

  if (error) return <div className="alert alert-error">{error}</div>;
  if (!data || !g || !draft) return <p className="loading">Loading…</p>;

  const call = async (fn: () => Promise<Data | { cleared: number }>, ok: string) => {
    setFields({});
    try {
      const r = await fn();
      if ('guides' in r) setData(r);
      setMsg({ ok: true, text: 'cleared' in r ? `${ok} (${r.cleared} choice${r.cleared === 1 ? '' : 's'} cleared).` : ok });
      reload();
    } catch (e) {
      if (e instanceof ApiError) setFields(e.fields);
      setMsg({ ok: false, text: e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Not saved.' });
    }
  };
  const save = () => call(() => api<Data>('PUT', `/settings/guides/${key}`, { title: draft.title, summary: draft.summary, steps: lines(draft.steps), notes: lines(draft.notes), enabled: draft.enabled, showAgain: draft.showAgain }), 'Guide saved.');

  return (
    <div className="gs">
      <div className="page-head">
        <div>
          <h1>Module Instructions</h1>
          <p className="muted">The help box at the top of each module. Users can collapse or hide it; their choice is kept per user.</p>
        </div>
      </div>

      <section className="card gs-global">
        <label className="check-item">
          <input type="checkbox" checked={data.enabled} onChange={(e) => void call(() => api<Data>('PUT', '/settings/guides', { enabled: e.target.checked, defaultState: data.defaultState }), e.target.checked ? 'Module instructions switched on.' : 'Module instructions switched off for everyone.')} /> Show module instructions
        </label>
        <label className="gs-default">
          New users see them
          <select value={data.defaultState} onChange={(e) => void call(() => api<Data>('PUT', '/settings/guides', { enabled: data.enabled, defaultState: e.target.value }), 'Default saved.')}>
            <option value="expanded">Expanded</option>
            <option value="collapsed">Collapsed (one line)</option>
          </select>
        </label>
        <button type="button" className="btn btn-small btn-secondary" onClick={() => window.confirm('Clear every user\'s collapsed / hidden choice for all modules?') && void call(() => api('POST', '/settings/guides/reset-prefs', {}), 'All users\' choices reset')}>
          Reset all users' choices
        </button>
      </section>

      <div className="gs-grid">
        <aside className="card gs-list" aria-label="Modules">
          <input type="search" placeholder="Find a module" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find a module" />
          {Object.entries(groups).map(([mod, list]) => (
            <div key={mod}>
              <div className="gs-mod">{mod}</div>
              {list.map((x) => (
                <button key={x.key} type="button" className={`gs-item${x.key === key ? ' on' : ''}`} onClick={() => setKey(x.key)} aria-current={x.key === key}>
                  <span>{x.title}</span>
                  <span className="gs-tags">
                    {!x.enabled && <span className="badge badge-grey">Off</span>}
                    {x.customised && <span className="badge badge-blue">Edited</span>}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </aside>

        <section className="card form gs-edit">
          <div className="gs-edit-head">
            <div>
              <h2 className="section-title">{g.module}</h2>
              <p className="muted small">
                {g.hiddenBy} user{g.hiddenBy === 1 ? '' : 's'} hid this guide · version {g.version}
              </p>
            </div>
            <label className="check-item">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> Show on this module
            </label>
          </div>
          <label className="field">
            <span>Title</span>
            <input type="text" maxLength={120} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} className={fields.title ? 'invalid' : undefined} />
            {fields.title && <p className="error">{fields.title}</p>}
          </label>
          <label className="field">
            <span>Short description</span>
            <textarea rows={2} maxLength={600} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} className={fields.summary ? 'invalid' : undefined} />
            {fields.summary && <p className="error">{fields.summary}</p>}
          </label>
          <label className="field">
            <span>Steps (one per line)</span>
            <textarea rows={6} value={draft.steps} onChange={(e) => setDraft({ ...draft, steps: e.target.value })} className={fields.steps ? 'invalid' : undefined} />
            {fields.steps && <p className="error">{fields.steps}</p>}
          </label>
          <label className="field">
            <span>Important notes (one per line)</span>
            <textarea rows={3} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
          </label>
          <label className="check-item">
            <input type="checkbox" checked={draft.showAgain} onChange={(e) => setDraft({ ...draft, showAgain: e.target.checked })} /> Important change: show it again to users who hid it
          </label>
          {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => void save()}>
              Save
            </button>
            <button type="button" className="btn btn-secondary" disabled={!g.customised} onClick={() => window.confirm('Go back to the built-in text for this guide?') && void call(() => api<Data>('POST', `/settings/guides/${key}/restore`), 'Default text restored.')}>
              Restore default
            </button>
            <button type="button" className="link-btn" onClick={() => void call(() => api('POST', '/settings/guides/reset-prefs', { key }), 'Users\' choices for this guide reset')}>
              Reset users' choices
            </button>
          </div>
          <h3 className="small gs-preview-h">Preview</h3>
          <ModuleInstructionBox key={`${key}-${draft.title}`} guideKey={key} preview={{ title: draft.title, summary: draft.summary, steps: lines(draft.steps), notes: lines(draft.notes), version: g.version }} />
        </section>
      </div>
    </div>
  );
}
