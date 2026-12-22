/**
 * One customer: header + tabs. Everything about a customer (contacts,
 * sites, assets, AMC contracts) lives inside these tabs.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, ApiError, formatDateTime, type CustomerDetailData } from '../../api';
import { ContactActions } from '../../components/ContactActions';
import { useCan } from '../../App';

export type CustomerContext = {
  data: CustomerDetailData;
  reload: () => void;
  /** Run an action, then reload and show its message at the top. */
  act: (call: () => Promise<unknown>, success: string) => Promise<void>;
  busy: boolean;
};

export const useCustomer = () => useOutletContext<CustomerContext>();

export function CustomerLayout() {
  const { customerId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [data, setData] = useState<CustomerDetailData | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canHistory = useCan('Communication', 'read');
  const canSerials = useCan('Serial Number', 'read');

  const reload = useCallback(() => {
    api<CustomerDetailData>('GET', `/customers/${customerId}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the customer.'));
  }, [customerId]);

  // Reload on every page change inside the customer, so counts stay right
  useEffect(reload, [reload, location.pathname]);

  const act = async (call: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await call();
      navigate(location.pathname + location.search, { replace: true, state: { flash: { type: 'success', text: success } } });
    } catch (err) {
      navigate(location.pathname + location.search, {
        replace: true,
        state: { flash: { type: 'error', text: err instanceof ApiError ? err.message : 'Something went wrong.' } },
      });
    } finally {
      setBusy(false);
      reload();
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

  const { customer, counts } = data;
  const blocked = customer.status === 'Blocked';
  const base = `/customers/${customer.id}`;

  return (
    <>
      <p>
        <Link to="/customers" className="link">
          ← All customers
        </Link>
      </p>

      <div className="page-head customer-head">
        <div>
          <h1>{customer.customerName}</h1>
          <p className="muted">
            <span className="mono">{customer.erpnextId}</span>
            {customer.customerGroup && ` · ${customer.customerGroup}`}
            {customer.lastSyncedAt && ` · synced from ERPNext ${formatDateTime(customer.lastSyncedAt)}`}
          </p>
        </div>
        <div className="head-actions">
          <ContactActions
            customerId={customer.id}
            customerName={customer.customerName}
            contacts={data.contacts}
            onDone={(text) => navigate(location.pathname + location.search, { replace: true, state: { flash: { type: 'success', text } } })}
          />
          <span className={`badge badge-lg${blocked ? ' badge-red' : ''}`}>{customer.status}</span>
        </div>
      </div>

      {blocked && (
        <div className="alert alert-warning" role="alert">
          This customer is disabled in ERPNext. Work Orders can still be logged, but check with accounts first.
        </div>
      )}

      <nav className="tabs" aria-label="Customer sections">
        <NavLink to={base} end>
          Details &amp; Contacts <span className="count">{counts.contacts}</span>
        </NavLink>
        <NavLink to={`${base}/dashboard`}>Dashboard</NavLink>
        <NavLink to={`${base}/sites`}>
          Sites <span className="count">{counts.sites}</span>
        </NavLink>
        <NavLink to={`${base}/assets`}>
          Assets <span className="count">{counts.assets}</span>
        </NavLink>
        <NavLink to={`${base}/amc`}>
          AMC Contracts <span className="count">{counts.amc}</span>
        </NavLink>
        <NavLink to={`${base}/tickets`}>
          Tickets {counts.openTickets > 0 && <span className="count">{counts.openTickets} open</span>}
        </NavLink>
        {canHistory && <NavLink to={`${base}/communications`}>Communication</NavLink>}
        {canSerials && <Link to={`/serials?customerId=${customer.id}`}>Serial Numbers ↗</Link>}
      </nav>

      <Outlet context={{ data, reload, act, busy } satisfies CustomerContext} />
    </>
  );
}
