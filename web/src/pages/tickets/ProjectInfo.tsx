/** Work order → Project Information (ERPNext project + what has been done under it). Also used on visits. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { FolderKanban } from 'lucide-react';
import { api, formatDateTime } from '../../api';

type Card = {
  id?: number; name: string; projectName?: string; status?: string; customerId?: number | null; customerName?: string | null; customerErpnextId?: string;
  expectedStart?: string | null; expectedEnd?: string | null; projectType?: string; priority?: string; company?: string; salesOrder?: string; percentComplete?: number | null;
  missing?: boolean; limited?: boolean; canReport?: boolean; lastSyncedAt?: string;
  stats?: { workOrders: number; completed: number; pending: number; visits: number; engineers: string; lastActivity: string | null };
};
const fmt = (d?: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

export function ProjectInfoCard({ ticketId, mismatchReason }: { ticketId: number; mismatchReason?: string }) {
  const [p, setP] = useState<Card | null>(null);
  useEffect(() => {
    api<Card | null>('GET', `/tickets/${ticketId}/project`).then(setP).catch(() => setP(null));
  }, [ticketId]);
  if (!p) return null;
  return (
    <section className="card proj-card" aria-labelledby="proj-h">
      <div className="section-head">
        <h2 className="section-title" id="proj-h">
          <FolderKanban size={17} aria-hidden /> Project Information
        </h2>
        {p.id && p.canReport && (
          <Link to={`/projects/${p.id}`} className="btn btn-small btn-secondary">
            View Project Dashboard
          </Link>
        )}
      </div>
      {p.missing ? (
        <p className="muted">ERPNext project {p.name} is not in the synced list (removed in ERPNext or not synced yet).</p>
      ) : p.limited ? (
        <p>
          <b>{p.projectName}</b> <span className="mono muted">{p.name}</span>
        </p>
      ) : (
        <>
          <dl className="kv">
            <dt>Project</dt>
            <dd>
              <b>{p.projectName}</b>
            </dd>
            <dt>ERPNext ID</dt>
            <dd className="mono">{p.name}</dd>
            <dt>Customer</dt>
            <dd>{p.customerId ? <Link to={`/customers/${p.customerId}/dashboard`}>{p.customerName}</Link> : p.customerErpnextId || 'Not linked in ERPNext'}</dd>
            <dt>Status</dt>
            <dd>
              <span className={`badge badge-${p.status === 'Open' ? 'green' : p.status === 'Cancelled' ? 'red' : 'grey'}`}>{p.status || '—'}</span>
              {p.percentComplete !== null && p.percentComplete !== undefined && <span className="muted small"> · {p.percentComplete}% complete</span>}
            </dd>
            <dt>Start → End</dt>
            <dd>
              {fmt(p.expectedStart)} → {fmt(p.expectedEnd)}
            </dd>
            {p.projectType && (
              <>
                <dt>Type</dt>
                <dd>{p.projectType}</dd>
              </>
            )}
            {p.salesOrder && (
              <>
                <dt>Sales Order</dt>
                <dd className="mono">{p.salesOrder}</dd>
              </>
            )}
            <dt>Project manager</dt>
            <dd className="muted">Not recorded in ERPNext Project</dd>
          </dl>
          {mismatchReason && (
            <p className="alert alert-warn small">
              Project of another customer. Reason: {mismatchReason}
            </p>
          )}
          {p.stats && (
            <div className="proj-stats">
              <div>
                <b>{p.stats.workOrders}</b>
                <span>Work orders</span>
              </div>
              <div>
                <b>{p.stats.completed}</b>
                <span>Completed</span>
              </div>
              <div>
                <b>{p.stats.pending}</b>
                <span>Pending</span>
              </div>
              <div>
                <b>{p.stats.visits}</b>
                <span>Visits</span>
              </div>
            </div>
          )}
          {p.stats && (
            <p className="small muted">
              {p.stats.engineers ? `Engineers: ${p.stats.engineers}` : 'No engineer yet'}
              {p.stats.lastActivity && ` · Latest activity ${formatDateTime(p.stats.lastActivity)}`}
            </p>
          )}
        </>
      )}
    </section>
  );
}
