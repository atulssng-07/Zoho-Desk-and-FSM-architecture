/** Roles & Permissions (ERPNext style): Role Permission Manager, Roles, Role Profiles. */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { api, ApiError, docLabel } from '../api';
import { useCan } from '../App';

type RoleRow = { id: number; name: string; description: string; isSystem: boolean; isActive: boolean; usersCount: number; profilesCount: number };
type DoctypeDef = { name: string; actions: { key: string; label: string }[]; owner: boolean; note: string };
type PermRow = { roleId: number; roleName: string; doctype: string; actions: string[]; onlyIfOwner: boolean };
type Profile = { id: number; name: string; description: string; roleIds: number[]; usersCount: number };

export function RolePermissions() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'permissions';
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [doctypes, setDoctypes] = useState<DoctypeDef[]>([]);
  const [error, setError] = useState('');

  const loadRoles = useCallback(() => api<RoleRow[]>('GET', '/roles').then(setRoles).catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load roles.')), []);
  useEffect(() => {
    void loadRoles();
    api<DoctypeDef[]>('GET', '/permissions/doctypes').then(setDoctypes).catch(() => undefined);
  }, [loadRoles]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Roles &amp; Permissions</h1>
          <p className="muted">Like ERPNext: give users roles, and tick what each role may do on each document. Changes apply at once.</p>
        </div>
      </div>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <nav className="tabs" aria-label="Sections">
        {[
          ['permissions', 'Role Permission Manager'],
          ['roles', 'Roles'],
          ['profiles', 'Role Profiles'],
        ].map(([k, label]) => (
          <a key={k} href={`?tab=${k}`} className={tab === k ? 'active' : ''} onClick={(e) => { e.preventDefault(); setParams({ tab: k! }); }}>
            {label}
          </a>
        ))}
      </nav>
      {tab === 'permissions' && <PermissionManager roles={roles} doctypes={doctypes} />}
      {tab === 'roles' && <Roles roles={roles} reload={loadRoles} />}
      {tab === 'profiles' && <Profiles roles={roles} />}
    </>
  );
}

// ---- Role Permission Manager ------------------------------------------------------

