/**
 * ERPNext-style form sidebar for every record page:
 *  left: Assigned To (+) · Attachments (+) · last edited / created
 *  bottom: comment box and the live Activity list (every change, from → to)
 * On a phone the sidebar slides in from the left (☰ button).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { ago } from './maps';

export type RecordKey = 'ticket' | 'call' | 'customer' | 'site' | 'asset' | 'amc' | 'engineer';
type Change = { field: string; label: string; from: string; to: string };
type SidebarData = {
  title: string;
  assigned: { id: number; userId: number; name: string; note: string; createdAt: string }[];
  files: { id: number; fileName: string; fileType: string; sizeBytes: number; caption: string; createdAt: string; uploadedBy: number | null; uploadedByName: string | null }[];
  filesModule: string;
  comments: { id: number; userId: number | null; name: string | null; body: string; createdAt: string; editedAt: string | null }[];
  activity: { id: number; userId: number | null; name: string | null; action: string; changes: Change[]; message: string; createdAt: string }[];
  created: { by: string | null; at: string | null };
  edited: { by: string | null; at: string | null };
  can: { assign: boolean; comment: boolean; files: boolean; deleteFiles: false | 'own' | 'all' };
};
type Person = { id: number; name: string; username: string };

const initials = (name: string | null) =>
  (name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
const COLORS = ['#1d5fbf', '#2b8a3e', '#e8590c', '#7048e8', '#c2255c', '#0b7285', '#5c940d', '#a61e4d'];
const colorOf = (name: string | null) => COLORS[[...(name ?? '?')].reduce((s, c) => s + c.charCodeAt(0), 0) % COLORS.length];
export const Avatar = ({ name, size = 26 }: { name: string | null; size?: number }) => (
  <span className="avatar" style={{ background: colorOf(name), width: size, height: size, fontSize: size * 0.42 }} title={name ?? ''}>
    {initials(name)}
  </span>
);
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const ACCEPT = '.jpg,.jpeg,.png,.webp,.heic,.heif,.mp4,.mov,.m4v,.3gp,.webm,.mkv,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt';
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
let meCache: Promise<number | null> | null = null;
const myId = () => (meCache ??= api<{ user: { id: number } }>('GET', '/auth/me').then((r) => r.user.id).catch(() => { meCache = null; return null; }));

/** Load and refresh (every 15 s, and when told) the sidebar data of one record. */
function useSidebar(recordKey: RecordKey, id: number | null) {
  const [data, setData] = useState<SidebarData | null>(null);
  const load = useCallback(() => {
    if (!id) return;
    api<SidebarData>('GET', `/records/${recordKey}/${id}/sidebar`)
      .then(setData)
      .catch(() => undefined);
  }, [recordKey, id]);
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 15_000);
    // The page saved something: refresh soon (after the save settles)
    let soon: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(soon);
      soon = setTimeout(load, 400);
    };
    window.addEventListener('hdp:changed', changed);
    return () => {
      clearInterval(t);
      clearTimeout(soon);
      window.removeEventListener('hdp:changed', changed);
    };
  }, [load]);
  return { data, reload: load };
}

/**
 * Wrap a record page. `refreshKey`: change it after the page saves something,
 * so the activity list updates at once.
 */
export function RecordShell({ recordKey, id, children, refreshKey }: { recordKey: RecordKey; id: number | null; children: ReactNode; refreshKey?: unknown }) {
  const { data, reload } = useSidebar(recordKey, id);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (refreshKey !== undefined) reload();
  }, [refreshKey, reload]);
  if (!id) return <>{children}</>;
  return (
    <div className="record-shell">
      <button type="button" className="sidebar-toggle" onClick={() => setOpen(true)} aria-label="Open sidebar: assigned, files, activity">
        ☰ <span>Assigned · Files{data ? ` (${data.files.length})` : ''}</span>
      </button>
      {open && <div className="sidebar-backdrop" onClick={() => setOpen(false)} />}
      <aside className={`form-sidebar overlay-sidebar${open ? ' opened' : ''}`} aria-label="Record sidebar">
        <button type="button" className="sidebar-close" onClick={() => setOpen(false)} aria-label="Close sidebar">
          ✕
        </button>
        {data ? <SidebarBody recordKey={recordKey} id={id} data={data} reload={reload} /> : <p className="muted small">Loading…</p>}
      </aside>
      <div className="record-main">
        {children}
        {data && <ActivityList data={data} />}
      </div>
    </div>
  );
}

