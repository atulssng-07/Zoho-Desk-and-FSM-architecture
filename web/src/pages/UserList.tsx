/** 1.13 Users and roles (Admin only). */
import { PageActions } from '../components/PageNav';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { api, ApiError, formatDateTime } from '../api';
import { useAuth, useCan } from '../App';
import { RoleChecks } from './RolePermissions';

type UserRow = {
  id: number;
  username: string;
  fullName: string;
  email: string | null;
  mobile: string;
  telegramChatId: string;
  roles: string[];
  roleIds: number[];
  roleProfileId: number | null;
  roleProfileName: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  engineerId: number | null;
  engineerName: string | null;
};
type EngineerOption = { id: number; engineerName: string; erpnextEmployeeId: string };
type Form = { fullName: string; email: string; mobile: string; telegramChatId: string; roleIds: number[]; roleProfileId: string; engineerId: string; isActive: boolean; password: string };
type RoleOpt = { id: number; name: string; isActive: boolean };
type ProfileOpt = { id: number; name: string; roleIds: number[] };

const EMPTY: Form = { fullName: '', email: '', mobile: '', telegramChatId: '', roleIds: [], roleProfileId: '', engineerId: '', isActive: true, password: '' };

export function UserList() {
  const { user: me } = useAuth();
  const [searchParams] = useSearchParams();
  const [rows, setRows] = useState<UserRow[] | null>(null);
  const [engineers, setEngineers] = useState<EngineerOption[]>([]);
  const [roles, setRoles] = useState<RoleOpt[]>([]);
  const [profiles, setProfiles] = useState<ProfileOpt[]>([]);
  const canCreate = useCan('User', 'create');
  const canWrite = useCan('User', 'write');
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [resetError, setResetError] = useState('');

  const load = useCallback(
    () =>
      api<UserRow[]>('GET', '/users')
        .then(setRows)
        .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load users.')),
    [],
  );
  useEffect(() => {
    void load();
    api<{ items: EngineerOption[] }>('GET', '/engineers?page=1')
      .then((r) => setEngineers(r.items))
      .catch(() => undefined);
    // Roles and profiles need Role read; without it the lists stay empty
    api<RoleOpt[]>('GET', '/roles').then(setRoles).catch(() => undefined);
    api<ProfileOpt[]>('GET', '/role-profiles').then(setProfiles).catch(() => undefined);
  }, [load]);

  // Support explicit Onboard handoff from Call Management -> User Mapping
  useEffect(() => {
    const prefillName = searchParams.get('prefillName')?.trim() ?? '';
    const prefillEmail = searchParams.get('prefillEmail')?.trim() ?? '';
    if (canCreate && (prefillName || prefillEmail)) {
      setEditing('new');
      setFields({});
      setMessage('');
      setForm({ ...EMPTY, fullName: prefillName, email: prefillEmail });
    }
  }, [canCreate, searchParams]);

  const open = (u: UserRow | 'new') => {
    setEditing(u);
    setFields({});
    setMessage('');
    setForm(
      u === 'new'
        ? EMPTY
        : { fullName: u.fullName, email: u.email ?? '', mobile: u.mobile, telegramChatId: u.telegramChatId, roleIds: u.roleIds, roleProfileId: u.roleProfileId ? String(u.roleProfileId) : '', engineerId: u.engineerId ? String(u.engineerId) : '', isActive: u.isActive, password: '' },
    );
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    const body = { ...form, engineerId: form.engineerId ? Number(form.engineerId) : null, roleProfileId: form.roleProfileId ? Number(form.roleProfileId) : null };
    try {
      if (editing === 'new') await api('POST', '/users', body);
      else if (editing) await api('PUT', `/users/${editing.id}`, body);
      setMessage(editing === 'new' ? `${form.fullName} added. Share the password with them; they can change it under their name (top right).` : 'User updated.');
      setEditing(null);
      await load();
    } catch (err) {
      setFields(err instanceof ApiError ? err.fields : { form: 'Could not reach the server.' });
    } finally {
      setBusy(false);
    }
  };

  const reset = async (e: FormEvent) => {
    e.preventDefault();
    setResetError('');
    try {
      await api('POST', `/users/${resetFor!.id}/password`, { password: newPassword });
      setMessage(`New password set for ${resetFor!.fullName}.`);
      setResetFor(null);
      setNewPassword('');
    } catch (err) {
      setResetError(err instanceof ApiError ? err.fields.password ?? err.message : 'Could not reach the server.');
    }
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const err = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Users and roles</h1>
          <p className="muted">Who can log in and what each person can do. Users are never deleted: switch them off instead.</p>
        </div>
        <PageActions>
        {canCreate && (
          <button type="button" className="btn" onClick={() => open('new')}>
            + Add user
          </button>
        )}
        </PageActions>
      </div>

      {message && (
        <div className="alert alert-success" role="status">
          {message}
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {editing && (
        <form className="card form form-wide" onSubmit={save} noValidate style={{ marginBottom: 16 }}>
          <h2 className="section-title">{editing === 'new' ? 'Add user' : `Edit ${editing.fullName || editing.username}`}</h2>
          <div className="field-row">
            <div className="field">
              <label htmlFor="fullName">
                Full Name <span className="req">*</span>
              </label>
              <input id="fullName" type="text" maxLength={140} value={form.fullName} onChange={(e) => set('fullName', e.target.value)} aria-invalid={!!fields.fullName} />
              {err('fullName')}
            </div>
            <div className="field">
              <label htmlFor="email">
                Email (login) <span className="req">*</span>
              </label>
              <input id="email" type="email" maxLength={140} value={form.email} onChange={(e) => set('email', e.target.value)} aria-invalid={!!fields.email} />
              {editing !== 'new' && editing.username !== (editing.email ?? '') && <p className="hint">Can also log in with username "{editing.username}".</p>}
              {err('email')}
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="mobile">
                Mobile <span className="req">*</span>
              </label>
              <input id="mobile" type="tel" maxLength={20} value={form.mobile} onChange={(e) => set('mobile', e.target.value)} aria-invalid={!!fields.mobile} />
              <p className="hint">For alerts.</p>
              {err('mobile')}
            </div>
            <div className="field">
              <label htmlFor="telegramChatId">Telegram Chat ID</label>
              <input id="telegramChatId" type="text" maxLength={40} value={form.telegramChatId} onChange={(e) => set('telegramChatId', e.target.value)} aria-invalid={!!fields.telegramChatId} />
              <p className="hint">For SLA alerts on Telegram (optional).</p>
              {err('telegramChatId')}
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="roleProfileId">Role Profile</label>
              <select id="roleProfileId" value={form.roleProfileId} onChange={(e) => set('roleProfileId', e.target.value)} aria-invalid={!!fields.roleProfileId}>
                <option value="">— None —</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <p className="hint">The profile's roles are given automatically. Tick extra roles below if needed.</p>
              {err('roleProfileId')}
            </div>
            <div className="field">
              <label htmlFor="engineerId">Linked Engineer</label>
              <select id="engineerId" value={form.engineerId} onChange={(e) => set('engineerId', e.target.value)} aria-invalid={!!fields.engineerId}>
                <option value="">— None —</option>
                {engineers.map((en) => (
                  <option key={en.id} value={en.id}>
                    {en.engineerName} ({en.erpnextEmployeeId})
                  </option>
                ))}
              </select>
              <p className="hint">For engineer logins.</p>
              {err('engineerId')}
            </div>
          </div>
          <RoleChecks roles={roles} value={form.roleIds} onChange={(ids) => set('roleIds', ids)} locked={profiles.find((p) => String(p.id) === form.roleProfileId)?.roleIds ?? []} />
          {err('roleIds')}
          {editing === 'new' && (
            <div className="field">
              <label htmlFor="password">
                Password <span className="req">*</span>
              </label>
              <input id="password" type="text" autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} aria-invalid={!!fields.password} />
              <p className="hint">At least 10 characters, with a letter and a digit.</p>
              {err('password')}
            </div>
          )}
          <div className="field check">
            <input id="isActive" type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} />
            <label htmlFor="isActive">Active (can log in)</label>
          </div>
          {err('isActive')}
          {err('form')}
          <div className="form-actions">
            <button type="submit" className="btn" disabled={busy}>
              {busy ? 'Saving…' : editing === 'new' ? 'Add user' : 'Save changes'}
            </button>
            <button type="button" className="link-btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {resetFor && (
        <form className="card form" onSubmit={reset} noValidate style={{ marginBottom: 16 }}>
          <h2 className="section-title">New password for {resetFor.fullName || resetFor.username}</h2>
          <div className="inline-add">
            <input type="text" aria-label="New password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            <button type="submit" className="btn btn-small">
              Set password
            </button>
            <button type="button" className="link-btn" onClick={() => setResetFor(null)}>
              Cancel
            </button>
          </div>
          {resetError && <p className="error">{resetError}</p>}
        </form>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email / login</th>
              <th>Mobile</th>
              <th>Roles</th>
              <th>Engineer</th>
              <th>Last login</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {!rows && (
              <tr>
                <td colSpan={8} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {rows?.map((u) => (
              <tr key={u.id}>
                <td>
                  {u.fullName || <span className="muted">—</span>} {u.id === me?.id && <span className="muted small">(you)</span>}
                </td>
                <td>
                  {u.email ?? <span className="muted">no email</span>}
                  {u.username !== u.email && <div className="muted small">{u.username}</div>}
                </td>
                <td>{u.mobile || <span className="muted">—</span>}</td>
                <td>
                  {u.roleProfileName && <div className="small"><b>{u.roleProfileName}</b> (profile)</div>}
                  {u.roles.map((r) => (
                    <span key={r} className={r === 'Admin' ? 'badge badge-teal' : 'badge badge-blue'} style={{ marginRight: 4 }}>
                      {r}
                    </span>
                  ))}
                  {!u.roles.length && !u.roleProfileName && <span className="muted">no role</span>}
                </td>
                <td>{u.engineerName ?? <span className="muted">—</span>}</td>
                <td>{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : <span className="muted">never</span>}</td>
                <td>
                  <span className={u.isActive ? 'badge' : 'badge badge-grey'}>{u.isActive ? 'Active' : 'Switched off'}</span>
                </td>
                <td>
                  <div className="row-actions" hidden={!canWrite}>
                    <button type="button" className="link-btn" onClick={() => open(u)}>
                      Edit
                    </button>
                    <button type="button" className="link-btn" onClick={() => { setResetFor(u); setNewPassword(''); setResetError(''); }}>
                      Reset password
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows?.some((u) => !u.email || !u.mobile) && <p className="hint">Users without email or mobile were made before roles existed. Edit them to add these.</p>}
    </>
  );
}
