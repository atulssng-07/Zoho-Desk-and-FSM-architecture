/**
 * Role Permissions Manager (ERPNext style): rule grid, Add A New Rule, Restore Original Permissions,
 * permission levels & protected fields, audit log, snapshots (roll back).
 * Every tick is saved on the server at once and written to the audit log. The server checks every rule;
 * this screen only shows them.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, docLabel } from '../../api';
import { useAuth } from '../../App';

type Role = { id: number; name: string; isActive: boolean; isSystem: boolean };
type Column = { key: string; label: string; notYet: string | null };
type DoctypeMeta = {
  name: string;
  module: string;
  owner: boolean;
  note: string;
  standard: string[];
  workflow: { key: string; label: string }[];
  levels: { level: number; name: string; description: string }[];
  fields: { key: string; label: string; level: number }[];
};
type Meta = { columns: Column[]; doctypes: DoctypeMeta[]; modules: string[] };
type Rule = { id: number; roleId: number; roleName: string; doctype: string; permlevel: number; actions: string[]; onlyIfOwner: boolean; isEnabled: boolean; isCustom: boolean; updatedAt: string; updatedByName: string | null };
type Change = { kind: 'add' | 'remove' | 'change'; role: string; doctype: string; permlevel: number; from: string[] | null; to: string[] | null; custom: boolean; roleMissing?: boolean };

const msg = (e: unknown, fallback: string) => (e instanceof ApiError ? Object.values(e.fields)[0] ?? e.message : fallback);
const when = (v: string) => new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="qa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`qa-box card${wide ? ' pm-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="section-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** Shared loader for the meta + roles. */
export function usePermMeta() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [loadError, setLoadError] = useState('');
  const reload = useCallback(async () => {
    try {
      const [m, r] = await Promise.all([api<Meta>('GET', '/permissions/meta'), api<Role[]>('GET', '/roles')]);
      setMeta(m);
      setRoles(r);
      setLoadError('');
    } catch (e) {
      setLoadError(e instanceof ApiError ? e.message : 'Could not load the permissions.');
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { meta, roles, reload, loadError };
}

// ---- Rule grid --------------------------------------------------------------------------

export function PermissionManager() {
  const { user } = useAuth();
  const { meta, roles, reload, loadError } = usePermMeta();
  const [doctype, setDoctype] = useState('');
  const [roleId, setRoleId] = useState('');
  const [module, setModule] = useState('');
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [confirm, setConfirm] = useState<{ text: string; run: () => Promise<void> } | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (doctype) q.set('doctype', doctype);
    if (roleId) q.set('roleId', roleId);
    if (module) q.set('module', module);
    try {
      setRules(await api<Rule[]>('GET', `/permissions?${q}`));
    } catch (e) {
      setError(msg(e, 'Could not load the rules.'));
    }
  }, [doctype, roleId, module]);
  useEffect(() => {
    void load();
  }, [load]);

  const metaOf = (d: string) => meta?.doctypes.find((x) => x.name === d);
  const roleOf = (id: number) => roles.find((r) => r.id === id);
  const save = async (r: Rule, patch: Partial<Pick<Rule, 'actions' | 'onlyIfOwner' | 'isEnabled'>>) => {
    setBusy(r.id);
    setError('');
    setOk('');
    try {
      const saved = await api<Rule>('PUT', `/permissions/rules/${r.id}`, { actions: patch.actions ?? r.actions, onlyIfOwner: patch.onlyIfOwner ?? r.onlyIfOwner, isEnabled: patch.isEnabled ?? r.isEnabled });
      setRules((rs) => rs?.map((x) => (x.id === r.id ? saved : x)) ?? rs);
      setOk(`Saved: ${saved.roleName} · ${docLabel(saved.doctype)} · level ${saved.permlevel}. It applies from the next click of every user.`);
    } catch (e) {
      setError(msg(e, 'Not saved.'));
    } finally {
      setBusy(null);
    }
  };
  const toggle = (r: Rule, a: string) => {
    const on = r.actions.includes(a);
    const next = on ? r.actions.filter((x) => x !== a) : [...r.actions, a];
    if (on && next.length === 0) {
      setConfirm({ text: `This is the last tick of ${r.roleName} on ${docLabel(r.doctype)} (level ${r.permlevel}). Delete the whole rule?`, run: () => remove(r) });
      return;
    }
    if (on && a === 'read') {
      // Every other tick needs Read, so taking Read away removes the rule
      setConfirm({ text: `Remove Read? The other ticks need it, so the whole rule is deleted: ${r.roleName} users lose access to ${docLabel(r.doctype)}${r.permlevel ? ` level ${r.permlevel} fields` : ''}.`, run: () => remove(r) });
      return;
    }
    void save(r, { actions: next });
  };
  const remove = async (r: Rule) => {
    try {
      await api('DELETE', `/permissions/rules/${r.id}`, {});
      setRules((rs) => rs?.filter((x) => x.id !== r.id) ?? rs);
      setOk(`Deleted: ${r.roleName} · ${docLabel(r.doctype)} · level ${r.permlevel}.`);
    } catch (e) {
      setError(msg(e, 'Not deleted.'));
    }
  };

  if (!meta) return loadError ? <div className="alert alert-error">{loadError}</div> : <div className="muted">Loading…</div>;
  const cols = meta.columns;
  return (
    <div className="pm">
      <div className="pm-head">
        <div className="pm-filters">
          <label>
            <span>Document Type</span>
            <select value={doctype} onChange={(e) => setDoctype(e.target.value)}>
              <option value="">All document types</option>
              {meta.modules.map((m) => (
                <optgroup key={m} label={m}>
                  {meta.doctypes
                    .filter((d) => d.module === m)
                    .map((d) => (
                      <option key={d.name} value={d.name}>
                        {docLabel(d.name)}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label>
            <span>Role</span>
            <select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
              <option value="">All roles</option>
              {roles
                .filter((r) => r.name !== 'Admin')
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.isActive ? '' : ' (off)'}
                  </option>
                ))}
            </select>
          </label>
          <label>
            <span>Module</span>
            <select value={module} onChange={(e) => setModule(e.target.value)}>
              <option value="">All modules</option>
              {meta.modules.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="pm-actions">
          {user?.isAdmin && (
            <button type="button" className="btn btn-secondary btn-small" onClick={() => setRestoring(true)}>
              Restore Original Permissions
            </button>
          )}
          <button type="button" className="btn btn-small" onClick={() => setAdding(true)}>
            + Add A New Rule
          </button>
        </div>
      </div>
      {doctype && metaOf(doctype)?.note && <p className="muted small pm-note">{metaOf(doctype)!.note}</p>}
      <p className="muted small pm-note">Admin always has every permission and is not listed. A dash means the action does not exist for that document (or level).</p>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {ok && (
        <div className="alert alert-success" role="status">
          {ok}
        </div>
      )}

      <div className="table-wrap pm-grid">
        <table>
          <thead>
            <tr>
              <th>Document Type</th>
              <th>Role</th>
              <th title="Permission level: 0 = the document; 1+ = protected fields">Level</th>
              <th title="Only records the user created (or is assigned to)">Only If Creator</th>
              {cols.map((c) => (
                <th key={c.key} className="pm-col" title={c.notYet ?? c.label}>
                  {c.label}
                </th>
              ))}
              <th>Other actions</th>
              <th>Enabled</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rules === null && (
              <tr>
                <td colSpan={cols.length + 7} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {rules?.length === 0 && (
              <tr>
                <td colSpan={cols.length + 7} className="empty">
                  No rules here. Use “+ Add A New Rule”.
                </td>
              </tr>
            )}
            {rules?.map((r) => {
              const m = metaOf(r.doctype);
              const levelName = r.permlevel ? m?.levels.find((l) => l.level === r.permlevel)?.name : '';
              const avail = r.permlevel ? ['read', 'write'] : (m?.standard ?? []);
              const locked = busy === r.id || roleOf(r.roleId)?.name === 'Admin' || (!user?.isAdmin && (r.doctype === 'Role' || r.doctype === 'User' || user?.roles.includes(r.roleName)));
              return (
                <tr key={r.id} className={r.isEnabled ? '' : 'pm-off'}>
                  <td>
                    <strong>{docLabel(r.doctype)}</strong>
                    {r.isCustom && <span className="pm-tag" title="Added by an administrator (not in the original setup)">custom</span>}
                  </td>
                  <td>{r.roleName}</td>
                  <td>
                    {r.permlevel}
                    {levelName && <div className="small muted">{levelName}</div>}
                  </td>
                  <td className="pm-c">{r.permlevel === 0 && m?.owner ? <input type="checkbox" checked={r.onlyIfOwner} disabled={locked} onChange={(e) => void save(r, { onlyIfOwner: e.target.checked })} aria-label="Only If Creator" /> : <span className="pm-dash">–</span>}</td>
                  {cols.map((c) => (
                    <td key={c.key} className="pm-c">
                      {avail.includes(c.key) ? (
                        <input type="checkbox" checked={r.actions.includes(c.key)} disabled={locked} onChange={() => toggle(r, c.key)} aria-label={`${c.label} for ${r.roleName} on ${r.doctype}`} />
                      ) : (
                        <span className="pm-dash" title={c.notYet ?? `${c.label} does not apply here`}>
                          –
                        </span>
                      )}
                    </td>
                  ))}
                  <td className="pm-wf">
                    {r.permlevel === 0 &&
                      m?.workflow.map((w) => (
                        <label key={w.key} className={`chip${r.actions.includes(w.key) ? ' on' : ''}`}>
                          <input type="checkbox" checked={r.actions.includes(w.key)} disabled={locked} onChange={() => toggle(r, w.key)} /> {w.label}
                        </label>
                      ))}
                  </td>
                  <td className="pm-c">
                    <input type="checkbox" checked={r.isEnabled} disabled={locked} onChange={(e) => (e.target.checked ? void save(r, { isEnabled: true }) : setConfirm({ text: `Switch off this rule? ${r.roleName} users lose what it gives on ${docLabel(r.doctype)}.`, run: () => save(r, { isEnabled: false }) }))} aria-label="Enabled" />
                  </td>
                  <td>
                    <button type="button" className="btn-ico pm-del" disabled={locked} title="Delete rule" aria-label="Delete rule" onClick={() => setConfirm({ text: `Delete ${r.roleName} · ${docLabel(r.doctype)} · level ${r.permlevel}? Its users lose what it gives at once.`, run: () => remove(r) })}>
                      🗑
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {adding && (
        <AddRule
          meta={meta}
          roles={roles}
          initial={{ doctype, roleId }}
          onClose={() => setAdding(false)}
          onSaved={(r) => {
            setAdding(false);
            setOk(`Rule added: ${r.roleName} · ${docLabel(r.doctype)} · level ${r.permlevel}.`);
            void load();
          }}
        />
      )}
      {restoring && (
        <Restore
          meta={meta}
          initialDoctype={doctype}
          onClose={() => setRestoring(false)}
          onDone={(t) => {
            setRestoring(false);
            setOk(t);
            void load();
            void reload();
          }}
        />
      )}
      {confirm && (
        <Modal title="Please confirm" onClose={() => setConfirm(null)}>
          <p>{confirm.text}</p>
          <div className="actions">
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                const run = confirm.run;
                setConfirm(null);
                void run();
              }}
            >
              Yes, go ahead
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function AddRule({ meta, roles, initial, onClose, onSaved }: { meta: Meta; roles: Role[]; initial: { doctype: string; roleId: string }; onClose: () => void; onSaved: (r: Rule) => void }) {
  const [doctype, setDoctype] = useState(initial.doctype);
  const [roleId, setRoleId] = useState(initial.roleId);
  const [permlevel, setLevel] = useState(0);
  const [actions, setActions] = useState<string[]>(['read']);
  const [onlyIfOwner, setOwner] = useState(false);
  const [isEnabled, setEnabled] = useState(true);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const m = meta.doctypes.find((d) => d.name === doctype);
  const avail = permlevel ? ['read', 'write'] : (m?.standard ?? []);
  const flip = (a: string) => setActions((x) => (x.includes(a) ? x.filter((y) => y !== a) : [...x, a]));
  const submit = async () => {
    setSaving(true);
    setFields({});
    try {
      onSaved(await api<Rule>('POST', '/permissions/rules', { doctype, roleId: Number(roleId), permlevel, actions, onlyIfOwner, isEnabled }));
    } catch (e) {
      if (e instanceof ApiError) setFields(Object.keys(e.fields).length ? e.fields : { form: e.message });
      else setFields({ form: 'Not saved.' });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="Add A New Rule" onClose={onClose} wide>
      <div className="pm-form">
        <label>
          <span>Document Type</span>
          <select value={doctype} onChange={(e) => { setDoctype(e.target.value); setLevel(0); }}>
            <option value="">Choose…</option>
            {meta.doctypes.map((d) => (
              <option key={d.name} value={d.name}>
                {docLabel(d.name)} ({d.module})
              </option>
            ))}
          </select>
          {fields.doctype && <small className="field-error">{fields.doctype}</small>}
        </label>
        <label>
          <span>Role</span>
          <select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            <option value="">Choose…</option>
            {roles
              .filter((r) => r.name !== 'Admin')
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
          </select>
          {fields.roleId && <small className="field-error">{fields.roleId}</small>}
        </label>
        <label>
          <span>Permission Level</span>
          <select value={permlevel} onChange={(e) => { setLevel(Number(e.target.value)); setActions(['read']); }}>
            <option value={0}>0 – Document</option>
            {m?.levels.map((l) => (
              <option key={l.level} value={l.level}>
                {l.level} – {l.name}
              </option>
            ))}
          </select>
          {fields.permlevel && <small className="field-error">{fields.permlevel}</small>}
        </label>
      </div>
      {m && (
        <>
          <div className="pm-ticks">
            {meta.columns.map((c) =>
              avail.includes(c.key) ? (
                <label key={c.key} className="check-item">
                  <input type="checkbox" checked={actions.includes(c.key)} onChange={() => flip(c.key)} /> {c.label}
                </label>
              ) : null,
            )}
            {permlevel === 0 &&
              m.workflow.map((w) => (
                <label key={w.key} className="check-item">
                  <input type="checkbox" checked={actions.includes(w.key)} onChange={() => flip(w.key)} /> {w.label}
                </label>
              ))}
          </div>
          <div className="pm-ticks">
            {permlevel === 0 && m.owner && (
              <label className="check-item">
                <input type="checkbox" checked={onlyIfOwner} onChange={(e) => setOwner(e.target.checked)} /> Only If Creator
              </label>
            )}
            <label className="check-item">
              <input type="checkbox" checked={isEnabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled
            </label>
          </div>
          {m.note && <p className="small muted">{m.note}</p>}
        </>
      )}
      {(fields.actions || fields.form) && <div className="alert alert-error">{fields.actions || fields.form}</div>}
      <div className="actions">
        <button type="button" className="btn" disabled={saving || !doctype || !roleId} onClick={() => void submit()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

function Changes({ changes }: { changes: Change[] }) {
  if (!changes.length) return <p className="muted">Nothing to change: the rules are already the same.</p>;
  return (
    <div className="table-wrap pm-changes">
      <table>
        <thead>
          <tr>
            <th>Change</th>
            <th>Document Type</th>
            <th>Role</th>
            <th>Level</th>
            <th>Now</th>
            <th>After</th>
          </tr>
        </thead>
        <tbody>
          {changes.map((c, i) => (
            <tr key={i} className={`pm-${c.kind}`}>
              <td>
                {c.kind === 'add' ? 'Add' : c.kind === 'remove' ? 'Remove' : 'Change'}
                {c.custom && c.kind === 'remove' && <span className="pm-tag warn">custom rule</span>}
                {c.roleMissing && <span className="pm-tag">role deleted – skipped</span>}
              </td>
              <td>{docLabel(c.doctype)}</td>
              <td>{c.role}</td>
              <td>{c.permlevel}</td>
              <td className="small">{c.from?.join(', ') ?? '—'}</td>
              <td className="small">{c.to?.join(', ') ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Restore({ meta, initialDoctype, onClose, onDone }: { meta: Meta; initialDoctype: string; onClose: () => void; onDone: (text: string) => void }) {
  const [doctype, setDoctype] = useState(initialDoctype);
  const [preview, setPreview] = useState<{ changes: Change[]; customRemoved: number } | null>(null);
  const [sure, setSure] = useState(false);
  const [remarks, setRemarks] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setPreview(null);
    setSure(false);
    api<{ changes: Change[]; customRemoved: number }>('GET', `/permissions/restore-preview${doctype ? `?doctype=${encodeURIComponent(doctype)}` : ''}`)
      .then(setPreview)
      .catch((e) => setError(msg(e, 'Could not make the preview.')));
  }, [doctype]);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api<{ snapshotId: number; changes: Change[] }>('POST', '/permissions/restore', { doctype: doctype || undefined, confirm: true, remarks });
      onDone(`Original permissions restored${doctype ? ` for ${docLabel(doctype)}` : ''} (${r.changes.length} change${r.changes.length === 1 ? '' : 's'}). The rules before were saved as snapshot #${r.snapshotId}: Snapshots tab → Roll back to undo.`);
    } catch (e) {
      setError(msg(e, 'Not restored.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Restore Original Permissions" onClose={onClose} wide>
      <label className="pm-form">
        <span>Restore</span>
        <select value={doctype} onChange={(e) => setDoctype(e.target.value)}>
          <option value="">All document types</option>
          {meta.doctypes.map((d) => (
            <option key={d.name} value={d.name}>
              {docLabel(d.name)}
            </option>
          ))}
        </select>
      </label>
      {!preview ? (
        <p className="muted">Making the preview…</p>
      ) : (
        <>
          <Changes changes={preview.changes} />
          {preview.customRemoved > 0 && <div className="alert alert-warn">{preview.customRemoved} rule(s) added by an administrator will be removed. They are kept in a snapshot, so you can bring them back.</div>}
          {preview.changes.length > 0 && (
            <>
              <label className="pm-form">
                <span>Reason (for the audit log)</span>
                <input value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={500} />
              </label>
              <label className="check-item">
                <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I have checked the changes above
              </label>
            </>
          )}
        </>
      )}
      {error && <div className="alert alert-error">{error}</div>}
      <div className="actions">
        <button type="button" className="btn btn-danger" disabled={busy || !sure || !preview?.changes.length} onClick={() => void run()}>
          {busy ? 'Restoring…' : 'Restore'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

// ---- Permission levels & protected fields --------------------------------------------------------

export function PermissionLevels() {
  const { user } = useAuth();
  const { meta, reload, loadError } = usePermMeta();
  const [rules, setRules] = useState<Rule[]>([]);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [newLevel, setNewLevel] = useState<{ doctype: string; level: number; name: string } | null>(null);
  useEffect(() => {
    api<Rule[]>('GET', '/permissions').then(setRules).catch(() => undefined);
  }, [meta]);
  const types = useMemo(() => meta?.doctypes.filter((d) => d.fields.length) ?? [], [meta]);
  const call = async (path: string, body: unknown, done: string) => {
    setError('');
    setOk('');
    try {
      await api('PUT', path, body);
      await reload();
      setOk(done);
    } catch (e) {
      setError(msg(e, 'Not saved.'));
    }
  };
  if (!meta) return loadError ? <div className="alert alert-error">{loadError}</div> : <div className="muted">Loading…</div>;
  return (
    <div className="pm">
      <p className="muted">
        Level 0 is the document itself. Put sensitive fields on a higher level, then give roles Read / Write at that level in the rule grid. A user without the level does not get those figures at all: not on screen, in exports, PDFs or the API.
      </p>
      {error && <div className="alert alert-error">{error}</div>}
      {ok && <div className="alert alert-success">{ok}</div>}
      {types.map((d) => (
        <section key={d.name} className="card pm-level-card">
          <h2 className="section-title">{docLabel(d.name)}</h2>
          <div className="pm-levels">
            <div className="pm-level">
              <strong>Level 0 – Document</strong>
              <div className="small muted">Everyone who can read the document</div>
            </div>
            {d.levels.map((l) => {
              const who = rules.filter((r) => r.doctype === d.name && r.permlevel === l.level && r.isEnabled);
              return (
                <div key={l.level} className="pm-level">
                  <strong>
                    Level {l.level} – {l.name}
                  </strong>
                  {l.description && <div className="small muted">{l.description}</div>}
                  <div className="small">
                    {who.length ? who.map((r) => `${r.roleName} (${r.actions.includes('write') ? 'read & write' : 'read'})`).join(', ') : <em>No role yet (only Admin)</em>}
                  </div>
                  {user?.isAdmin && (
                    <button type="button" className="link-btn small" onClick={() => setNewLevel({ doctype: d.name, level: l.level, name: l.name })}>
                      Rename
                    </button>
                  )}
                </div>
              );
            })}
            {user?.isAdmin && d.levels.length < 9 && (
              <button type="button" className="btn btn-small btn-secondary" onClick={() => setNewLevel({ doctype: d.name, level: Math.max(0, ...d.levels.map((l) => l.level)) + 1, name: '' })}>
                + Add level
              </button>
            )}
          </div>
          <table className="pm-fields">
            <thead>
              <tr>
                <th>Protected field</th>
                <th>Level</th>
              </tr>
            </thead>
            <tbody>
              {d.fields.map((f) => (
                <tr key={f.key}>
                  <td>{f.label}</td>
                  <td>
                    <select value={f.level} disabled={!user?.isAdmin} onChange={(e) => void call('/permissions/fields', { doctype: d.name, field: f.key, level: Number(e.target.value) }, `${f.label} moved to level ${e.target.value}.`)}>
                      <option value={0}>0 – Document (no restriction)</option>
                      {d.levels.map((l) => (
                        <option key={l.level} value={l.level}>
                          {l.level} – {l.name}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {newLevel && (
        <Modal title={`${docLabel(newLevel.doctype)}: level ${newLevel.level}`} onClose={() => setNewLevel(null)}>
          <label className="pm-form">
            <span>Name</span>
            <input autoFocus value={newLevel.name} maxLength={60} onChange={(e) => setNewLevel({ ...newLevel, name: e.target.value })} placeholder="e.g. Management" />
          </label>
          <div className="actions">
            <button
              type="button"
              className="btn"
              disabled={newLevel.name.trim().length < 2}
              onClick={() => {
                const v = newLevel;
                setNewLevel(null);
                void call('/permissions/levels', { doctype: v.doctype, level: v.level, name: v.name }, `Level ${v.level} saved. Now add rules for it (Add A New Rule → level ${v.level}).`);
              }}
            >
              Save
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setNewLevel(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---- Audit log, snapshots -------------------------------------------------------------------

type AuditRow = { id: number; action: string; targetType: string; target: string; doctype: string | null; previous: unknown; next: unknown; remarks: string; ip: string; at: string; by: string | null };
export function PermissionAudit() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [data, setData] = useState<{ items: AuditRow[]; total: number; pages: number } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ items: AuditRow[]; total: number; pages: number }>('GET', `/permissions/audit?page=${page}${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      .then(setData)
      .catch((e) => setError(msg(e, 'Could not load the audit log.')));
  }, [page, q]);
  const short = (v: unknown) => (v == null ? '—' : JSON.stringify(v).replace(/[{}"]/g, '').replace(/,/g, ', ').slice(0, 160));
  return (
    <div className="pm">
      <div className="filters">
        <input type="search" placeholder="Search role, user, document type or action" defaultValue={q} onKeyDown={(e) => e.key === 'Enter' && (setPage(1), setQ((e.target as HTMLInputElement).value.trim()))} aria-label="Search the audit log" />
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>By</th>
              <th>Action</th>
              <th>What</th>
              <th>Before</th>
              <th>After</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {data?.items.map((a) => (
              <tr key={a.id}>
                <td className="small nowrap">{when(a.at)}</td>
                <td className="small">
                  {a.by ?? '—'}
                  {a.ip && <div className="muted">{a.ip}</div>}
                </td>
                <td>{a.action}</td>
                <td className="small">{a.target}</td>
                <td className="small muted">{short(a.previous)}</td>
                <td className="small">{short(a.next)}</td>
                <td className="small">{a.remarks}</td>
              </tr>
            ))}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  No changes recorded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {data && data.pages > 1 && (
        <div className="pager">
          <button type="button" className="btn btn-small btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ← Prev
          </button>
          <span className="small">
            Page {page} of {data.pages}
          </span>
          <button type="button" className="btn btn-small btn-secondary" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>
            Next →
          </button>
        </div>
      )}
    </div>
  );
}

type Snap = { id: number; reason: string; takenAt: string; by: string | null; rules: number };
export function PermissionSnapshots() {
  const { user } = useAuth();
  const [list, setList] = useState<Snap[]>([]);
  const [preview, setPreview] = useState<{ id: number; changes: Change[] } | null>(null);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const load = useCallback(() => api<Snap[]>('GET', '/permissions/snapshots').then(setList).catch((e) => setError(msg(e, 'Could not load snapshots.'))), []);
  useEffect(() => {
    void load();
  }, [load]);
  const save = async () => {
    try {
      const r = await api<{ id: number }>('POST', '/permissions/snapshots', { reason: 'Saved by hand' });
      setOk(`Snapshot #${r.id} saved.`);
      void load();
    } catch (e) {
      setError(msg(e, 'Not saved.'));
    }
  };
  const open = async (id: number) => {
    setSure(false);
    try {
      const p = await api<{ changes: Change[] }>('GET', `/permissions/snapshots/${id}/preview`);
      setPreview({ id, changes: p.changes });
    } catch (e) {
      setError(msg(e, 'Could not make the preview.'));
    }
  };
  const roll = async () => {
    if (!preview) return;
    try {
      const r = await api<{ snapshotId: number }>('POST', `/permissions/snapshots/${preview.id}/rollback`, { confirm: true });
      setOk(`Rolled back to snapshot #${preview.id}. The rules before were saved as snapshot #${r.snapshotId}.`);
      setPreview(null);
      void load();
    } catch (e) {
      setError(msg(e, 'Not rolled back.'));
    }
  };
  return (
    <div className="pm">
      <p className="muted">A full copy of all rules is kept before every restore or roll-back. Roll back to any copy if a change went wrong.</p>
      {error && <div className="alert alert-error">{error}</div>}
      {ok && <div className="alert alert-success">{ok}</div>}
      <button type="button" className="btn btn-small btn-secondary" onClick={() => void save()}>
        Save a snapshot now
      </button>
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>When</th>
              <th>Why</th>
              <th>By</th>
              <th>Rules</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.id}>
                <td>{s.id}</td>
                <td className="small">{when(s.takenAt)}</td>
                <td>{s.reason}</td>
                <td className="small">{s.by ?? '—'}</td>
                <td>{s.rules}</td>
                <td>
                  {user?.isAdmin && (
                    <button type="button" className="btn btn-small btn-secondary" onClick={() => void open(s.id)}>
                      Roll back…
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {list.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  No snapshots yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {preview && (
        <Modal title={`Roll back to snapshot #${preview.id}`} onClose={() => setPreview(null)} wide>
          <Changes changes={preview.changes} />
          {preview.changes.length > 0 && (
            <label className="check-item">
              <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I have checked the changes above
            </label>
          )}
          <div className="actions">
            <button type="button" className="btn btn-danger" disabled={!sure || !preview.changes.length} onClick={() => void roll()}>
              Roll back
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
