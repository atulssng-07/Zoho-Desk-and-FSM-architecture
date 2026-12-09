/** 1.3 All sites, across customers: search and filter by zone / status. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, getZones, type SiteList as ListData, type Zone } from '../api';

export function SiteList() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const zoneId = params.get('zoneId') ?? '';
  const status = params.get('status') ?? '';
  const page = Number(params.get('page') ?? '1') || 1;

  const [data, setData] = useState<ListData | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [search, setSearch] = useState(q);
  const [error, setError] = useState('');

  useEffect(() => setSearch(q), [q]);
  useEffect(() => {
    getZones().then(setZones).catch(() => undefined);
  }, []);

  useEffect(() => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (zoneId) query.set('zoneId', zoneId);
    if (status) query.set('status', status);
    if (page > 1) query.set('page', String(page));
    setData(null);
    api<ListData>('GET', `/sites?${query}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load sites.'));
  }, [q, zoneId, status, page]);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    update({ q: search.trim() });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Sites</h1>
          <p className="muted">Every customer location. Add a site from its customer's page.</p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="filters" onSubmit={submit}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Site, code, city, PIN or customer" aria-label="Search sites" />
        <select value={zoneId} onChange={(e) => update({ zoneId: e.target.value })} aria-label="Zone">
          <option value="">All zones</option>
          {zones.map((z) => (
            <option key={z.id} value={z.id}>
              {z.name}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => update({ status: e.target.value })} aria-label="Status">
          <option value="">All statuses</option>
          <option>Active</option>
          <option>Inactive</option>
        </select>
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        {(q || zoneId || status) && (
          <Link to="/sites" className="link">
            Clear
          </Link>
        )}
      </form>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Site</th>
              <th>Customer</th>
              <th>City</th>
              <th>Zone</th>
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
                  No sites found.
                </td>
              </tr>
            )}
            {data?.items.map((s) => (
              <tr key={s.id}>
                <td className="mono">{s.siteCode}</td>
                <td>
                  <Link to={`/customers/${s.customerId}/sites/${s.id}/edit`}>{s.siteName}</Link>
                </td>
                <td>
                  <Link to={`/customers/${s.customerId}`}>{s.customerName}</Link>
                </td>
                <td>{s.city}</td>
                <td>{s.zone}</td>
                <td>
                  <span className={`badge${s.status === 'Inactive' ? ' badge-grey' : ''}`}>{s.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.pages > 1 && (
        <div className="step-links">
          {data.page > 1 && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(data.page - 1) })}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {data.page} of {data.pages} · {data.total} sites
          </span>
          {data.page < data.pages && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(data.page + 1) })}>
              Next →
            </button>
          )}
        </div>
      )}
    </>
  );
}
