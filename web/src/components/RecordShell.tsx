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
  files: { id: number; fileName: string; fileType: string; sizeBytes: number; createdAt: string }[];
  filesModule: string;
  comments: { id: number; userId: number | null; name: string | null; body: string; createdAt: string; editedAt: string | null }[];
  activity: { id: number; userId: number | null; name: string | null; action: string; changes: Change[]; message: string; createdAt: string }[];
  created: { by: string | null; at: string | null };
  edited: { by: string | null; at: string | null };
  can: { assign: boolean; comment: boolean; files: boolean };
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
        {data && <CommentsActivity recordKey={recordKey} id={id} data={data} reload={reload} />}
      </div>
    </div>
  );
}

function SidebarBody({ recordKey, id, data, reload }: { recordKey: RecordKey; id: number; data: SidebarData; reload: () => void }) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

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
          {data.can.files && data.can.assign && (
            <button type="button" className="sb-add" aria-label="Attach a file" disabled={uploading} onClick={() => fileInput.current?.click()}>
              {uploading ? '…' : '+'}
            </button>
          )}
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} />
        </div>
        {data.files.slice(0, 8).map((f) => (
          <a key={f.id} className="sb-file" href={`/api/attachments/${f.id}/file`} target="_blank" rel="noreferrer" title={f.fileName}>
            {f.fileType === 'Photo' ? '🖼' : f.fileType === 'Video' ? '🎬' : '📄'} {f.fileName}
          </a>
        ))}
        {data.files.length > 8 && <span className="muted small">+{data.files.length - 8} more in Files</span>}
      </section>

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

/** Comment box + Activity list: comments and every change, newest first, refreshed live. */
function CommentsActivity({ recordKey, id, data, reload }: { recordKey: RecordKey; id: number; data: SidebarData; reload: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [show, setShow] = useState<'all' | 'comments'>('all');
  const [editing, setEditing] = useState<{ id: number; body: string } | null>(null);
  const me = useRef<number | null>(null);
  useEffect(() => {
    api<{ user: { id: number } }>('GET', '/auth/me').then((r) => (me.current = r.user.id)).catch(() => undefined);
  }, []);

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

  type Item = { kind: 'comment'; at: string; c: SidebarData['comments'][number] } | { kind: 'act'; at: string; a: SidebarData['activity'][number] };
  const items: Item[] = [
    ...data.comments.map((c) => ({ kind: 'comment' as const, at: c.createdAt, c })),
    ...(show === 'all' ? data.activity.map((a) => ({ kind: 'act' as const, at: a.createdAt, a })) : []),
  ].sort((x, y) => Date.parse(y.at) - Date.parse(x.at));

  return (
    <section className="card comments-activity">
      <h2 className="section-title">Comments</h2>
      <div className="comment-box">
        <textarea
          rows={3}
          placeholder="Type a comment or remark… (Ctrl + Enter to post)"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
          }}
          aria-label="New comment"
        />
        <div className="comment-actions">
          {error && <span className="error small">{error}</span>}
          <button type="button" className="btn btn-small" disabled={busy || !text.trim()} onClick={() => void send()}>
            {busy ? 'Posting…' : 'Comment'}
          </button>
        </div>
      </div>

      <div className="activity-head">
        <h2 className="section-title">Activity</h2>
        <div className="seg small">
          <button type="button" className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>
            All changes
          </button>
          <button type="button" className={show === 'comments' ? 'on' : ''} onClick={() => setShow('comments')}>
            Comments only
          </button>
        </div>
      </div>
      {items.length === 0 && <p className="muted small">Nothing yet.</p>}
      <ol className="activity-list">
        {items.map((it) =>
          it.kind === 'comment' ? (
            <li key={`c${it.c.id}`} className="act-comment">
              <Avatar name={it.c.name} />
              <div className="act-body">
                <div className="act-line">
                  <b>{it.c.name ?? 'Someone'}</b> commented · <span title={when(it.c.createdAt)}>{ago(it.c.createdAt)}</span>
                  {it.c.editedAt && <span className="muted"> (edited)</span>}
                  {me.current === it.c.userId && editing?.id !== it.c.id && (
                    <span className="act-tools">
                      <button type="button" className="link-btn small" onClick={() => setEditing({ id: it.c.id, body: it.c.body })}>
                        Edit
                      </button>
                      <button type="button" className="link-btn small danger" onClick={() => void remove(it.c.id)}>
                        Delete
                      </button>
                    </span>
                  )}
                </div>
                {editing?.id === it.c.id ? (
                  <div className="comment-box">
                    <textarea rows={2} value={editing.body} onChange={(e) => setEditing({ id: editing.id, body: e.target.value })} aria-label="Edit comment" />
                    <div className="comment-actions">
                      <button type="button" className="btn btn-small" onClick={() => void saveEdit()}>
                        Save
                      </button>
                      <button type="button" className="link-btn small" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="comment-text">{it.c.body}</div>
                )}
              </div>
            </li>
          ) : (
            <li key={`a${it.a.id}`} className="act-change">
              <span className="act-dot" />
              <div className="act-body">
                <div className="act-line">
                  <b>{it.a.name ?? 'System'}</b> {actionText(it.a)} · <span title={when(it.a.createdAt)}>{ago(it.a.createdAt)}</span>
                </div>
                {it.a.changes.length > 0 && (
                  <ul className="act-changes">
                    {it.a.changes.map((c) => (
                      <li key={c.field}>
                        {c.label}: <s className="muted">{c.from || 'blank'}</s> → <b>{c.to || 'blank'}</b>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ),
        )}
      </ol>
    </section>
  );
}

function actionText(a: { action: string; message: string; changes: Change[] }) {
  if (a.action === 'created') return 'created this';
  if (a.action === 'deleted') return 'deleted this';
  if (a.action === 'changed' && a.changes.length) return `changed ${a.changes.length === 1 ? a.changes[0]!.label : `${a.changes.length} fields`}`;
  return a.message ? a.message.charAt(0).toLowerCase() + a.message.slice(1) : a.action;
}
