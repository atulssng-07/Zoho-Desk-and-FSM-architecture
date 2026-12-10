/** Customer tab 3: this customer's assets, with filters. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, formatDate, getMeta, type AssetList, type Meta } from '../../api';
import { WarrantyBadge } from '../AssetList';
import { useCustomer } from './CustomerLayout';
import { Can } from '../../App';

export function CustomerAssets() {
  const { data } = useCustomer();
  const { customer, sites } = data;
  const base = `/customers/${customer.id}`;

  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const [list, setList] = useState<AssetList | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [search, setSearch] = useState(get('q'));
  const [error, setError] = useState('');

  useEffect(() => {
    getMeta().then(setMeta).catch(() => undefined);
  }, []);

  const queryString = params.toString();
  useEffect(() => {
    const q = new URLSearchParams(queryString);
    q.set('customerId', String(customer.id));
    setList(null);
    api<AssetList>('GET', `/assets?${q}`)
      .then(setList)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load assets.'));
  }, [queryString, customer.id]);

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

  const siteId = get('siteId');
  const page = Number(get('page') || '1') || 1;

  return (
    <section className="card">
      <div className="card-head">
        <h2>Assets {list ? `(${list.total})` : ''}</h2>
        {sites.some((s) => s.status === 'Active') ? (
          <Can doc="Asset" action="create">
          <Link to={`${base}/assets/new${siteId ? `?siteId=${siteId}` : ''}`} className="btn">
            Add asset
          </Link>
          </Can>
        ) : (
          <Link to={`${base}/sites/new`} className="btn btn-secondary">
            Add a site first
          </Link>
        )}
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="filters" onSubmit={submit}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Code, serial, brand, model, IP or location" aria-label="Search assets" />
        <select value={siteId} onChange={(e) => update({ siteId: e.target.value })} aria-label="Site">
          <option value="">All sites</option>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.siteName}
            </option>
          ))}
        </select>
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
          <option value="expired">Warranty expired</option>
          <option value="none">No warranty date</option>
        </select>
        <select value={get('amc')} onChange={(e) => update({ amc: e.target.value })} aria-label="AMC">
          <option value="">AMC: any</option>
          <option value="yes">Under AMC</option>
          <option value="no">Not under AMC</option>
        </select>
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        {queryString && (
          <Link to={`${base}/assets`} className="link">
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
              <th>Site · Location</th>
              <th>Warranty</th>
              <th>AMC</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {!list && (
              <tr>
                <td colSpan={8} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {list?.items.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {queryString ? 'No assets match these filters.' : 'No assets yet for this customer.'}
                </td>
              </tr>
            )}
            {list?.items.map((a) => (
              <tr key={a.id}>
                <td className="mono">
                  <Link to={`${base}/assets/${a.id}/edit`}>{a.assetCode}</Link>
                </td>
                <td>{a.category}</td>
                <td>
                  {a.brand} <span className="muted">{a.modelNo}</span>
                  {a.parentCode && <div className="sub">under {a.parentCode}</div>}
                </td>
                <td className="mono">{a.serialNo || '—'}</td>
                <td>
                  {a.siteName}
                  {(a.locationDetail || a.ipAddress) && (
                    <div className="sub">
                      {a.locationDetail}
                      {a.locationDetail && a.ipAddress ? ' · ' : ''}
                      {a.ipAddress && <span className="mono">{a.ipAddress}</span>}
                    </div>
                  )}
                </td>
                <td>
                  <WarrantyBadge status={a.warrantyStatus} />
                  {a.warrantyEnd && <div className="sub">{formatDate(a.warrantyEnd)}</div>}
                </td>
                <td className="mono">{a.amcNo && a.amcId ? <Link to={`${base}/amc/${a.amcId}`}>{a.amcNo}</Link> : <span className="muted">—</span>}</td>
                <td>
                  <span className={`badge${a.status === 'Active' ? '' : a.status === 'Under repair' ? ' badge-amber' : ' badge-grey'}`}>{a.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {list && list.pages > 1 && (
        <div className="step-links">
          {page > 1 && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(page - 1) })}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {list.page} of {list.pages} · {list.total} assets
          </span>
          {page < list.pages && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(page + 1) })}>
              Next →
            </button>
          )}
        </div>
      )}
    </section>
  );
}
