/** 1.9 Tickets: list with filters. Also used inside a customer (Tickets tab). */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, formatDateTime, PRIORITY_BADGE, SLA_BADGE, STATUS_BADGE, type TicketList as ListData, type UserOption } from '../../api';
import { useAuth } from '../../App';
import { Can } from '../../App';

const STATUSES = ['New', 'Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material', 'Resolved', 'Closed', 'Cancelled'];

export function TicketTable({ data, showCustomer = true }: { data: ListData | null; showCustomer?: boolean }) {
  const cols = showCustomer ? 9 : 8;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Work Order</th>
            <th>Subject</th>
            {showCustomer && <th>Customer</th>}
            <th>Site</th>
            <th>Category</th>
            <th>Priority</th>
            <th>Status</th>
            <th>SLA</th>
            <th>Agent</th>
          </tr>
        </thead>
        <tbody>
          {!data && (
            <tr>
              <td colSpan={cols} className="empty">
                Loading…
              </td>
            </tr>
          )}
          {data?.items.length === 0 && (
            <tr>
              <td colSpan={cols} className="empty">
                No work orders found.
              </td>
            </tr>
          )}
          {data?.items.map((t) => (
            <tr key={t.id}>
              <td className="mono">
                <Link to={`/tickets/${t.id}`}>{t.ticketNo}</Link>
                <div className="muted small">{formatDateTime(t.createdAt)}</div>
              </td>
              <td>{t.subject}</td>
              {showCustomer && (
                <td>
                  <Link to={`/customers/${t.customerId}`}>{t.customerName}</Link>
                </td>
              )}
              <td>{t.siteName}</td>
              <td>{t.categoryName}</td>
              <td>
                <span className={PRIORITY_BADGE[t.priority] ?? 'badge'}>{t.priority}</span>
              </td>
              <td>
                <span className={STATUS_BADGE[t.status] ?? 'badge'}>{t.status}</span>
              </td>
              <td>
                <span className={SLA_BADGE[t.slaStatus] ?? 'badge'}>{t.slaStatus}</span>
                {(t.slaStatus === 'On track' || t.slaStatus === 'At risk') && <div className="muted small">due {formatDateTime(t.resolutionDueAt)}</div>}
              </td>
              <td>{t.agentName || <span className="muted">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TicketList({ customerId }: { customerId?: number }) {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? 'open';
  const priority = params.get('priority') ?? '';
  const sla = params.get('sla') ?? '';
  const agentId = params.get('agentId') ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  // Filters opened from the dashboard cards
  const extra = (['from', 'to', 'coverage', 'overdue', ...(customerId ? [] : ['customerId'])] as const).filter((k) => params.get(k)).map((k) => [k, params.get(k)!] as const);
  const extraKey = extra.map(([k, v]) => `${k}=${v}`).join('&');

  const [data, setData] = useState<ListData | null>(null);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [search, setSearch] = useState(q);
  const [error, setError] = useState('');

  useEffect(() => setSearch(q), [q]);
  useEffect(() => {
    api<UserOption[]>('GET', '/user-options').then(setUsers).catch(() => undefined);
  }, []);

  useEffect(() => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (status !== 'all') query.set('status', status);
    if (priority) query.set('priority', priority);
    if (sla) query.set('sla', sla);
    if (agentId) query.set('agentId', agentId);
    if (customerId) query.set('customerId', String(customerId));
    for (const [k, v] of extra) query.set(k, v);
    if (page > 1) query.set('page', String(page));
    setData(null);
    api<ListData>('GET', `/tickets?${query}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load work orders.'));
  }, [q, status, priority, sla, agentId, customerId, page, extraKey]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const newUrl = customerId ? `/tickets/new?customerId=${customerId}` : '/tickets/new';

  return (
    <>
      {!customerId ? (
        <div className="page-head">
          <div>
            <h1>Work Orders</h1>
            <p className="muted">Service calls from every customer. Open work orders are shown first by default.</p>
          </div>
          <Can doc="Ticket" action="create">
          <Link to={newUrl} className="btn">
            + New work order
          </Link>
          </Can>
        </div>
      ) : (
        <div className="section-head">
          <h2 className="section-title">Work Orders</h2>
          <Can doc="Ticket" action="create">
          <Link to={newUrl} className="btn btn-small">
            + New work order
          </Link>
          </Can>
        </div>
      )}

      {extra.length > 0 && (
        <p className="filter-chips small">
          Filtered:{' '}
          {extra.map(([k, v]) => (
            <span key={k} className="chip">
              {({ from: 'Logged from', to: 'Logged to', coverage: 'Coverage', overdue: 'Overdue', customerId: 'Customer #' } as Record<string, string>)[k]} {k === 'overdue' ? '' : v}
              <button type="button" onClick={() => update({ [k]: '' })} aria-label={`Remove ${k} filter`}>
                ×
              </button>
            </span>
          ))}
        </p>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="filters" onSubmit={submit}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Work Order no., subject, customer, site, mobile" aria-label="Search work orders" />
        <select value={status} onChange={(e) => update({ status: e.target.value === 'open' ? '' : e.target.value })} aria-label="Status">
          <option value="open">Open work orders</option>
          <option value="closed">Resolved / closed / cancelled</option>
          <option value="all">All work orders</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select value={priority} onChange={(e) => update({ priority: e.target.value })} aria-label="Priority">
          <option value="">All priorities</option>
          {['P1', 'P2', 'P3', 'P4'].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <select value={sla} onChange={(e) => update({ sla: e.target.value })} aria-label="SLA">
          <option value="">Any SLA</option>
          {['On track', 'At risk', 'Breached', 'Met'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={agentId} onChange={(e) => update({ agentId: e.target.value })} aria-label="Agent">
          <option value="">Any agent</option>
          {user && <option value={user.id}>My work orders</option>}
          {users
            .filter((u) => u.isActive && u.id !== user?.id)
            .map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName || u.username}
              </option>
            ))}
        </select>
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
      </form>

      <TicketTable data={data} showCustomer={!customerId} />

      {data && data.pages > 1 && (
        <div className="step-links">
          {data.page > 1 && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(data.page - 1) })}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {data.page} of {data.pages} · {data.total} tickets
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
