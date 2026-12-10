/** 1.12 Files & photos on a ticket, asset, AMC contract or site. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, formatDateTime } from '../api';
import { useAuth, useCan } from '../App';

type Attachment = {
  id: number;
  fileName: string;
  fileType: 'Photo' | 'Video' | 'Document';
  mimeType: string;
  sizeBytes: number;
  caption: string;
  createdAt: string;
  uploadedBy: number | null;
  uploadedByName: string | null;
};

const ACCEPT = '.jpg,.jpeg,.png,.webp,.heic,.heif,.mp4,.mov,.m4v,.3gp,.webm,.mkv,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt';
const MAX_MB = 25;

const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fileUrl = (id: number) => `/api/attachments/${id}/file`;

async function upload(refModule: string, refId: number, file: File, caption: string) {
  const res = await fetch(`/api/attachments?refModule=${refModule}&refId=${refId}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'X-Requested-With': 'HelpDeskPro',
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
      'X-Caption': encodeURIComponent(caption),
    },
    body: file,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.fields?.file ?? data.fields?.caption ?? data.error ?? `Upload failed (${res.status})`);
  }
}

export function Attachments({ refModule, refId, readOnly = false, onChange }: { refModule: 'Ticket' | 'Asset' | 'AMC' | 'Site' | 'Call'; refId: number; readOnly?: boolean; onChange?: () => void }) {
  const { user } = useAuth();
  const parentDoc = ({ Ticket: 'Ticket', Asset: 'Asset', AMC: 'AMC Contract', Site: 'Site', Call: 'Service Call' } as const)[refModule];
  const canAdd = useCan('Attachment', 'create');
  const canParent = useCan(parentDoc, 'write');
  const deleteLevel = user?.perms.Attachment?.delete;
  if (!canAdd || (refModule !== 'Ticket' && refModule !== 'Call' && !canParent)) readOnly = true;
  const [items, setItems] = useState<Attachment[] | null>(null);
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(
    () => api<Attachment[]>('GET', `/attachments?refModule=${refModule}&refId=${refId}`).then(setItems).catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load files.')),
    [refModule, refId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    setError('');
    const problems: string[] = [];
    for (const [n, file] of [...files].entries()) {
      if (file.size > MAX_MB * 1024 * 1024) {
        problems.push(`${file.name}: larger than ${MAX_MB} MB.`);
        continue;
      }
      setBusy(`Uploading ${n + 1} of ${files.length}: ${file.name}…`);
      try {
        await upload(refModule, refId, file, caption);
      } catch (e) {
        problems.push(`${file.name}: ${(e as Error).message}`);
      }
    }
    setBusy('');
    setCaption('');
    if (input.current) input.current.value = '';
    if (problems.length) setError(problems.join(' '));
    await load();
    onChange?.();
  };

  const remove = async (a: Attachment) => {
    if (!window.confirm(`Remove ${a.fileName}?`)) return;
    try {
      await api('DELETE', `/attachments/${a.id}`);
      await load();
      onChange?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not remove the file.');
    }
  };

  const photos = items?.filter((a) => a.fileType === 'Photo' && a.mimeType !== 'image/heic' && a.mimeType !== 'image/heif') ?? [];
  const others = items?.filter((a) => !photos.includes(a)) ?? [];
  const canRemove = (a: Attachment) => !readOnly && (deleteLevel === 'all' || (deleteLevel === 'own' && a.uploadedBy === user?.id));

  return (
    <div className="card attachments" style={{ marginTop: 16 }}>
      <h2 className="section-title">
        Files &amp; photos {items && items.length > 0 && <span className="count">{items.length}</span>}
      </h2>

      {!readOnly && (
        <div className="inline-add">
          <input type="text" maxLength={300} placeholder="Caption (optional), e.g. Before repair" aria-label="Caption for the next upload" value={caption} onChange={(e) => setCaption(e.target.value)} />
          <label className={`btn btn-small ${busy ? 'disabled' : ''}`}>
            + Add files
            <input ref={input} type="file" multiple accept={ACCEPT} hidden disabled={!!busy} onChange={(e) => pick(e.target.files)} aria-label="Choose files to upload" />
          </label>
        </div>
      )}
      {!readOnly && <p className="hint">Photos, videos (mp4, mov), PDF, Word, Excel. Up to {MAX_MB} MB each. On a phone you can take a photo directly.</p>}
      {busy && <p className="muted">{busy}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {items?.length === 0 && !busy && <p className="muted">No files yet.</p>}

      {photos.length > 0 && (
        <div className="thumbs">
          {photos.map((a) => (
            <figure key={a.id}>
              <a href={fileUrl(a.id)} target="_blank" rel="noreferrer">
                <img src={fileUrl(a.id)} alt={a.caption || a.fileName} loading="lazy" />
              </a>
              <figcaption>
                {a.caption || a.fileName}
                <span className="muted small">
                  {' '}
                  · {a.uploadedByName ?? ''} {formatDateTime(a.createdAt)}
                </span>
                {canRemove(a) && (
                  <button type="button" className="link-btn text-error" onClick={() => remove(a)} aria-label={`Remove ${a.fileName}`}>
                    ✕
                  </button>
                )}
              </figcaption>
            </figure>
          ))}
        </div>
      )}

      {others.length > 0 && (
        <ul className="file-list">
          {others.map((a) => (
            <li key={a.id}>
              <span className="badge badge-grey">{a.fileType}</span>{' '}
              <a href={fileUrl(a.id)} target="_blank" rel="noreferrer">
                {a.fileName}
              </a>{' '}
              <span className="muted small">
                {size(a.sizeBytes)} · {a.uploadedByName ?? ''} {formatDateTime(a.createdAt)}
              </span>
              {a.caption && <div className="muted small">{a.caption}</div>}
              {canRemove(a) && (
                <button type="button" className="link-btn text-error" onClick={() => remove(a)} aria-label={`Remove ${a.fileName}`}>
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
