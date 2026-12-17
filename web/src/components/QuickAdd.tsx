/**
 * "+ Add …" inside a dropdown: adds a value without leaving the form.
 *  - Category / Sub-category  → Ticket Category master (permission Ticket Category: create)
 *  - Dropdown Options lists (Charge Type, …) → Setup → Dropdown Options (permission Dropdown Option: write)
 * The new value is selected straight away.
 */
import { useState } from 'react';
import { api, ApiError, clearMeta, type TicketCategoryRow } from '../api';

/** The special option value that opens the add box. */
export const ADD = '__add__';

function Dialog({ title, children, onCancel }: { title: string; children: React.ReactNode; onCancel: () => void }) {
  return (
    <div className="qa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()} onKeyDown={(e) => e.key === 'Escape' && onCancel()}>
      <div className="qa-box card" role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="section-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

const errorOf = (err: unknown, field: string) =>
  err instanceof ApiError ? err.fields[field] ?? Object.values(err.fields)[0] ?? err.message : 'Could not save. Try again.';

/** Add a value to an editable dropdown list. */
export function AddOptionDialog({ listKey, label, onAdded, onCancel }: { listKey: string; label: string; onAdded: (value: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const row = await api<{ value: string }>('POST', `/options/${listKey}`, { value });
      clearMeta();
      onAdded(row.value);
    } catch (err) {
      setError(errorOf(err, 'value'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Add ${label}`} onCancel={onCancel}>
      <div className="field">
        <label htmlFor="qa-value">
          {label} <span className="req">*</span>
        </label>
        <input id="qa-value" type="text" maxLength={60} value={value} autoFocus className={error ? 'invalid' : undefined} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void save())} />
        {error && <p className="error">{error}</p>}
        <p className="hint">Also editable later in Setup → Dropdown Options.</p>
      </div>
      <div className="actions">
        <button type="button" className="btn" disabled={busy || !value.trim()} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Add'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

/** Add a ticket category, or a sub-category under `parent`. */
export function AddCategoryDialog({ parent, onAdded, onCancel }: { parent?: TicketCategoryRow | null; onAdded: (row: TicketCategoryRow) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [priority, setPriority] = useState(parent?.defaultPriority ?? 'P3');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setFields({});
    try {
      const row = await api<TicketCategoryRow>('POST', '/ticket-categories', {
        categoryName: name,
        parentId: parent ? parent.id : null,
        defaultPriority: priority,
        skillId: parent?.skillId ?? null,
        isActive: true,
      });
      onAdded({ ...row, skillName: parent?.skillName ?? null });
    } catch (err) {
      setFields(err instanceof ApiError && Object.keys(err.fields).length ? err.fields : { form: errorOf(err, 'form') });
    } finally {
      setBusy(false);
    }
  };
  const what = parent ? 'Sub-category' : 'Category';
  return (
    <Dialog title={parent ? `Add Sub-category under ${parent.categoryName}` : 'Add Category'} onCancel={onCancel}>
      {Object.entries(fields)
        .filter(([k]) => !['categoryName', 'defaultPriority'].includes(k))
        .map(([k, v]) => (
          <div key={k} className="alert alert-error">
            {v}
          </div>
        ))}
      <div className="field">
        <label htmlFor="qa-name">
          {what} name <span className="req">*</span>
        </label>
        <input id="qa-name" type="text" maxLength={80} value={name} autoFocus placeholder={parent ? 'e.g. NVR not recording' : 'e.g. Biometric'} className={fields.categoryName ? 'invalid' : undefined} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void save())} />
        {fields.categoryName && <p className="error">{fields.categoryName}</p>}
      </div>
      <div className="field">
        <label htmlFor="qa-priority">Default priority</label>
        <select id="qa-priority" value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>
          {['P1', 'P2', 'P3', 'P4'].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        {fields.defaultPriority && <p className="error">{fields.defaultPriority}</p>}
        <p className="hint">Skill and estimated time can be set later in Setup → Work Order Categories.</p>
      </div>
      <div className="actions">
        <button type="button" className="btn" disabled={busy || name.trim().length < 2} onClick={() => void save()}>
          {busy ? 'Saving…' : `Add ${what}`}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
