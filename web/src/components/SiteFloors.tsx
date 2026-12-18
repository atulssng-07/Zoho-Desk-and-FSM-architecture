/** Floors of a site (Site page): add, rename, order, switch off; delete only when no work order uses the floor. */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { useCan } from '../App';

type Floor = { id: number; name: string; sortOrder: number; isActive: boolean; workOrders: number };

export function SiteFloors({ customerId, siteId }: { customerId: number; siteId: number }) {
  const canEdit = useCan('Site', 'write');
  const base = `/customers/${customerId}/sites/${siteId}/floors`;
  const [list, setList] = useState<Floor[]>([]);
  const [name, setName] = useState('');
  const [edit, setEdit] = useState<{ id: number; name: string } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api<Floor[]>('GET', base).then(setList).catch(() => undefined), [base]);
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Not saved.');
    }
  };
  const move = (f: Floor, dir: -1 | 1) => {
    const i = list.findIndex((x) => x.id === f.id);
    const other = list[i + dir];
    if (!other) return;
    void run(async () => {
      await api('PUT', `${base}/${f.id}`, { sortOrder: other.sortOrder });
      await api('PUT', `${base}/${other.id}`, { sortOrder: f.sortOrder === other.sortOrder ? f.sortOrder + dir * -1 : f.sortOrder });
    });
  };
  return (
    <section className="card floors-card">
      <h2 className="section-title">
        Floors <span className="count">{list.length}</span>
      </h2>
      <p className="muted small">Floors, blocks or areas of this site. Work orders can name one, and the work order history matches on it.</p>
      {error && <div className="alert alert-error">{error}</div>}
      {list.length === 0 && <p className="muted">No floors yet.</p>}
      <ul className="floors-list">
        {list.map((f, i) => (
          <li key={f.id} className={f.isActive ? '' : 'off'}>
            {edit?.id === f.id ? (
              <span className="inline-add">
                <input autoFocus maxLength={60} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void run(() => api('PUT', `${base}/${f.id}`, { name: edit.name })).then(() => setEdit(null)))} />
                <button type="button" className="btn btn-small" onClick={() => void run(() => api('PUT', `${base}/${f.id}`, { name: edit.name })).then(() => setEdit(null))}>
                  Save
                </button>
                <button type="button" className="btn btn-small btn-secondary" onClick={() => setEdit(null)}>
                  Cancel
                </button>
              </span>
            ) : (
              <>
                <span className="floor-name">{f.name}</span>
                <span className="muted small">
                  {f.workOrders} work order{f.workOrders === 1 ? '' : 's'}
                  {f.isActive ? '' : ' · off'}
                </span>
                {canEdit && (
                  <span className="floor-tools">
                    <button type="button" className="link-btn small" disabled={i === 0} onClick={() => move(f, -1)} aria-label="Move up">
                      ↑
                    </button>
                    <button type="button" className="link-btn small" disabled={i === list.length - 1} onClick={() => move(f, 1)} aria-label="Move down">
                      ↓
                    </button>
                    <button type="button" className="link-btn small" onClick={() => setEdit({ id: f.id, name: f.name })}>
                      Rename
                    </button>
                    <button type="button" className="link-btn small" onClick={() => void run(() => api('PUT', `${base}/${f.id}`, { isActive: !f.isActive }))}>
                      {f.isActive ? 'Switch off' : 'Switch on'}
                    </button>
                    {f.workOrders === 0 && (
                      <button type="button" className="link-btn small" onClick={() => window.confirm(`Delete ${f.name}?`) && void run(() => api('DELETE', `${base}/${f.id}`))}>
                        Delete
                      </button>
                    )}
                  </span>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          className="inline-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void run(() => api('POST', base, { name })).then(() => setName(''));
          }}
        >
          <input maxLength={60} placeholder="e.g. Ground Floor" value={name} onChange={(e) => setName(e.target.value)} aria-label="New floor" />
          <button type="submit" className="btn btn-small" disabled={!name.trim()}>
            + Add floor
          </button>
        </form>
      )}
    </section>
  );
}
