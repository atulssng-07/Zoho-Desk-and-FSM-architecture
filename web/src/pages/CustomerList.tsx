/** 1.1 Customer list: read-only, synced from ERPNext. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, formatDateTime, type CustomerList as ListData, type SyncLog } from '../api';
import { Can } from '../App';

export function CustomerList() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const page = Number(params.get('page') ?? '1') || 1;

  const [data, setData] = useState<ListData | null>(null);
  const [lastSync, setLastSync] = useState<SyncLog | null>(null);
  const [search, setSearch] = useState(q);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => setSearch(q), [q]);

  useEffect(() => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (status) query.set('status', status);
    if (page > 1) query.set('page', String(page));
    api<ListData>('GET', `/customers?${query}`)
      .then(setData)
      .catch((err) => setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not load customers.' }));
    api<{ customers: SyncLog | null }>('GET', '/sync/erpnext/latest')
      .then((r) => setLastSync(r.customers))
      .catch(() => undefined);
  }, [q, status, page, reload]);

  const applyFilters = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams();
    if (search.trim()) next.set('q', search.trim());
    if (status) next.set('status', status);
    setParams(next);
  };

  const setStatus = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set('status', value);
    else next.delete('status');
    next.delete('page');
    setParams(next);
  };

  const goToPage = (n: number) => {
    const next = new URLSearchParams(params);
    next.set('page', String(n));
    setParams(next);
  };

  const syncNow = async () => {
    setSyncing(true);
    setMessage(null);
    try {
      const res = await api<{ ok: boolean; logs: SyncLog[] }>('POST', '/sync/erpnext');
      const failed = res.logs.find((l) => l.status === 'failed');
      setMessage(failed ? { type: 'error', text: `Sync with ERPNext failed: ${failed.message}` } : { type: 'success', text: 'Sync with ERPNext finished.' });
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Sync failed.' });
    } finally {
      setSyncing(false);
      setReload((n) => n + 1);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Customers</h1>
          <p className="muted">Synced from ERPNext. Add or change customers in ERPNext.</p>
        </div>
        <Can doc="Customer" action="sync">
        <button type="button" className="btn" onClick={syncNow} disabled={syncing}>
          {syncing ? 'Syncing…' : 'Sync now'}
        </button>
        </Can>
      </div>

      {message && (
        <div className={`alert ${message.type === 'error' ? 'alert-error' : 'alert-success'}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}

      {lastSync ? (
        <p className={`sync-line${lastSync.status === 'failed' ? ' text-error' : ''}`}>
          Last sync: {formatDateTime(lastSync.startedAt)} · {lastSync.status} · {lastSync.createdCount} new, {lastSync.updatedCount} updated
          {lastSync.status === 'failed' && ` · ${lastSync.message.slice(0, 200)}`}
        </p>
      ) : (
        <p className="sync-line">
          Not synced yet. Press <strong>Sync now</strong> after adding the ERPNext API key in .env.
        </p>
      )}

      <form className="filters" onSubmit={applyFilters}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, ERPNext ID, GSTIN or mobile" aria-label="Search customers" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          <option value="Active">Active</option>
          <option value="Blocked">Blocked</option>
        </select>
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        {(q || status) && (
          <Link to="/customers" className="link">
            Clear
          </Link>
        )}
      </form>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Customer</th>
              <th>ERPNext ID</th>
              <th>Group</th>
              <th>Primary contact</th>
              <th className="num">Contacts</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {!data && (
              <tr>
                <td colSpan={6} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  No customers found.
                </td>
              </tr>
            )}
            {data?.items.map((c) => (
              <tr key={c.id}>
                <td>
                  <Link to={`/customers/${c.id}`}>{c.customerName}</Link>
                </td>
                <td className="mono">{c.erpnextId}</td>
                <td>{c.customerGroup || '—'}</td>
                <td>
                  {c.primaryContact ? (
                    <>
                      {c.primaryContact.name} <span className="muted">{c.primaryContact.mobile}</span>
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className="num">{c.contactsCount}</td>
                <td>
                  <span className={`badge${c.status === 'Blocked' ? ' badge-red' : ''}`}>{c.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.pages > 1 && (
        <div className="step-links">
          {data.page > 1 && (
            <button type="button" className="link-btn" onClick={() => goToPage(data.page - 1)}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {data.page} of {data.pages} · {data.total} customers
          </span>
          {data.page < data.pages && (
            <button type="button" className="link-btn" onClick={() => goToPage(data.page + 1)}>
              Next →
            </button>
          )}
        </div>
      )}
    </>
  );
}
