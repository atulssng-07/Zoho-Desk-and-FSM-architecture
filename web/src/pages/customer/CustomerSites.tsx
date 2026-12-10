/** Customer tab 2: this customer's sites. */
import { Link } from 'react-router';
import { api } from '../../api';
import { useCustomer } from './CustomerLayout';
import { Can } from '../../App';

export function CustomerSites() {
  const { data, act, busy } = useCustomer();
  const { customer, sites } = data;
  const base = `/customers/${customer.id}`;

  return (
    <section className="card">
      <div className="card-head">
        <h2>Sites ({sites.length})</h2>
        <Can doc="Site" action="create">
        <Link to={`${base}/sites/new`} className="btn">
          Add site
        </Link>
        </Can>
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
                <td>
                  <Link to={`${base}/sites/${s.id}/edit`}>{s.siteName}</Link>
                  {s.hasLocation === false && <span className="badge badge-amber loc-badge" title="Open the site and send the customer a location link">No location</span>}
                  {s.hasLocation && s.locationSource && s.locationSource !== 'Entered' && <span className="muted small"> · 📍 {s.locationSource}</span>}
                </td>
                <td>{s.city}</td>
                <td>{s.zone}</td>
                <td>{s.contactName || '—'}</td>
                <td className="num">
                  <Link to={`${base}/assets?siteId=${s.id}`}>{s.assetsCount ?? 0}</Link>
                </td>
                <td>
                  <span className={`badge${s.status === 'Inactive' ? ' badge-grey' : ''}`}>{s.status}</span>
                </td>
                <td className="actions">
                  <div className="row-actions">
                    {s.status === 'Active' && (
                      <Can doc="Asset" action="create">
                      <Link to={`${base}/assets/new?siteId=${s.id}`} className="link">
                        Add asset
                      </Link>
                      </Can>
                    )}
                    <Link to={`${base}/sites/${s.id}/edit`} className="link">
                      Edit
                    </Link>
                    <button
                      type="button"
                      className="link-btn text-error"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Remove site ${s.siteName}?`)) {
                          void act(() => api('DELETE', `${base}/sites/${s.id}`), 'Site removed.');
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
  );
}
