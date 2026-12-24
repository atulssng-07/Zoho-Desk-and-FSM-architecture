/** 1.7 Ticket Categories: category > sub-category tree. */
import { PageActions } from '../components/PageNav';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, type TicketCategoryRow } from '../api';
import { Can } from '../App';

const PRIORITY_BADGE: Record<string, string> = { P1: 'badge badge-red', P2: 'badge badge-amber', P3: 'badge badge-blue', P4: 'badge badge-grey' };

export function TicketCategoryList() {
  const [rows, setRows] = useState<TicketCategoryRow[] | null>(null);
  const [showOff, setShowOff] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api<TicketCategoryRow[]>('GET', '/ticket-categories')
      .then(setRows)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load categories.'));
  }, []);

  const shown = rows?.filter((r) => showOff || r.isActive) ?? null;
  const offCount = rows?.filter((r) => !r.isActive).length ?? 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Work Order Categories</h1>
          <p className="muted">What a work order is about. The default priority, skill and time fill in on a new work order and guide dispatch.</p>
        </div>
        <PageActions>
        <Can doc="Ticket Category" action="create">
        <Link to="/ticket-categories/new" className="btn">
          + Add category
        </Link>
        </Can>
        </PageActions>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {offCount > 0 && (
        <label className="check-item" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> Show switched-off ({offCount})
        </label>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Category</th>
              <th>Default priority</th>
              <th>Skill needed</th>
              <th>Est. time</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {!shown && (
              <tr>
                <td colSpan={6} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {shown?.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  No categories yet.
                </td>
              </tr>
            )}
            {shown?.map((c) => (
              <tr key={c.id} className={c.parentId ? 'sub-row' : 'top-row'}>
                <td>
                  {c.parentId ? <span className="tree-mark">└</span> : null}
                  <Link to={`/ticket-categories/${c.id}/edit`} className={c.parentId ? '' : 'strong'}>
                    {c.categoryName}
                  </Link>
                </td>
                <td>
                  <span className={PRIORITY_BADGE[c.defaultPriority] ?? 'badge'}>{c.defaultPriority}</span>
                </td>
                <td>{c.skillName ?? <span className="muted">—</span>}</td>
                <td>{c.estHours ? `${c.estHours} h` : <span className="muted">—</span>}</td>
                <td>
                  <span className={c.isActive ? 'badge' : 'badge badge-grey'}>{c.isActive ? 'Active' : 'Switched off'}</span>
                </td>
                <td>
                  {!c.parentId && c.isActive && (
                    <Can doc="Ticket Category" action="create">
                    <Link to={`/ticket-categories/new?parent=${c.id}`} className="link small">
                      + Sub-category
                    </Link>
                    </Can>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