function PermissionManager({ roles, doctypes }: { roles: RoleRow[]; doctypes: DoctypeDef[] }) {
  const canWrite = useCan('Role', 'write');
  const [doctype, setDoctype] = useState('Ticket');
  const [roleFilter, setRoleFilter] = useState('');
  const [rows, setRows] = useState<PermRow[] | null>(null);
  const [addRole, setAddRole] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const byRole = !!roleFilter;
  const load = useCallback(() => {
    setRows(null);
    const q = byRole ? `roleId=${roleFilter}` : `doctype=${encodeURIComponent(doctype)}`;
    api<PermRow[]>('GET', `/permissions?${q}`).then(setRows).catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load permissions.'));
  }, [byRole, roleFilter, doctype]);
  useEffect(() => load(), [load]);

  const place = (row: PermRow) =>
    setRows((rs) => {
      const others = (rs ?? []).filter((r) => !(r.roleId === row.roleId && r.doctype === row.doctype));
      if (!row.actions.length) return others;
      return [...others, row].sort((a, b) => (byRole ? a.doctype.localeCompare(b.doctype) : a.roleName.localeCompare(b.roleName)));
    });

  /** Shows the tick at once, then saves; on error the saved state is loaded again. */
  const save = async (row: { roleId: number; doctype: string; actions: string[]; onlyIfOwner: boolean }) => {
    const roleName = roles.find((r) => r.id === row.roleId)?.name ?? '';
    setError('');
    setStatus('Saving…');
    place({ ...row, roleName });
    try {
      const saved = await api<PermRow>('PUT', '/permissions', row);
      place({ ...saved, roleName });
      setStatus('Saved');
      setTimeout(() => setStatus(''), 1500);
    } catch (e) {
      setStatus('');
      setError(e instanceof ApiError ? Object.values(e.fields)[0] ?? e.message : 'Could not save.');
      load();
    }
  };

  const toggle = (r: PermRow, action: string) => {
    const actions = r.actions.includes(action) ? r.actions.filter((a) => a !== action) : [...r.actions, action];
    // Unticking Read takes everything away (nothing works without reading)
    void save({ roleId: r.roleId, doctype: r.doctype, actions: action === 'read' && r.actions.includes('read') ? [] : actions, onlyIfOwner: r.onlyIfOwner });
  };

  const def = (name: string) => doctypes.find((d) => d.name === name);
  const shownRows = rows ?? [];
  const admin = roles.find((r) => r.isSystem);
  const missingRoles = roles.filter((r) => !r.isSystem && !shownRows.some((x) => x.roleId === r.id));
  const missingDoctypes = doctypes.filter((d) => !shownRows.some((x) => x.doctype === d.name));
  const current = def(doctype);

  return (
    <div className="card">
      <div className="filters">
        <label className="small muted" htmlFor="pmDoctype">
          Document Type
        </label>
        <select id="pmDoctype" value={byRole ? '' : doctype} onChange={(e) => { setRoleFilter(''); setDoctype(e.target.value); }}>
          {byRole && <option value="">— all —</option>}
          {doctypes.map((d) => (
            <option key={d.name} value={d.name}>
              {docLabel(d.name)}
            </option>
          ))}
        </select>
        <span className="muted small">or</span>
        <label className="small muted" htmlFor="pmRole">
          Role
        </label>
        <select id="pmRole" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
          <option value="">— all —</option>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <span className="muted small" role="status">
          {status}
        </span>
      </div>
      {!byRole && current?.note && <p className="hint">{current.note}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {admin && <p className="hint"><b>{admin.name}</b> always has every permission and is not listed.</p>}

      <div className="table-scroll">
        <table className="perm-table">
          <thead>
            <tr>
              <th>{byRole ? 'Document Type' : 'Role'}</th>
              <th>Permissions</th>
            </tr>
          </thead>
          <tbody>
            {!rows && (
              <tr>
                <td colSpan={2} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {rows?.length === 0 && (
              <tr>
                <td colSpan={2} className="empty">
                  No permissions yet. Add a rule below.
                </td>
              </tr>
            )}
            {shownRows.map((r) => {
              const d = def(r.doctype);
              if (!d) return null;
              return (
                <tr key={`${r.roleId}-${r.doctype}`}>
                  <td className="perm-who">
                    <b>{byRole ? docLabel(r.doctype) : r.roleName}</b>
                    {d.owner && (
                      <label className="check-item">
                        <input type="checkbox" disabled={!canWrite} checked={r.onlyIfOwner} onChange={() => save({ ...r, onlyIfOwner: !r.onlyIfOwner })} /> Only If Creator
                      </label>
                    )}
                  </td>
                  <td>
                    <div className="perm-grid">
                      {d.actions.map((a) => (
                        <label key={a.key} className="check-item">
                          <input type="checkbox" disabled={!canWrite} checked={r.actions.includes(a.key)} onChange={() => toggle(r, a.key)} aria-label={`${byRole ? r.doctype : r.roleName}: ${a.label}`} /> {a.label}
                        </label>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {canWrite && rows && (
        <div className="inline-add" style={{ marginTop: 12 }}>
          <span className="muted small">Add a new rule:</span>
          <select aria-label="Add rule for" value={addRole} onChange={(e) => setAddRole(e.target.value)}>
            <option value="">{byRole ? 'Document type…' : 'Role…'}</option>
            {byRole
              ? missingDoctypes.map((d) => (
                  <option key={d.name} value={d.name}>
                    {d.name}
                  </option>
                ))
              : missingRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
          </select>
          <button
            type="button"
            className="btn btn-small"
            disabled={!addRole}
            onClick={() => {
              const target = byRole ? { roleId: Number(roleFilter), doctype: addRole } : { roleId: Number(addRole), doctype };
              const first = def(target.doctype)?.actions[0]?.key ?? 'read';
              void save({ ...target, actions: [first], onlyIfOwner: false });
              setAddRole('');
            }}
          >
            Add (with {byRole ? 'its first action' : 'Read'})
          </button>
        </div>
      )}
    </div>
  );
}

// ---- Roles --------------------------------------------------------------------------

function Roles({ roles, reload }: { roles: RoleRow[]; reload: () => Promise<void> }) {
  const canWrite = useCan('Role', 'write');
  const [form, setForm] = useState({ name: '', description: '' });
  const [edit, setEdit] = useState<RoleRow | null>(null);
  const [editForm, setEditForm] = useState({ name: '', description: '', isActive: true });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setFields({});
    try {
      await api('POST', '/roles', form);
      setMessage(`Role "${form.name}" added. Now tick its permissions in Role Permission Manager.`);
      setForm({ name: '', description: '' });
      await reload();
    } catch (err) {
      setFields(err instanceof ApiError ? err.fields : { form: 'Could not reach the server.' });
    }
  };
  const saveEdit = async () => {
    setFields({});
    try {
      await api('PUT', `/roles/${edit!.id}`, editForm);
      setEdit(null);
      await reload();
    } catch (err) {
      setFields(err instanceof ApiError ? err.fields : { form: 'Could not reach the server.' });
    }
  };
  const remove = async (r: RoleRow) => {
    if (!window.confirm(`Delete the role ${r.name}? Its permissions are deleted too.`)) return;
    try {
      await api('DELETE', `/roles/${r.id}`);
      setMessage(`Role ${r.name} deleted.`);
      await reload();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not delete.');
    }
  };

  return (
    <div className="card">
      {message && <p className="muted" role="status">{message}</p>}
      {canWrite && (
        <form className="inline-add" onSubmit={add} noValidate style={{ marginBottom: 12 }}>
          <input type="text" maxLength={60} placeholder="New role name, e.g. Store Keeper" aria-label="New role name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input type="text" maxLength={300} placeholder="What this role is for (optional)" aria-label="Role description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <button type="submit" className="btn btn-small">
            + Add role
          </button>
          {fields.name && <p className="error">{fields.name}</p>}
        </form>
      )}
      <table className="child-table">
        <thead>
          <tr>
            <th>Role</th>
            <th>Description</th>
            <th>Users</th>
            <th>Status</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {roles.map((r) =>
            edit?.id === r.id ? (
              <tr key={r.id}>
                <td>
                  <input type="text" aria-label="Role name" value={editForm.name} disabled={r.isSystem} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
                  {fields.name && <p className="error">{fields.name}</p>}
                </td>
                <td>
                  <input type="text" aria-label="Description" value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} />
                </td>
                <td>{r.usersCount}</td>
                <td>
                  <label className="check-item">
                    <input type="checkbox" disabled={r.isSystem} checked={editForm.isActive} onChange={(e) => setEditForm({ ...editForm, isActive: e.target.checked })} /> Active
                  </label>
                </td>
                <td>
                  <div className="row-actions">
                    <button type="button" className="btn btn-small" onClick={saveEdit}>
                      Save
                    </button>
                    <button type="button" className="link-btn" onClick={() => setEdit(null)}>
                      Cancel
                    </button>
                  </div>
                </td>
              </tr>
            ) : (
              <tr key={r.id}>
                <td>
                  <b>{r.name}</b> {r.isSystem && <span className="badge badge-teal">System</span>}
                </td>
                <td className="muted">{r.description}</td>
                <td>{r.usersCount}</td>
                <td>
                  <span className={r.isActive ? 'badge' : 'badge badge-grey'}>{r.isActive ? 'Active' : 'Switched off'}</span>
                </td>
                <td>
                  {canWrite && (
                    <div className="row-actions">
                      <button type="button" className="link-btn" onClick={() => { setEdit(r); setEditForm({ name: r.name, description: r.description, isActive: r.isActive }); setFields({}); }}>
                        Edit
                      </button>
                      {!r.isSystem && (
                        <button type="button" className="link-btn text-error" onClick={() => remove(r)}>
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      <p className="hint">A switched-off role gives no permissions. A role can be deleted only when no user or profile has it.</p>
    </div>
  );
}

// ---- Role profiles ----------------------------------------------------------------------

function Profiles({ roles }: { roles: RoleRow[] }) {
  const canWrite = useCan('Role', 'write');
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [edit, setEdit] = useState<Profile | 'new' | null>(null);
  const [form, setForm] = useState<{ name: string; description: string; roleIds: number[] }>({ name: '', description: '', roleIds: [] });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');

  const load = useCallback(() => api<Profile[]>('GET', '/role-profiles').then(setProfiles).catch(() => setProfiles([])), []);
  useEffect(() => {
    void load();
  }, [load]);
  const roleName = useMemo(() => new Map(roles.map((r) => [r.id, r.name])), [roles]);

  const open = (p: Profile | 'new') => {
    setEdit(p);
    setFields({});
    setForm(p === 'new' ? { name: '', description: '', roleIds: [] } : { name: p.name, description: p.description, roleIds: p.roleIds });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setFields({});
    try {
      if (edit === 'new') await api('POST', '/role-profiles', form);
      else await api('PUT', `/role-profiles/${(edit as Profile).id}`, form);
      setEdit(null);
      setMessage('Role profile saved.');
      await load();
    } catch (err) {
      setFields(err instanceof ApiError ? err.fields : { form: 'Could not reach the server.' });
    }
  };
  const remove = async (p: Profile) => {
    if (!window.confirm(`Delete the role profile ${p.name}?`)) return;
    try {
      await api('DELETE', `/role-profiles/${p.id}`);
      await load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not delete.');
    }
  };

  return (
    <div className="card">
      <p className="hint">A role profile is a set of roles you give together, e.g. "Business Developer" = Support Agent + Director. Users with the profile get all its roles.</p>
      {message && <p className="muted" role="status">{message}</p>}
      {canWrite && !edit && (
        <button type="button" className="btn btn-small" onClick={() => open('new')} style={{ marginBottom: 12 }}>
          + Add role profile
        </button>
      )}
      {edit && (
        <form className="form" onSubmit={save} noValidate style={{ marginBottom: 16 }}>
          <div className="field-row">
            <div className="field">
              <label htmlFor="profileName">
                Profile Name <span className="req">*</span>
              </label>
              <input id="profileName" type="text" maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              {fields.name && <p className="error">{fields.name}</p>}
            </div>
            <div className="field">
              <label htmlFor="profileDesc">Description</label>
              <input id="profileDesc" type="text" maxLength={300} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
          </div>
          <RoleChecks roles={roles} value={form.roleIds} onChange={(roleIds) => setForm({ ...form, roleIds })} />
          {fields.roleIds && <p className="error">{fields.roleIds}</p>}
          <div className="form-actions">
            <button type="submit" className="btn">
              Save profile
            </button>
            <button type="button" className="link-btn" onClick={() => setEdit(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <table className="child-table">
        <thead>
          <tr>
            <th>Profile</th>
            <th>Roles</th>
            <th>Users</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {profiles?.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">
                No role profiles yet.
              </td>
            </tr>
          )}
          {profiles?.map((p) => (
            <tr key={p.id}>
              <td>
                <b>{p.name}</b>
                {p.description && <div className="muted small">{p.description}</div>}
              </td>
              <td>{p.roleIds.map((id) => roleName.get(id)).join(', ')}</td>
              <td>{p.usersCount}</td>
              <td>
                {canWrite && (
                  <div className="row-actions">
                    <button type="button" className="link-btn" onClick={() => open(p)}>
                      Edit
                    </button>
                    <button type="button" className="link-btn text-error" onClick={() => remove(p)}>
                      Delete
                    </button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Role tick boxes with Select All / Unselect All, as in ERPNext. */
export function RoleChecks({ roles, value, onChange, locked = [] }: { roles: { id: number; name: string; isActive?: boolean }[]; value: number[]; onChange: (ids: number[]) => void; locked?: number[] }) {
  const usable = roles.filter((r) => r.isActive !== false || value.includes(r.id));
  return (
    <fieldset className="gps">
      <legend>Roles</legend>
      <div className="row-actions" style={{ marginBottom: 8 }}>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => onChange(usable.map((r) => r.id))}>
          Select All
        </button>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => onChange([])}>
          Unselect All
        </button>
      </div>
      <div className="check-grid roles-grid">
        {usable.map((r) => (
          <label key={r.id} className="check-item">
            <input
              type="checkbox"
              checked={value.includes(r.id) || locked.includes(r.id)}
              disabled={locked.includes(r.id)}
              onChange={() => onChange(value.includes(r.id) ? value.filter((x) => x !== r.id) : [...value, r.id])}
            />{' '}
            {r.name}
            {locked.includes(r.id) && <span className="muted small"> (from profile)</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
