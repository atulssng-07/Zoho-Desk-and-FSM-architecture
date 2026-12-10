/** 1.4 All assets: search and filter (customer page links here filtered by site). */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, formatDate, getMeta, type AssetList as ListData, type Meta } from '../api';

export function WarrantyBadge({ status }: { status: string | null }) {
  if (!status) return <span className="muted">—</span>;
  return <span className={`badge${status === 'Expired' ? ' badge-red' : ''}`}>{status}</span>;
}

export function AssetList() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const q = get('q');
  const page = Number(get('page') || '1') || 1;

  const [data, setData] = useState<ListData | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [search, setSearch] = useState(q);
  const [error, setError] = useState('');

  useEffect(() => setSearch(q), [q]);
  useEffect(() => {
    getMeta().then(setMeta).catch(() => undefined);
  }, []);

  const queryString = params.toString();
  useEffect(() => {
    setData(null);
    api<ListData>('GET', `/assets?${queryString}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load assets.'));
  }, [queryString]);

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

  // When opened from a site, show which site and its customer
  const siteFilter = get('siteId') && data?.items[0] ? `${data.items[0].siteName} (${data.items[0].customerName})` : get('siteId') ? 'one site' : '';

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Assets</h1>
          <p className="muted">Equipment at customer sites. Add an asset from its customer's page.</p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {siteFilter && (
        <p className="filter-chip">
          Showing assets at <strong>{siteFilter}</strong>{' '}
          <button type="button" className="link-btn" onClick={() => update({ siteId: '', customerId: '' })}>
            Show all
          </button>
        </p>
      )}

      <form className="filters" onSubmit={submit}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Code, serial, brand, model, IP or location" aria-label="Search assets" />
        <select value={get('category')} onChange={(e) => update({ category: e.target.value })} aria-label="Category">
          <option value="">All categories</option>
          {meta?.optionsAll.assetCategories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select value={get('status')} onChange={(e) => update({ status: e.target.value })} aria-label="Status">
          <option value="">All statuses</option>
          {meta?.optionsAll.assetStatuses.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={get('warranty')} onChange={(e) => update({ warranty: e.target.value })} aria-label="Warranty">
          <option value="">Any warranty</option>
          <option value="in">In warranty</option>
          <option value="expired">Expired</option>
          <option value="none">No warranty date</option>
        </select>
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        {[...params.keys()].length > 0 && (
          <Link to="/assets" className="link">
            Clear
          </Link>
        )}
      </form>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Category</th>
              <th>Brand / Model</th>
              <th>Serial No.</th>
              <th>Customer · Site</th>
              <th>Location</th>
              <th>Warranty</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {!data && (
              <tr>
                <td colSpan={8} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  No assets found.
                </td>
              </tr>
            )}
            {data?.items.map((a) => (
              <tr key={a.id}>
                <td className="mono">
                  <Link to={`/customers/${a.customerId}/assets/${a.id}/edit`}>{a.assetCode}</Link>
                </td>
                <td>{a.category}</td>
                <td>
                  {a.brand} <span className="muted">{a.modelNo}</span>
                  {a.parentCode && <div className="sub">under {a.parentCode}</div>}
                </td>
                <td className="mono">{a.serialNo || '—'}</td>
                <td>
                  <Link to={`/customers/${a.customerId}`}>{a.customerName}</Link>
                  <div className="sub">{a.siteName}</div>
                </td>
                <td>
                  {a.locationDetail || '—'}
                  {a.ipAddress && <div className="sub mono">{a.ipAddress}</div>}
                </td>
                <td>
                  <WarrantyBadge status={a.warrantyStatus} />
                  {a.warrantyEnd && <div className="sub">{formatDate(a.warrantyEnd)}</div>}
                </td>
                <td>
                  <span className={`badge${a.status === 'Active' ? '' : a.status === 'Under repair' ? ' badge-amber' : ' badge-grey'}`}>{a.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.pages > 1 && (
        <div className="step-links">
          {data.page > 1 && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(page - 1) })}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {data.page} of {data.pages} · {data.total} assets
          </span>
          {data.page < data.pages && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(page + 1) })}>
              Next →
            </button>
          )}
        </div>
      )}
    </>
  );
}
