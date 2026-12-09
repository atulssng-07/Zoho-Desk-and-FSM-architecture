/** 1.1 Customer detail (read-only) with its 1.2 Contacts. */
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, ApiError, formatDateTime, MOBILE_RE, type CustomerDetailData } from '../api';

export function CustomerDetail() {
  const { customerId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [data, setData] = useState<CustomerDetailData | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<CustomerDetailData>('GET', `/customers/${customerId}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the customer.'));
  }, [customerId]);

  useEffect(load, [load]);

  /** Run an action, then reload and show its message at the top. */
  const act = async (call: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await call();
      navigate(location.pathname, { replace: true, state: { flash: { type: 'success', text: success } } });
    } catch (err) {
      navigate(location.pathname, {
        replace: true,
        state: { flash: { type: 'error', text: err instanceof ApiError ? err.message : 'Something went wrong.' } },
      });
    } finally {
      setBusy(false);
      load();
    }
  };

  if (error) {
    return (
      <>
        <p>
          <Link to="/customers" className="link">
            ← All customers
          </Link>
        </p>
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      </>
    );
  }
  if (!data) return <p className="loading">Loading…</p>;

  const { customer, contacts, sites } = data;
  const siteName = (id: number | null) => (id ? sites.find((s) => s.id === id)?.siteName ?? '' : '');
  const blocked = customer.status === 'Blocked';
  const base = `/customers/${customer.id}/contacts`;

  return (
    <>
      <p>
        <Link to="/customers" className="link">
          ← All customers
        </Link>
      </p>

      <div className="page-head">
        <div>
          <h1>{customer.customerName}</h1>
          <p className="muted">Read-only. Synced from ERPNext{customer.lastSyncedAt ? ` on ${formatDateTime(customer.lastSyncedAt)}` : ''}.</p>
        </div>
        <span className={`badge badge-lg${blocked ? ' badge-red' : ''}`}>{customer.status}</span>
      </div>

      {blocked && (
        <div className="alert alert-warning" role="alert">
          This customer is disabled in ERPNext. Tickets can still be logged, but check with accounts first.
        </div>
      )}

      <section className="card">
        <h2>Customer details</h2>
        <dl className="details">
          <dt>ERPNext Customer ID</dt>
          <dd className="mono">{customer.erpnextId}</dd>
          <dt>Customer Group</dt>
          <dd>{customer.customerGroup || '—'}</dd>
          <dt>GSTIN</dt>
          <dd className="mono">{customer.gstin || '—'}</dd>
          <dt>Billing Address</dt>
          <dd className="pre">{customer.billingAddress || '—'}</dd>
        </dl>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Sites ({sites.length})</h2>
          <Link to={`/customers/${customer.id}/sites/new`} className="btn">
            Add site
          </Link>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Code</th>
                <th>Site</th>
                <th>City</th>
                <th>Zone</th>
                <th>Site contact</th>
                <th className="num">Assets</th>
                <th>Status</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sites.length === 0 && (
                <tr>
                  <td colSpan={8} className="empty">
                    No sites yet. Add the customer's locations so service calls and engineer visits can be planned.
                  </td>
                </tr>
              )}
              {sites.map((s) => (
                <tr key={s.id}>
                  <td className="mono">{s.siteCode}</td>
                  <td>{s.siteName}</td>
                  <td>{s.city}</td>
                  <td>{s.zone}</td>
                  <td>{s.contactName || '—'}</td>
                  <td className="num">
                    <Link to={`/assets?siteId=${s.id}`}>{s.assetsCount ?? 0}</Link>
                  </td>
                  <td>
                    <span className={`badge${s.status === 'Inactive' ? ' badge-grey' : ''}`}>{s.status}</span>
                  </td>
                  <td className="actions">
                    <div className="row-actions">
                      {s.status === 'Active' && (
                        <Link to={`/customers/${customer.id}/assets/new?siteId=${s.id}`} className="link">
                          Add asset
                        </Link>
                      )}
                      <Link to={`/customers/${customer.id}/sites/${s.id}/edit`} className="link">
                        Edit
                      </Link>
                      <button
                        type="button"
                        className="link-btn text-error"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`Remove site ${s.siteName}?`)) {
                            void act(() => api('DELETE', `/customers/${customer.id}/sites/${s.id}`), 'Site removed.');
                          }
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Contacts ({contacts.length})</h2>
          <Link to={`${base}/new`} className="btn">
            Add contact
          </Link>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Designation</th>
                <th>Site</th>
                <th>Mobile</th>
                <th>WhatsApp</th>
                <th>Email</th>
                <th>Source</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {contacts.length === 0 && (
                <tr>
                  <td colSpan={8} className="empty">
                    No contacts yet. Add one, or add it in ERPNext and sync.
                  </td>
                </tr>
              )}
              {contacts.map((c) => {
                const fromErp = !!c.erpnextId;
                return (
                  <tr key={c.id}>
                    <td>
                      {c.contactName} {c.isPrimary && <span className="badge badge-teal">Primary</span>}
                    </td>
                    <td>{c.designation || '—'}</td>
                    <td>{siteName(c.siteId) || '—'}</td>
                    <td className="mono">
                      {c.mobile || '—'}{' '}
                      {!MOBILE_RE.test(c.mobile) && (
                        <span className="badge badge-red" title={`Fix this number in ${fromErp ? 'ERPNext' : 'HelpDesk Pro'}`}>
                          Invalid
                        </span>
                      )}
                    </td>
                    <td className="mono">{c.whatsapp || '—'}</td>
                    <td>{c.email || '—'}</td>
                    <td>{fromErp ? 'ERPNext' : 'HelpDesk Pro'}</td>
                    <td className="actions">
                      <div className="row-actions">
                        {!c.isPrimary && (
                          <button
                            type="button"
                            className="link-btn"
                            disabled={busy}
                            onClick={() => act(() => api('POST', `${'/customers/' + customer.id}/contacts/${c.id}/primary`), `${c.contactName} is now the primary contact.`)}
                          >
                            Make primary
                          </button>
                        )}
                        {!fromErp && (
                          <>
                            <Link to={`${base}/${c.id}/edit`} className="link">
                              Edit
                            </Link>
                            <button
                              type="button"
                              className="link-btn text-error"
                              disabled={busy}
                              onClick={() => {
                                if (window.confirm(`Remove ${c.contactName}?`)) {
                                  void act(() => api('DELETE', `/customers/${customer.id}/contacts/${c.id}`), 'Contact removed.');
                                }
                              }}
                            >
                              Remove
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
