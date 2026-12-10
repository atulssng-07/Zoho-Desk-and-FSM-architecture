/** My account: who I am, my role, change my password. */
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useAuth } from '../App';

const ROLE_TEXT: Record<string, string | undefined> = {
  Admin: 'Everything, including users and roles.',
  'Service Coordinator': 'All tickets, the call planner and the masters (sites, assets, AMC, engineers, categories, SLA).',
  Manager: 'All tickets, reports and approvals.',
  'Support Agent': 'Logs tickets and works on own tickets. Cannot cancel or close tickets, or change masters.',
  Engineer: 'Own assigned tickets: notes, photos, In Progress / Visit Required / Resolved.',
  Director: 'Can view everything, cannot change anything.',
};

export function Account() {
  const { user } = useAuth();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', repeat: '' });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFields({});
    setMessage('');
    if (form.newPassword !== form.repeat) return setFields({ repeat: 'The two new passwords are not the same.' });
    setBusy(true);
    try {
      await api('POST', '/auth/password', { currentPassword: form.currentPassword, newPassword: form.newPassword });
      setForm({ currentPassword: '', newPassword: '', repeat: '' });
      setMessage('Password changed.');
    } catch (err) {
      setFields(err instanceof ApiError ? err.fields : { form: 'Could not reach the server.' });
    } finally {
      setBusy(false);
    }
  };

  const err = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);
  if (!user) return null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>My account</h1>
          <p className="muted">
            {user.fullName} · {user.email ?? user.username}
          </p>
        </div>
      </div>
      <div className="card form" style={{ marginBottom: 16 }}>
        <h2 className="section-title">My roles</h2>
        {user.roles.map((r) => (
          <p key={r}>
            <b>{r}</b> {ROLE_TEXT[r] && <span className="muted">– {ROLE_TEXT[r]}</span>}
          </p>
        ))}
        <p className="hint">What each role may do is set by an Admin under Roles &amp; Permissions.</p>
      </div>
      {message && (
        <div className="alert alert-success" role="status">
          {message}
        </div>
      )}
      <form className="card form" onSubmit={submit} noValidate>
        <h2 className="section-title">Change password</h2>
        <div className="field">
          <label htmlFor="currentPassword">Current password</label>
          <input id="currentPassword" type="password" autoComplete="current-password" value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} />
          {err('currentPassword')}
        </div>
        <div className="field">
          <label htmlFor="newPassword">New password</label>
          <input id="newPassword" type="password" autoComplete="new-password" value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} />
          <p className="hint">At least 10 characters, with a letter and a digit.</p>
          {err('newPassword')}
        </div>
        <div className="field">
          <label htmlFor="repeat">New password again</label>
          <input id="repeat" type="password" autoComplete="new-password" value={form.repeat} onChange={(e) => setForm({ ...form, repeat: e.target.value })} />
          {err('repeat')}
        </div>
        {err('form')}
        <div className="form-actions">
          <button type="submit" className="btn" disabled={busy}>
            {busy ? 'Saving…' : 'Change password'}
          </button>
        </div>
      </form>
    </>
  );
}
