/** Setup → Dropdown Options (Admin): add, rename, hide, delete and order drop-down values. */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { api, ApiError, clearMeta, type FixedList, type OptionList, type OptionValue } from '../api';
import { useCan } from '../App';

type Data = { lists: OptionList[]; fixed: FixedList[] };
type Msg = { type: 'success' | 'error'; text: string } | null;

export function DropdownOptions() {
  const [params, setParams] = useSearchParams();
  const canWrite = useCan('Dropdown Option', 'write');
  const [data, setData] = useState<Data | null>(null);
  const [message, setMessage] = useState<Msg>(null);

  const load = useCallback(
    () =>
      api<Data>('GET', '/options')
        .then(setData)
        .catch((err) => setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not load the lists.' })),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const key = params.get('list') ?? data?.lists[0]?.key ?? '';
  const list = data?.lists.find((l) => l.key === key) ?? null;
  const fixedKey = params.get('fixed');
  const fixed = fixedKey ? data?.fixed.find((f) => f.key === fixedKey) : null;

  // Phone: keep the chosen list visible in the sideways list
  useEffect(() => {
    document.querySelector('.opt-link.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [key, fixedKey, data]);

  const modules = data ? [...new Set([...data.lists.map((l) => l.module), ...data.fixed.map((f) => f.module)])] : [];
  const changed = async (text: string) => {
    clearMeta();
    setMessage({ type: 'success', text });
    await load();
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dropdown Options</h1>
          <p className="muted">The choices in drop-down lists across HelpDesk Pro. Changes show in every form straight away.</p>
        </div>
      </div>

      {message && (
        <div className={`alert ${message.type === 'error' ? 'alert-error' : 'alert-success'}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}

      {!data && !message && <p className="muted">Loading…</p>}

      {data && (
        <div className="opt-layout">
          <nav className="opt-nav" aria-label="Lists">
            {modules.map((m) => (
              <div key={m} className="opt-group">
                <h3>{m}</h3>
                {data.lists
                  .filter((l) => l.module === m)
                  .map((l) => (
                    <button
                      type="button"
                      key={l.key}
                      className={`opt-link${!fixed && l.key === key ? ' active' : ''}`}
                      onClick={() => {
                        setMessage(null);
                        setParams({ list: l.key });
                      }}
                    >
                      {l.label} <span className="muted">{l.values.filter((v) => v.isActive).length}</span>
                    </button>
                  ))}
                {data.fixed
                  .filter((f) => f.module === m)
                  .map((f) => (
                    <button
                      type="button"
                      key={f.key}
                      className={`opt-link opt-fixed${fixed?.key === f.key ? ' active' : ''}`}
                      onClick={() => {
                        setMessage(null);
                        setParams({ fixed: f.key });
                      }}
                    >
                      {f.label} <span aria-label="fixed">🔒</span>
                    </button>
                  ))}
              </div>
            ))}
          </nav>

          <div className="opt-main">
            {fixed ? (
              <div className="card">
                <div className="card-head">
                  <h2>{fixed.label}</h2>
                  <span className="badge badge-grey">Fixed</span>
                </div>
                <p className="muted">{fixed.reason} These values drive the workflow rules, so they cannot be changed here.</p>
                <div className="chip-row">
                  {fixed.values.map((v) => (
                    <span key={String(v)} className="chip">
                      {v}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              list && <ListEditor key={list.key} list={list} canWrite={canWrite} onChanged={changed} onError={(text) => setMessage({ type: 'error', text })} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

function ListEditor({ list, canWrite, onChanged, onError }: { list: OptionList; canWrite: boolean; onChanged: (t: string) => Promise<void>; onError: (t: string) => void }) {
  const [adding, setAdding] = useState('');
  const [addError, setAddError] = useState('');
  const [editId, setEditId] = useState<number | null>(null);
  const [editValue, setEditValue] = useState('');
  const [editError, setEditError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showHidden, setShowHidden] = useState(true);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      await onChanged(await fn());
      return true;
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Could not reach the server.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setAddError('');
    setBusy(true);
    try {
      const row = await api<OptionValue>('POST', `/options/${list.key}`, { value: adding });
      setAdding('');
      await onChanged(`"${row.value}" added to ${list.label}.`);
    } catch (err) {
      setAddError(err instanceof ApiError ? (err.fields.value ?? err.message) : 'Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const rename = async (v: OptionValue) => {
    setEditError('');
    setBusy(true);
    try {
      const r = await api<OptionValue & { renamedRecords: number }>('PUT', `/options/values/${v.id}`, { value: editValue });
      setEditId(null);
      await onChanged(
        r.value === v.value ? 'No change.' : `"${v.value}" renamed to "${r.value}"${r.renamedRecords ? `; ${r.renamedRecords} record${r.renamedRecords === 1 ? '' : 's'} updated` : ''}.`,
      );
    } catch (err) {
      setEditError(err instanceof ApiError ? (err.fields.value ?? err.message) : 'Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const move = (index: number, by: -1 | 1) => {
    const ids = list.values.map((v) => v.id);
    const j = index + by;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    void run(async () => {
      await api('PUT', `/options/${list.key}/order`, { ids });
      return 'Order saved.';
    });
  };

  const toggle = (v: OptionValue) =>
    run(async () => {
      await api('PUT', `/options/values/${v.id}`, { isActive: !v.isActive });
      return v.isActive ? `"${v.value}" hidden: new entries cannot pick it; old records keep it.` : `"${v.value}" is back in the list.`;
    });

  const remove = (v: OptionValue) => {
    if (!window.confirm(`Delete "${v.value}" from ${list.label}?`)) return;
    void run(async () => {
      await api('DELETE', `/options/values/${v.id}`);
      return `"${v.value}" deleted.`;
    });
  };

  const hiddenCount = list.values.filter((v) => !v.isActive).length;
  const rows = list.values.map((v, i) => ({ v, i })).filter(({ v }) => showHidden || v.isActive);

  return (
    <div className="card">
      <div className="card-head">
        <h2>{list.label}</h2>
        <span className="muted small">Used in: {list.usedIn}</span>
      </div>
      <p className="muted">{list.help}</p>

      <ul className="opt-values">
        {rows.map(({ v, i }) => (
          <li key={v.id} className={v.isActive ? undefined : 'opt-hidden'}>
            {canWrite && (
              <span className="opt-move">
                <button type="button" className="icon-btn" aria-label={`Move ${v.value} up`} disabled={busy || i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button type="button" className="icon-btn" aria-label={`Move ${v.value} down`} disabled={busy || i === list.values.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </button>
              </span>
            )}

            {editId === v.id ? (
              <form
                className="opt-edit"
                onSubmit={(e) => {
                  e.preventDefault();
                  void rename(v);
                }}
              >
                <input autoFocus type="text" value={editValue} maxLength={list.maxLength} onChange={(e) => setEditValue(e.target.value)} aria-label={`New name for ${v.value}`} />
                <button type="submit" className="btn btn-small" disabled={busy}>
                  Save
                </button>
                <button type="button" className="link-btn" onClick={() => setEditId(null)}>
                  Cancel
                </button>
                {v.usedCount > 0 && <span className="muted small">Also changes {v.usedCount} saved record{v.usedCount === 1 ? '' : 's'}.</span>}
                {editError && <p className="error">{editError}</p>}
              </form>
            ) : (
              <span className="opt-value">
                <strong>{v.value}</strong>
                {v.isSystem && (
                  <span className="badge badge-grey" title={v.lockedReason ?? ''}>
                    🔒 Locked
                  </span>
                )}
                {!v.isActive && <span className="badge badge-amber">Hidden</span>}
                <span className="muted small">{v.usedCount ? `used in ${v.usedCount}` : 'not used'}</span>
                {v.isSystem && v.lockedReason && <span className="muted small opt-reason">{v.lockedReason}</span>}
              </span>
            )}

            {canWrite && editId !== v.id && !v.isSystem && (
              <span className="opt-actions">
                <button
                  type="button"
                  className="link-btn"
                  disabled={busy}
                  onClick={() => {
                    setEditId(v.id);
                    setEditValue(v.value);
                    setEditError('');
                  }}
                >
                  Rename
                </button>
                <button type="button" className="link-btn" disabled={busy} onClick={() => void toggle(v)}>
                  {v.isActive ? 'Hide' : 'Show'}
                </button>
                <button
                  type="button"
                  className="link-btn danger"
                  disabled={busy || v.usedCount > 0}
                  title={v.usedCount > 0 ? 'Used in saved records: hide it instead.' : undefined}
                  onClick={() => remove(v)}
                >
                  Delete
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>

      {hiddenCount > 0 && (
        <label className="check-item small">
          <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Show hidden values ({hiddenCount})
        </label>
      )}

      {canWrite && (
        <form className="opt-add" onSubmit={add}>
          <input
            type="text"
            value={adding}
            maxLength={list.maxLength}
            placeholder={`New ${list.label.toLowerCase()}`}
            onChange={(e) => setAdding(e.target.value)}
            aria-label={`New ${list.label}`}
          />
          <button type="submit" className="btn" disabled={busy || !adding.trim()}>
            Add
          </button>
          {addError && <p className="error">{addError}</p>}
        </form>
      )}

      <p className="muted small opt-help">
        <strong>Hide</strong> keeps the value on old records but stops new entries from picking it. <strong>Delete</strong> works only when no record uses
        it. <strong>Rename</strong> also updates the saved records. 🔒 Locked values are used by program rules.
      </p>
    </div>
  );
}
