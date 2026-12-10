/** Customer tab 4: this customer's AMC contracts. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, formatDate, formatMoney, type AmcRow, type AmcStatus } from '../../api';
import { useCustomer } from './CustomerLayout';
import { Can } from '../../App';

export function AmcStatusBadge({ status }: { status: AmcStatus }) {
  const cls: Record<AmcStatus, string> = {
    Active: '',
    Upcoming: ' badge-blue',
    Expiring: ' badge-amber',
    Expired: ' badge-red',
    Renewed: ' badge-grey',
    Draft: ' badge-grey',
  };
  return <span className={`badge${cls[status]}`}>{status}</span>;
}

export function CustomerAmc() {
  const { data } = useCustomer();
  const { customer, sites } = data;
  const base = `/customers/${customer.id}/amc`;
  const [rows, setRows] = useState<AmcRow[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<AmcRow[]>('GET', `/customers/${customer.id}/amc`)
      .then(setRows)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load AMC contracts.'));
  }, [customer.id]);

  return (
    <section className="card">
      <div className="card-head">
        <h2>AMC Contracts {rows ? `(${rows.length})` : ''}</h2>
        {sites.length ? (
          <Can doc="AMC Contract" action="create">
          <Link to={`${base}/new`} className="btn">
            New AMC contract
          </Link>
          </Can>
        ) : (
          <Link to={`/customers/${customer.id}/sites/new`} className="btn btn-secondary">
            Add a site first
          </Link>
        )}
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Contract No.</th>
              <th>Type</th>
              <th>Period</th>
              <th>Sites</th>
              <th>Categories</th>
              <th className="num">Value</th>
              <th className="num">Assets</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {!rows && (
              <tr>
                <td colSpan={8} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {rows?.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  No AMC contracts yet for this customer.
                </td>
              </tr>
            )}
            {rows?.map((c) => (
              <tr key={c.id}>
                <td className="mono">
                  <Link to={`${base}/${c.id}`}>{c.contractNo}</Link>
                </td>
                <td>
                  {c.contractType}
                  {c.partsCovered && <div className="sub">parts covered</div>}
                </td>
                <td>
                  {formatDate(c.startDate)} – {formatDate(c.endDate)}
                  {(c.status === 'Active' || c.status === 'Expiring') && <div className="sub">{c.daysLeft} days left</div>}
                </td>
                <td>{c.siteNames.join(', ')}</td>
                <td>{c.categories.join(', ')}</td>
                <td className="num">{formatMoney(c.contractValue)}</td>
                <td className="num">{c.assetsCount}</td>
                <td>
                  <AmcStatusBadge status={c.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