function SidebarBody({ recordKey, id, data, reload }: { recordKey: RecordKey; id: number; data: SidebarData; reload: () => void }) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [me, setMe] = useState<number | null>(null);
  useEffect(() => {
    void myId().then(setMe);
  }, []);

  const removeFile = async (fileId: number, name: string) => {
    if (!window.confirm(`Remove ${name}?`)) return;
    try {
      await api('DELETE', `/attachments/${fileId}`);
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove.');
    }
  };

  const unassign = async (userId: number) => {
    try {
      await api('DELETE', `/records/${recordKey}/${id}/assign/${userId}`);
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove.');
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    setError('');
    try {
      for (const file of Array.from(files)) {
        const res = await fetch(`/api/attachments?refModule=${data.filesModule}&refId=${id}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'HelpDeskPro', 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-Caption': '' },
          body: file,
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.fields?.file ?? body.error ?? `Upload failed (${res.status})`);
        }
      }
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  return (
    <>
      <section className="sb-section">
        <div className="sb-head">
          <span className="sb-title">
            <span className="sb-icon" aria-hidden>👤</span> Assigned To
          </span>
          {data.can.assign && (
            <button type="button" className="sb-add" aria-label="Assign someone" onClick={() => setPicking((v) => !v)}>
              +
            </button>
          )}
        </div>
        {picking && <AssignPicker recordKey={recordKey} id={id} already={data.assigned.map((a) => a.userId)} onDone={() => { setPicking(false); reload(); }} onCancel={() => setPicking(false)} />}
        {data.assigned.map((a) => (
          <div key={a.userId} className="sb-person" title={a.note || undefined}>
            <Avatar name={a.name} size={22} />
            <span className="sb-name">{a.name}</span>
            {data.can.assign && (
              <button type="button" className="sb-x" aria-label={`Remove ${a.name}`} onClick={() => void unassign(a.userId)}>
                ×
              </button>
            )}
          </div>
        ))}
      </section>

      <section className="sb-section">
        <div className="sb-head">
          <span className="sb-title">
            <span className="sb-icon" aria-hidden>📎</span> Attachments {data.files.length > 0 && <span className="sb-count">{data.files.length}</span>}
          </span>
          {data.can.files && (
            <button type="button" className="sb-add" aria-label="Add photos, videos or files" disabled={uploading} onClick={() => fileInput.current?.click()}>
              {uploading ? '…' : '+'}
            </button>
          )}
          <input ref={fileInput} type="file" accept={ACCEPT} multiple hidden onChange={(e) => void upload(e.target.files)} />
        </div>
        {data.can.files && data.files.length === 0 && <p className="sb-hint">Photos, videos, PDF, Word, Excel · up to 25 MB each. On a phone + opens the camera too.</p>}
        <div className="sb-files">
          {data.files.map((f) => (
            <div key={f.id} className="sb-file-row" title={`${f.fileName} · ${size(f.sizeBytes)}${f.uploadedByName ? ` · ${f.uploadedByName}` : ''}`}>
              <a className="sb-file" href={`/api/attachments/${f.id}/file`} target="_blank" rel="noreferrer">
                {f.fileType === 'Photo' ? <img className="sb-thumb" src={`/api/attachments/${f.id}/file`} alt="" loading="lazy" /> : <span className="sb-ficon">{f.fileType === 'Video' ? '🎬' : '📄'}</span>}
                <span className="sb-fname">{f.caption || f.fileName}</span>
              </a>
              {(data.can.deleteFiles === 'all' || (data.can.deleteFiles === 'own' && f.uploadedBy === me)) && (
                <button type="button" className="sb-x" aria-label={`Remove ${f.fileName}`} onClick={() => void removeFile(f.id, f.fileName)}>
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      <CommentBox recordKey={recordKey} id={id} data={data} reload={reload} me={me} />

      {error && <p className="error small">{error}</p>}

      <section className="sb-meta">
        {data.edited.by && data.edited.at && (
          <p>
            <b>{data.edited.by}</b> last edited this · {ago(data.edited.at)}
          </p>
        )}
        {data.created.at && (
          <p>
            <b>{data.created.by ?? 'Someone'}</b> created this · {ago(data.created.at)}
          </p>
        )}
      </section>
    </>
  );
}

let peopleCache: Promise<Person[]> | null = null;
function AssignPicker({ recordKey, id, already, onDone, onCancel }: { recordKey: RecordKey; id: number; already: number[]; onDone: () => void; onCancel: () => void }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    (peopleCache ??= api<Person[]>('GET', '/records/assignable-users').catch((e) => { peopleCache = null; throw e; }))
      .then(setPeople)
      .catch(() => setError('Could not load users.'));
  }, []);
  const list = people.filter((p) => !already.includes(p.id) && (!q || `${p.name} ${p.username}`.toLowerCase().includes(q.toLowerCase())));
  const save = async () => {
    try {
      await api('POST', `/records/${recordKey}/${id}/assign`, { userIds: chosen, note });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? (err.fields.userIds ?? err.message) : 'Could not assign.');
    }
  };
  return (
    <div className="assign-picker">
      <input type="search" autoFocus placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" />
      <div className="assign-list">
        {list.map((p) => (
          <label key={p.id} className="check-item small">
            <input type="checkbox" checked={chosen.includes(p.id)} onChange={() => setChosen((c) => (c.includes(p.id) ? c.filter((x) => x !== p.id) : [...c, p.id]))} />
            <Avatar name={p.name} size={18} /> {p.name}
          </label>
        ))}
        {list.length === 0 && <span className="muted small">No one else to assign.</span>}
      </div>
      <input type="text" placeholder="Note (optional)" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Assignment note" />
      {error && <p className="error small">{error}</p>}
      <div className="assign-actions">
        <button type="button" className="btn btn-small" disabled={!chosen.length} onClick={() => void save()}>
          Assign
        </button>
        <button type="button" className="link-btn small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Sidebar: comment box and the comments, newest first. */
function CommentBox({ recordKey, id, data, reload, me }: { recordKey: RecordKey; id: number; data: SidebarData; reload: () => void; me: number | null }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<{ id: number; body: string } | null>(null);
  const [all, setAll] = useState(false);

  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api('POST', `/records/${recordKey}/${id}/comments`, { body: text });
      setText('');
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? (err.fields.body ?? err.message) : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const saveEdit = async () => {
    if (!editing) return;
    try {
      await api('PUT', `/records/${recordKey}/${id}/comments/${editing.id}`, { body: editing.body });
      setEditing(null);
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? (err.fields.body ?? err.message) : 'Could not save.');
    }
  };
  const remove = async (commentId: number) => {
    if (!window.confirm('Delete this comment?')) return;
    try {
      await api('DELETE', `/records/${recordKey}/${id}/comments/${commentId}`);
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete.');
    }
  };
  const shown = all ? data.comments : data.comments.slice(0, 5);

  return (
    <section className="sb-section sb-comments">
      <div className="sb-head">
        <span className="sb-title">
          <span className="sb-icon" aria-hidden>💬</span> Comments {data.comments.length > 0 && <span className="sb-count">{data.comments.length}</span>}
        </span>
      </div>
      <textarea
        rows={3}
        placeholder="Write a comment or remark…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
        }}
        aria-label="New comment"
      />
      <div className="sb-comment-actions">
        <span className="muted small">Ctrl + Enter</span>
        <button type="button" className="btn btn-small" disabled={busy || !text.trim()} onClick={() => void send()}>
          {busy ? 'Posting…' : 'Comment'}
        </button>
      </div>
      {error && <p className="error small">{error}</p>}
      {shown.map((c) => (
        <div key={c.id} className="sb-comment">
          <div className="sb-comment-head">
            <Avatar name={c.name} size={20} />
            <b>{c.name ?? 'Someone'}</b>
            <span className="muted" title={when(c.createdAt)}>
              {ago(c.createdAt)}
              {c.editedAt ? ' · edited' : ''}
            </span>
          </div>
          {editing?.id === c.id ? (
            <>
              <textarea rows={3} value={editing.body} onChange={(e) => setEditing({ id: editing.id, body: e.target.value })} aria-label="Edit comment" />
              <div className="sb-comment-actions">
                <button type="button" className="link-btn small" onClick={() => setEditing(null)}>
                  Cancel
                </button>
                <button type="button" className="btn btn-small" onClick={() => void saveEdit()}>
                  Save
                </button>
              </div>
            </>
          ) : (
            <div className="sb-comment-text">{c.body}</div>
          )}
          {me === c.userId && editing?.id !== c.id && (
            <div className="sb-comment-tools">
              <button type="button" className="link-btn small" onClick={() => setEditing({ id: c.id, body: c.body })}>
                Edit
              </button>
              <button type="button" className="link-btn small danger" onClick={() => void remove(c.id)}>
                Delete
              </button>
            </div>
          )}
        </div>
      ))}
      {data.comments.length > 5 && (
        <button type="button" className="link-btn small" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${data.comments.length} comments`}
        </button>
      )}
    </section>
  );
}

