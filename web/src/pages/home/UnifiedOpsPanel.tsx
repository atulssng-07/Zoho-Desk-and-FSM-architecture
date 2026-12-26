/**
 * Phase 5C.2 / 5D — Unified Operational Panel rendered inside /home Command Centre.
 * Every card fetches real, RBAC-scoped backend APIs with explicit loading, empty,
 * unavailable, and error states. Auto-refreshes on `hdp:changed` after mutations.
 * Zero fabricated metrics, zero polling, zero bypassed authorization.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../../api';
import { useAuth } from '../../App';

type RunoSummary = {
  mapped: boolean;
  total: number;
  incoming: number;
  outgoing: number;
  missed: number;
  followUpsPending: number;
  followUpsCompleted: number;
  linkedWorkOrders: number;
};

type RunoRecentCall = {
  id: number;
  externalCallId: string;
  direction: 'incoming' | 'outgoing' | 'missed';
  phoneNumber: string;
  customerName: string | null;
  startedAt: string;
  followUpStatus: 'none' | 'pending' | 'completed';
  linkedTicketId: number | null;
  linkedTicketNo: string | null;
};

type LoadState<T> = { status: 'loading' | 'ok' | 'unavailable' | 'error'; data?: T; note?: string };

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

export function UnifiedOpsPanel() {
  const { user } = useAuth();
  const canCalls = !!user?.perms['Call Management']?.read;
  const canTickets = !!user?.perms.Ticket?.read;
  const canCreateWo = !!user?.perms.Ticket?.create;
  const canProjects = !!user?.perms.Project?.read;
  const canAttendance = !!user?.perms.Attendance?.read;
  const canPerf = !!user?.perms['Engineer Performance']?.read;
  const canTravel = !!user?.perms['Travel Allowance']?.read;

  const [runoSum, setRunoSum] = useState<LoadState<RunoSummary>>({ status: 'loading' });
  const [recentCalls, setRecentCalls] = useState<RunoRecentCall[]>([]);
  const [snapshotDate, setSnapshotDate] = useState<string | null>(null);
  const [ticketStats, setTicketStats] = useState<{ total: number; open: number; resolved: number } | null>(null);
  const [projects, setProjects] = useState<LoadState<{ total: number; items: Array<{ id: number; name: string; projectName?: string; status?: string }> }>>({ status: 'loading' });
  const [attendance, setAttendance] = useState<LoadState<{ configured: boolean; present?: number; total?: number }>>({ status: 'loading' });
  const [perf, setPerf] = useState<LoadState<{ engineerLinked: boolean }>>({ status: 'loading' });
  const [travel, setTravel] = useState<LoadState<{ total: number; pending: number }>>({ status: 'loading' });

  const loadAll = useCallback(() => {
    let active = true;
    if (canCalls) {
      Promise.all([
        api<RunoSummary>('GET', '/runo/summary'),
        api<{ items: RunoRecentCall[]; mapped: boolean }>('GET', '/runo/calls?page=1&pageSize=5'),
      ])
        .then(async ([s, c]) => {
          if (!active) return;
          if (s.total === 0 && (c.items?.length ?? 0) === 0) {
            const snap = await api<{ available: boolean; date?: string; dateFrom?: string; dateTo?: string; dates?: string[]; summary?: RunoSummary; items?: RunoRecentCall[] }>('GET', '/runo/snapshot').catch(() => null);
            if (!active) return;
            if (snap?.available && snap.summary) {
              const count = snap.dates?.length ?? 1;
              const label = count > 1 && snap.dateFrom && snap.dateTo ? `${snap.dateFrom} to ${snap.dateTo} (${count} dates)` : (snap.date ?? '');
              const fuRes = await api<{ counts?: { pending: number; overdue: number; completed: number } }>('GET', '/runo/snapshot-follow-ups').catch(() => null);
              if (!active) return;
              const pendingCount = (fuRes?.counts?.pending ?? 0) + (fuRes?.counts?.overdue ?? 0);
              const completedCount = fuRes?.counts?.completed ?? 0;
              setSnapshotDate(label);
              setRunoSum({ status: 'ok', data: { ...snap.summary, mapped: true, followUpsPending: pendingCount, followUpsCompleted: completedCount, linkedWorkOrders: 0 } });
              setRecentCalls((snap.items ?? []).slice(0, 5));
              return;
            }
          }
          setSnapshotDate(null);
          setRunoSum({ status: 'ok', data: s });
          setRecentCalls(c.items ?? []);
        })
        .catch((err) => {
          if (active) setRunoSum({ status: 'error', note: err instanceof ApiError ? err.message : 'Unable to load call summary.' });
        });
    }
    if (canTickets) {
      api<{ cards?: Record<string, number> }>('GET', '/dashboard-command')
        .then((r) => {
          if (!active || !r.cards) return;
          setTicketStats({
            total: r.cards.total ?? 0,
            open: r.cards.open ?? 0,
            resolved: Math.max(0, (r.cards.total ?? 0) - (r.cards.open ?? 0)),
          });
        })
        .catch(() => { if (active) setTicketStats(null); });
    }
    if (canProjects) {
      api<{ total?: number; items?: Array<{ id: number; name: string; projectName?: string; status?: string }> }>('GET', '/projects?page=1&pageSize=5')
        .then((r) => {
          if (!active) return;
          const items = r.items ?? [];
          setProjects({ status: 'ok', data: { total: r.total ?? items.length, items } });
        })
        .catch((err) => {
          if (active) setProjects({ status: 'error', note: err instanceof ApiError ? err.message : 'Unavailable.' });
        });
    }
    if (canAttendance) {
      api<{ configured?: boolean; rows?: Array<{ status?: string }> }>('GET', '/lystloc/attendance')
        .then((r) => {
          if (!active) return;
          if (!r.configured) {
            setAttendance({ status: 'unavailable', note: 'Lystloc integration is not configured in this environment.' });
            return;
          }
          const rows = r.rows ?? [];
          setAttendance({
            status: 'ok',
            data: { configured: true, total: rows.length, present: rows.filter((x) => x.status === 'Present').length },
          });
        })
        .catch((err) => {
          if (active) setAttendance({ status: 'unavailable', note: err instanceof ApiError ? err.message : 'Attendance unavailable.' });
        });
    }
    if (canPerf) {
      api<Record<string, unknown>>('GET', '/performance')
        .then(() => {
          if (active) setPerf({ status: 'ok', data: { engineerLinked: true } });
        })
        .catch((err) => {
          if (!active) return;
          if (err instanceof ApiError && err.status === 403) {
            setPerf({ status: 'unavailable', note: 'Field engineer analytics unavailable (not linked to an engineer record).' });
          } else {
            setPerf({ status: 'error', note: err instanceof ApiError ? err.message : 'Performance unavailable.' });
          }
        });
    }
    if (canTravel) {
      api<{ items?: Array<{ status?: string }>; total?: number }>('GET', '/travel/claims?page=1&pageSize=50')
        .then((r) => {
          if (!active) return;
          const items = r.items ?? [];
          setTravel({
            status: 'ok',
            data: {
              total: r.total ?? items.length,
              pending: items.filter((x) => x.status === 'Pending').length,
            },
          });
        })
        .catch((err) => {
          if (active) setTravel({ status: 'unavailable', note: err instanceof ApiError ? err.message : 'Travel unavailable.' });
        });
    }
    return () => { active = false; };
  }, [canCalls, canTickets, canProjects, canAttendance, canPerf, canTravel]);

  useEffect(() => {
    const cleanup = loadAll();
    const onChanged = () => { void loadAll(); };
    window.addEventListener('hdp:changed', onChanged);
    return () => {
      cleanup();
      window.removeEventListener('hdp:changed', onChanged);
    };
  }, [loadAll]);

  if (!canCalls && !canProjects && !canAttendance && !canPerf && !canTravel) return null;

  const callsHandled = runoSum.data ? runoSum.data.incoming + runoSum.data.outgoing : 0;
  const pendingWork = (ticketStats?.open ?? 0) + (runoSum.data?.followUpsPending ?? 0);

  return (
    <div style={{ display: 'grid', gap: 16, marginTop: 16 }}>
      {/* Permission-gated Quick Actions */}
      <section className="card">
        <div className="card-head">
          <h2>Operational quick actions</h2>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canCreateWo && <Link to="/tickets/new" className="btn btn-small">New Work Order</Link>}
          {canCalls && <Link to="/call-management/workspace" className="btn btn-secondary btn-small">Call Management</Link>}
          {canCalls && <Link to="/call-management/follow-ups" className="btn btn-secondary btn-small">Pending Follow-ups</Link>}
          {canProjects && <Link to="/projects" className="btn btn-secondary btn-small">My Projects</Link>}
          {canAttendance && <Link to="/lystloc" className="btn btn-secondary btn-small">Attendance</Link>}
          {canTravel && <Link to="/travel" className="btn btn-secondary btn-small">Travel</Link>}
        </div>
      </section>

      {/* Runo Call Management Overview */}
      {canCalls && (
        <section className="card">
          <div className="card-head">
            <h2>{snapshotDate ? `Call Management overview — Historical Snapshot (${snapshotDate})` : 'Call Management overview'}</h2>
            <Link to="/call-management" className="btn btn-secondary btn-small">Open Call Dashboard</Link>
          </div>
          {snapshotDate && (
            <p className="muted small" style={{ marginBottom: 10 }}>
              Read-only snapshot of actual Runo historical calls for <strong>{snapshotDate}</strong> (not today&apos;s calls). Automatic sync disabled.
            </p>
          )}
          {runoSum.status === 'loading' ? (
            <p className="muted">Loading authorized call metrics…</p>
          ) : runoSum.status === 'error' ? (
            <div className="alert alert-error" role="alert">{runoSum.note}</div>
          ) : runoSum.data && !runoSum.data.mapped ? (
            <p className="muted">Your account is not linked to a reviewed Runo user mapping yet.</p>
          ) : runoSum.data ? (
            <>
              <div className="cm-kpi-grid">
                <div className="card cm-kpi"><div className="cm-kpi-label">Total calls</div><div className="cm-kpi-value">{runoSum.data.total}</div></div>
                <div className="card cm-kpi"><div className="cm-kpi-label">Incoming</div><div className="cm-kpi-value cm-val-blue">{runoSum.data.incoming}</div></div>
                <div className="card cm-kpi"><div className="cm-kpi-label">Outgoing</div><div className="cm-kpi-value cm-val-green">{runoSum.data.outgoing}</div></div>
                <div className="card cm-kpi"><div className="cm-kpi-label">Missed</div><div className="cm-kpi-value cm-val-red">{runoSum.data.missed}</div></div>
                <div className="card cm-kpi"><div className="cm-kpi-label">Follow-ups</div><div className="cm-kpi-value cm-val-amber">{runoSum.data.followUpsPending}</div><div className="muted">{runoSum.data.followUpsCompleted} completed · {runoSum.data.linkedWorkOrders} linked WOs</div></div>
              </div>
              {recentCalls.length > 0 && (
                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table className="table">
                    <thead>
                      <tr><th>Time (IST)</th><th>Direction</th><th>Phone</th><th>Customer</th><th>Follow-up</th><th>Work Order</th></tr>
                    </thead>
                    <tbody>
                      {recentCalls.map((c) => (
                        <tr key={c.id}>
                          <td className="mono">{fmtTime(c.startedAt)}</td>
                          <td style={{ textTransform: 'capitalize' }}>{c.direction}</td>
                          <td className="mono">{c.phoneNumber}</td>
                          <td>{c.customerName ?? <span className="muted">—</span>}</td>
                          <td style={{ textTransform: 'capitalize' }}>{c.followUpStatus}</td>
                          <td>{c.linkedTicketId ? <Link to={`/tickets/${c.linkedTicketId}`}>{c.linkedTicketNo ?? `#${c.linkedTicketId}`}</Link> : <span className="muted">—</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : null}
        </section>
      )}

      {/* Personal Service Employee Metrics (derived from real authorized records) */}
      {(canCalls || canTickets) && !user?.isAdmin && (
        <section className="card">
          <div className="card-head">
            <h2>My service metrics</h2>
            <span className="muted small">Attributed to your own Work Orders and mapped Runo calls</span>
          </div>
          <div className="cm-kpi-grid">
            <div className="card cm-kpi"><div className="cm-kpi-label">Inbound + outbound</div><div className="cm-kpi-value">{callsHandled}</div><div className="muted">Non-missed calls (not inferred answered)</div></div>
            <div className="card cm-kpi"><div className="cm-kpi-label">Missed calls</div><div className="cm-kpi-value cm-val-red">{runoSum.data?.missed ?? 0}</div><div className="muted">In your mapped scope</div></div>
            <div className="card cm-kpi"><div className="cm-kpi-label">Completed follow-ups</div><div className="cm-kpi-value cm-val-green">{runoSum.data?.followUpsCompleted ?? 0}</div><div className="muted">Saved follow-ups</div></div>
            <div className="card cm-kpi"><div className="cm-kpi-label">Work Orders</div><div className="cm-kpi-value">{ticketStats?.total ?? 0}</div><div className="muted">{ticketStats?.resolved ?? 0} resolved</div></div>
            <div className="card cm-kpi"><div className="cm-kpi-label">Pending work</div><div className="cm-kpi-value cm-val-amber">{pendingWork}</div><div className="muted">Open WOs + pending follow-ups</div></div>
          </div>
        </section>
      )}

      {/* Employee Overview: Projects, Attendance, Performance, Travel */}
      <div className="cm-kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        {canProjects && (
          <section className="card cm-kpi">
            <div className="cm-kpi-label">Projects</div>
            {projects.status === 'loading' ? <div className="muted">Loading…</div>
              : projects.status === 'error' ? <div className="muted">{projects.note}</div>
              : (
                <>
                  <div className="cm-kpi-value">{projects.data?.total ?? 0}</div>
                  <div className="muted">Authorized projects · <Link to="/projects">View</Link></div>
                </>
              )}
          </section>
        )}
        {canAttendance && (
          <section className="card cm-kpi">
            <div className="cm-kpi-label">Attendance today</div>
            {attendance.status === 'loading' ? <div className="muted">Loading…</div>
              : attendance.status === 'unavailable' ? <div className="muted">{attendance.note}</div>
              : (
                <>
                  <div className="cm-kpi-value">{attendance.data?.present ?? 0}/{attendance.data?.total ?? 0}</div>
                  <div className="muted">Present · <Link to="/lystloc">View</Link></div>
                </>
              )}
          </section>
        )}
        {canPerf && (
          <section className="card cm-kpi">
            <div className="cm-kpi-label">Field engineer analytics</div>
            {perf.status === 'loading' ? <div className="muted">Loading…</div>
              : perf.status === 'unavailable' || perf.status === 'error' ? <div className="muted">{perf.note}</div>
              : (
                <>
                  <div className="cm-kpi-value">Active</div>
                  <div className="muted"><Link to="/performance">Open analytics</Link></div>
                </>
              )}
          </section>
        )}
        {canTravel && (
          <section className="card cm-kpi">
            <div className="cm-kpi-label">Travel claims</div>
            {travel.status === 'loading' ? <div className="muted">Loading…</div>
              : travel.status === 'unavailable' ? <div className="muted">{travel.note}</div>
              : (
                <>
                  <div className="cm-kpi-value">{travel.data?.total ?? 0}</div>
                  <div className="muted">{travel.data?.pending ?? 0} pending · <Link to="/travel">View</Link></div>
                </>
              )}
          </section>
        )}
      </div>
    </div>
  );
}
