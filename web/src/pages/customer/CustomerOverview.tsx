/** Customer tab 1: details (read-only, from ERPNext) and contacts. */
import { useParams } from 'react-router';
import { Link } from 'react-router';
import { api, MOBILE_RE } from '../../api';
import { useCustomer } from './CustomerLayout';
import { Can } from '../../App';
import { RecordShell } from '../../components/RecordShell';
import { ContactActions } from '../../components/ContactActions';

function CustomerOverviewInner() {
  const { data, act, busy } = useCustomer();
  const { customer, contacts, sites } = data;
  const siteName = (id: number | null) => (id ? sites.find((s) => s.id === id)?.siteName ?? '' : '');
  const base = `/customers/${customer.id}/contacts`;

  return (
    <>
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
        <p className="hint">Read-only here. Change these in ERPNext; they update on the next sync.</p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Contacts ({contacts.length})</h2>
          <Can doc="Contact" action="create">
          <Link to={`${base}/new`} className="btn">
            Add contact
          </Link>
          </Can>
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
                        <ContactActions size="sm" customerId={customer.id} customerName={customer.customerName} contacts={contacts} contact={c} />
                        {!c.isPrimary && (
                          <button
                            type="button"
                            className="link-btn"
                            disabled={busy}
                            onClick={() => act(() => api('POST', `/customers/${customer.id}/contacts/${c.id}/primary`), `${c.contactName} is now the primary contact.`)}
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

/** Page with the form sidebar (Assigned To, files) and Comments / Activity. */
export function CustomerOverview() {
  const { customerId } = useParams();
  return (
    <RecordShell recordKey="customer" id={customerId ? Number(customerId) : null}>
      <CustomerOverviewInner />
    </RecordShell>
  );
}