/** Bottom of the page: every change, newest first (comments are in the sidebar). */
function ActivityList({ data }: { data: SidebarData }) {
  const [all, setAll] = useState(false);
  const items = all ? data.activity : data.activity.slice(0, 20);
  return (
    <section className="card comments-activity">
      <div className="activity-head first">
        <h2 className="section-title">Activity</h2>
        <span className="muted small">Every change, live</span>
      </div>
      {items.length === 0 && <p className="muted small">Nothing yet.</p>}
      <ol className="activity-list">
        {items.map((a) => (
          <li key={a.id} className="act-change">
            <span className="act-dot" />
            <div className="act-body">
              <div className="act-line">
                <b>{a.name ?? 'System'}</b> {actionText(a)} · <span title={when(a.createdAt)}>{ago(a.createdAt)}</span>
              </div>
              {a.changes.length > 0 && (
                <ul className="act-changes">
                  {a.changes.map((c) => (
                    <li key={c.field}>
                      {c.label}: <s className="muted">{c.from || 'blank'}</s> → <b>{c.to || 'blank'}</b>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ol>
      {data.activity.length > 20 && (
        <button type="button" className="link-btn small" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${data.activity.length} changes`}
        </button>
      )}
    </section>
  );
}

function actionText(a: { action: string; message: string; changes: Change[] }) {
  if (a.action === 'created') return 'created this';
  if (a.action === 'deleted') return 'deleted this';
  if (a.action === 'changed' && a.changes.length) return `changed ${a.changes.length === 1 ? a.changes[0]!.label : `${a.changes.length} fields`}`;
  return a.message ? a.message.charAt(0).toLowerCase() + a.message.slice(1) : a.action;
}
