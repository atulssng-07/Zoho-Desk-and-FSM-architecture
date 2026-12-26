/**
 * Call Management (Runo integration) — Phase 5B.3 RBAC-scoped backend integration.
 * Every view loads directly from local PostgreSQL via /api/runo/* endpoints.
 * Navigation lives in the native HelpDesk Pro left sidebar (no horizontal tabs).
 * Zero live Runo API requests, zero polling, zero unrestricted company-wide fixtures.
 */
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Link2,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  ShieldCheck,
  UserX,
  Users,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, NavLink } from 'react-router';
import { api, ApiError } from '../../api';
import { useAuth, useCan } from '../../App';
import type { DemoCallDirection, DemoMatchStatus, DemoRunoStatus } from './fixtures';
import {
  computeRunoSummary,
  filterRunoCalls,
  formatSnapshotRange,
  useRunoCallSource,
  useSnapshotFollowUps,
  type ExtendedMatchStatus,
  type SnapshotFollowUpDisplayStatus,
  type SnapshotFollowUpItem,
  type SnapshotFollowUpPriority,
  type SnapshotMeta,
  type UnifiedRunoCall,
} from './useRunoCallData';

const istInputsToIso = (date: string, time: string): string | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const d = new Date(`${date}T${time}:00+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const isoToIstInputs = (iso: string): { date: string; time: string } => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
};

function PriorityBadge({ priority }: { priority: SnapshotFollowUpPriority }) {
  const cls = priority === 'urgent' || priority === 'high' ? 'cm-badge-red' : priority === 'medium' ? 'cm-badge-amber' : 'cm-badge-muted';
  return <span className={`cm-badge ${cls}`} style={{ textTransform: 'capitalize' }}>{priority}</span>;
}

function DisplayFollowUpBadge({ status }: { status: SnapshotFollowUpDisplayStatus }) {
  if (status === 'completed') return <span className="cm-badge cm-badge-green">Completed</span>;
  if (status === 'overdue') return <span className="cm-badge cm-badge-red">Overdue</span>;
  return <span className="cm-badge cm-badge-amber">Pending</span>;
}

const PAGE_SIZE = 10;

export type RunoCallRow = {
  id: number;
  externalCallId: string;
  sourceDate: string;
  processName: string;
  runoUserId: string | null;
  phoneNumber: string;
  normalizedPhone: string | null;
  contactMatchStatus: DemoMatchStatus;
  startedAt: string;
  durationSeconds: number;
  direction: DemoCallDirection;
  sourceStatus: string | null;
  sourceTag: string | null;
  customerId: number | null;
  customerName: string | null;
  contactId: number | null;
  contactName: string | null;
  engineerId: number | null;
  engineerName: string | null;
  followUpStatus: 'none' | 'pending' | 'completed';
  followUpAt: string | null;
  note: string;
  linkedTicketId: number | null;
  linkedTicketNo: string | null;
  linkedTicketStatus: string | null;
};

type RunoCallsResponse = {
  items: RunoCallRow[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  mapped: boolean;
  employees: Array<{ runoUserId: string; label: string }>;
};

type RunoSummary = {
  mapped: boolean;
  total: number;
  incoming: number;
  outgoing: number;
  missed: number;
  totalDurationSeconds: number;
  avgDurationSeconds: number;
  matched: number;
  ambiguous: number;
  unmatched: number;
  followUpsPending: number;
  followUpsCompleted: number;
  linkedWorkOrders: number;
};

type RunoDirectoryRow = {
  runoUserId: string;
  displayName: string;
  phoneNumber: string;
  email: string;
  designation: string;
  processes: string[];
  syncedAt: string;
  mappedUserId: number | null;
  mappedUsername: string | null;
  mappedFullName: string | null;
  mappedEngineerId: number | null;
  mappedEngineerName: string | null;
  reviewedAt: string | null;
};

const formatDuration = (seconds: number): string => {
  if (seconds <= 0) return '0s';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
};

const formatDateTime = (iso: string): string =>
  new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

function DirectionBadge({ direction }: { direction: DemoCallDirection }) {
  if (direction === 'incoming') return <span className="cm-badge cm-badge-blue"><PhoneIncoming size={13} aria-hidden="true" /> Incoming</span>;
  if (direction === 'outgoing') return <span className="cm-badge cm-badge-green"><PhoneOutgoing size={13} aria-hidden="true" /> Outgoing</span>;
  return <span className="cm-badge cm-badge-red"><PhoneMissed size={13} aria-hidden="true" /> Missed</span>;
}

function MatchBadge({ status, manualLink }: { status: ExtendedMatchStatus; manualLink?: boolean }) {
  if (status === 'matched') {
    return (
      <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
        <span className="cm-badge cm-badge-green">Matched</span>
        {manualLink && <span className="cm-badge cm-badge-blue">Manual</span>}
      </span>
    );
  }
  if (status === 'ambiguous') return <span className="cm-badge cm-badge-amber">Ambiguous</span>;
  if (status === 'internal') return <span className="cm-badge cm-badge-blue">Internal</span>;
  return <span className="cm-badge cm-badge-muted">Unmatched</span>;
}

function FollowUpBadge({ status }: { status: 'none' | 'pending' | 'completed' }) {
  if (status === 'pending') return <span className="cm-badge cm-badge-amber">Pending</span>;
  if (status === 'completed') return <span className="cm-badge cm-badge-green">Completed</span>;
  return <span className="cm-badge cm-badge-muted">None</span>;
}

function StatusNotice() {
  return (
    <div className="alert cm-demo-banner" role="note">
      <Info size={16} aria-hidden="true" />
      <span>
        <strong>Local PostgreSQL records:</strong> Normal browsing, search, and filters make zero Runo API calls.
        Automatic synchronization and historical call-log import remain <strong>disabled</strong>.
      </span>
    </div>
  );
}

function CallFrame({ title, subtitle, adminOnly, children }: { title: string; subtitle: string; adminOnly?: boolean; children: React.ReactNode }) {
  const canRead = useCan('Call Management', 'read');
  const { user } = useAuth();
  if (!canRead || (adminOnly && !user?.isAdmin)) {
    return (
      <div className="card">
        <h1>Access denied</h1>
        <p className="muted">
          {adminOnly
            ? 'This Call Management section is restricted to administrators.'
            : <>Your role does not have permission to view <strong>Call Management</strong>. Ask an administrator to grant access in Role Permissions.</>}
        </p>
      </div>
    );
  }
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          <p className="muted">{subtitle}</p>
        </div>
      </div>
      <StatusNotice />
      {children}
    </>
  );
}

function UnmappedState() {
  return (
    <section className="card">
      <div className="cm-empty">
        <UserX size={28} aria-hidden="true" />
        <p><strong>Runo mapping required</strong></p>
        <p className="muted">Your HelpDesk Pro user account is not yet linked to a reviewed Runo user ID. Ask an administrator to configure your mapping.</p>
      </div>
    </section>
  );
}

function SnapshotBanner({ meta }: { meta: SnapshotMeta | null }) {
  if (!meta) return null;
  const label = formatSnapshotRange(meta);
  return (
    <div className="alert" role="note" style={{ marginBottom: 14, background: '#fff8e6', border: '1px solid #f0c36d', color: '#6a4b00' }}>
      <AlertTriangle size={16} aria-hidden="true" />
      <span>
        <strong>Historical Snapshot (Read-Only):</strong> Actual Runo historical data for <strong>{label}</strong>{meta.capturedAt ? ` (latest capture ${formatDateTime(meta.capturedAt)})` : ''}.
        Local follow-up scheduling and auditable manual customer linking are <strong>supported</strong>; persistent call-log import and Work Order linking remain <strong>disabled</strong>.
        {(meta.duplicatesRemoved ?? 0) > 0 && <> Exact duplicates collapsed: <strong>{meta.duplicatesRemoved}</strong>.</>}
        {(meta.identityConflicts ?? 0) > 0 && <> <strong>Warning:</strong> {meta.identityConflicts} conflicting external call ID(s) flagged for review.</>}
        {(meta.incompleteDates?.length ?? 0) > 0 && <> <strong>Incomplete pagination:</strong> {meta.incompleteDates!.join(', ')} (resume required).</>}
        {(meta.skippedIdentityMismatchFiles ?? 0) > 0 && <> <strong>Note:</strong> {meta.skippedIdentityMismatchFiles} stale snapshot file(s) skipped due to changed Runo mapping.</>}
      </span>
    </div>
  );
}

// ---- 1. Call Dashboard --------------------------------------------------------------------

export function CallDashboard() {
  const { isSnapshot, snapshotMeta, summary: rawSummary, items, loading, error } = useRunoCallSource();
  const snapFu = useSnapshotFollowUps();
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const filteredItems = useMemo(() => filterRunoCalls(items, { fromDate, toDate }), [items, fromDate, toDate]);
  const summary = useMemo(
    () => (rawSummary ? (fromDate || toDate ? computeRunoSummary(filteredItems, rawSummary.mapped) : rawSummary) : null),
    [rawSummary, filteredItems, fromDate, toDate],
  );
  const recent = filteredItems.slice(0, 5);
  const total = summary?.total ?? 0;
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  const perDate = useMemo(() => {
    const list = snapshotMeta?.perDate ?? [];
    return list.filter((d) => (!fromDate || d.date >= fromDate) && (!toDate || d.date <= toDate));
  }, [snapshotMeta, fromDate, toDate]);

  return (
    <CallFrame title="Call Management" subtitle="Overview of authorized telephone-call activity, matching quality, and follow-up workload (Runo).">
      {loading ? (
        <div className="card" aria-busy="true"><p className="muted">Loading call dashboard…</p></div>
      ) : error ? (
        <div className="alert alert-error" role="alert">Could not load call dashboard: {error}</div>
      ) : summary && !summary.mapped ? (
        <UnmappedState />
      ) : (
        <>
          {isSnapshot && <SnapshotBanner meta={snapshotMeta} />}
          {items.length > 0 && (
            <div className="card" style={{ marginBottom: 14 }}>
              <div className="cm-filters">
                <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} aria-label="Dashboard from date" />
                <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} aria-label="Dashboard to date" />
                {(fromDate || toDate) && (
                  <button type="button" className="btn btn-secondary" onClick={() => { setFromDate(''); setToDate(''); }}>Clear dates</button>
                )}
              </div>
            </div>
          )}
          <div className="cm-kpi-grid">
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><Phone size={15} aria-hidden="true" /> Total calls</div>
              <div className="cm-kpi-value">{summary?.total ?? 0}</div>
              <div className="muted">{isSnapshot ? (fromDate || toDate ? `Filtered: ${fromDate || 'start'} to ${toDate || 'end'}` : `Snapshot: ${formatSnapshotRange(snapshotMeta)}`) : 'Authorized records'}</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><PhoneIncoming size={15} aria-hidden="true" /> Incoming</div>
              <div className="cm-kpi-value cm-val-blue">{summary?.incoming ?? 0}</div>
              <div className="muted">{pct(summary?.incoming ?? 0)}% of total</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><PhoneOutgoing size={15} aria-hidden="true" /> Outgoing</div>
              <div className="cm-kpi-value cm-val-green">{summary?.outgoing ?? 0}</div>
              <div className="muted">{pct(summary?.outgoing ?? 0)}% of total</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><PhoneMissed size={15} aria-hidden="true" /> Missed</div>
              <div className="cm-kpi-value cm-val-red">{summary?.missed ?? 0}</div>
              <div className="muted">{pct(summary?.missed ?? 0)}% of total</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><Clock size={15} aria-hidden="true" /> Total duration</div>
              <div className="cm-kpi-value">{formatDuration(summary?.totalDurationSeconds ?? 0)}</div>
              <div className="muted">Avg all calls: {formatDuration(summary?.totalDurationSeconds && total ? Math.round(summary.totalDurationSeconds / total) : 0)}</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><CheckCircle2 size={15} aria-hidden="true" /> Follow-ups</div>
              <div className="cm-kpi-value">
                {(summary?.followUpsPending ?? 0) + (snapFu.data?.counts.pending ?? 0) + (snapFu.data?.counts.overdue ?? 0)}
              </div>
              <div className="muted">
                Pending/overdue · {(summary?.followUpsCompleted ?? 0) + (snapFu.data?.counts.completed ?? 0)} completed
              </div>
            </div>
          </div>

          <div className="cm-split">
            <section className="card">
              <div className="card-head"><h2>Direction breakdown</h2></div>
              <div className="cm-bar-row"><span>Incoming</span><div className="cm-bar"><div className="cm-bar-fill cm-fill-blue" style={{ width: `${pct(summary?.incoming ?? 0)}%` }} /></div><span className="mono">{summary?.incoming ?? 0}</span></div>
              <div className="cm-bar-row"><span>Outgoing</span><div className="cm-bar"><div className="cm-bar-fill cm-fill-green" style={{ width: `${pct(summary?.outgoing ?? 0)}%` }} /></div><span className="mono">{summary?.outgoing ?? 0}</span></div>
              <div className="cm-bar-row"><span>Missed</span><div className="cm-bar"><div className="cm-bar-fill cm-fill-red" style={{ width: `${pct(summary?.missed ?? 0)}%` }} /></div><span className="mono">{summary?.missed ?? 0}</span></div>
            </section>

            <section className="card">
              <div className="card-head"><h2>Customer contact matching</h2></div>
              <div className="cm-bar-row"><span>Matched</span><div className="cm-bar"><div className="cm-bar-fill cm-fill-green" style={{ width: `${pct(summary?.matched ?? 0)}%` }} /></div><span className="mono">{summary?.matched ?? 0}</span></div>
              <div className="cm-bar-row"><span>Ambiguous</span><div className="cm-bar"><div className="cm-bar-fill cm-fill-amber" style={{ width: `${pct(summary?.ambiguous ?? 0)}%` }} /></div><span className="mono">{summary?.ambiguous ?? 0}</span></div>
              <div className="cm-bar-row"><span>Unmatched</span><div className="cm-bar"><div className="cm-bar-fill cm-fill-muted" style={{ width: `${pct(summary?.unmatched ?? 0)}%` }} /></div><span className="mono">{summary?.unmatched ?? 0}</span></div>
            </section>
          </div>

          <section className="card">
            <div className="card-head">
              <h2>Recent calls</h2>
              <NavLink to="/call-management/logs" className="btn btn-secondary">View all call logs</NavLink>
            </div>
            {recent.length === 0 ? (
              <div className="cm-empty"><p className="muted">No authorized call records found.</p></div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>Time (IST)</th><th>Direction</th><th>Phone</th><th>Customer</th><th>Employee</th><th>Match</th><th>Duration</th></tr>
                  </thead>
                  <tbody>
                    {recent.map((c) => (
                      <tr key={c.id}>
                        <td className="mono">{formatDateTime(c.startedAt)}</td>
                        <td><DirectionBadge direction={c.direction} /></td>
                        <td className="mono">{c.phoneNumber}</td>
                        <td>{c.customerId && c.customerName ? <Link to={`/customers/${c.customerId}`}>{c.customerName}</Link> : <span className="muted">—</span>}</td>
                        <td>{c.engineerName ?? <span className="muted">Unmapped ({c.runoUserId ?? '—'})</span>}</td>
                        <td><MatchBadge status={c.contactMatchStatus} /></td>
                        <td className="mono">{formatDuration(c.durationSeconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {isSnapshot && perDate.length > 1 && (
            <section className="card" style={{ marginTop: 14 }}>
              <div className="card-head"><h2>Daily snapshot breakdown ({perDate.length} dates)</h2></div>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>Date</th><th>Total</th><th>Incoming</th><th>Outgoing</th><th>Missed</th><th>Matched</th><th>Unmatched</th><th>Duration</th></tr>
                  </thead>
                  <tbody>
                    {perDate.map((d) => (
                      <tr key={d.date}>
                        <td className="mono">{d.date}</td>
                        <td className="mono">{d.total}</td>
                        <td className="mono">{d.incoming}</td>
                        <td className="mono">{d.outgoing}</td>
                        <td className="mono">{d.missed}</td>
                        <td className="mono">{d.matched}</td>
                        <td className="mono">{d.unmatched}</td>
                        <td className="mono">{formatDuration(d.totalDurationSeconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </CallFrame>
  );
}

// ---- 2. Call Logs -------------------------------------------------------------------------

export function CallLogs() {
  const { isSnapshot, snapshotMeta, summary, items, employees, loading, error } = useRunoCallSource();
  const [search, setSearch] = useState('');
  const [direction, setDirection] = useState<'all' | DemoCallDirection>('all');
  const [runoUserId, setRunoUserId] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<number | null>(null);

  const filtered = useMemo(
    () => filterRunoCalls(items, { search, direction, runoUserId, fromDate, toDate }),
    [items, search, direction, runoUserId, fromDate, toDate],
  );
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const rows: UnifiedRunoCall[] = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <CallFrame title="Call Logs" subtitle="Searchable telephone call history with filters and expandable record details.">
      {isSnapshot && <SnapshotBanner meta={snapshotMeta} />}
      <section className="card">
        <div className="cm-filters">
          <input type="search" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search phone, customer, call ID, note…" aria-label="Search call logs" />
          <select value={direction} onChange={(e) => { setDirection(e.target.value as 'all' | DemoCallDirection); setPage(1); }} aria-label="Filter by call type">
            <option value="all">All types</option><option value="incoming">Incoming</option><option value="outgoing">Outgoing</option><option value="missed">Missed</option>
          </select>
          <select value={runoUserId} onChange={(e) => { setRunoUserId(e.target.value); setPage(1); }} aria-label="Filter by employee">
            <option value="all">All employees</option>
            {employees.map((emp) => <option key={emp.runoUserId} value={emp.runoUserId}>{emp.label}</option>)}
          </select>
          <input type="date" value={fromDate} onChange={(e) => { setFromDate(e.target.value); setPage(1); }} aria-label="From date" />
          <input type="date" value={toDate} onChange={(e) => { setToDate(e.target.value); setPage(1); }} aria-label="To date" />
          <button type="button" className="btn btn-secondary" onClick={() => { setSearch(''); setDirection('all'); setRunoUserId('all'); setFromDate(''); setToDate(''); setPage(1); }}>Clear</button>
        </div>

        {loading ? (
          <div className="cm-empty" aria-busy="true"><p className="muted">Loading call logs…</p></div>
        ) : error ? (
          <div className="alert alert-error" role="alert">Could not load call logs: {error}</div>
        ) : summary && !summary.mapped ? (
          <UnmappedState />
        ) : rows.length === 0 ? (
          <div className="cm-empty"><p className="muted">No authorized calls match the current filters.</p></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Call time (IST)</th><th>Direction</th><th>Phone</th><th>Customer / Contact</th><th>Employee</th><th>Match</th><th>Duration</th><th /></tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const isOpen = expanded === c.id;
                  return (
                    <Fragment key={c.id}>
                      <tr>
                        <td className="mono">{formatDateTime(c.startedAt)}</td>
                        <td><DirectionBadge direction={c.direction} /></td>
                        <td className="mono">{c.phoneNumber}</td>
                        <td>{c.customerId && c.customerName ? <><div><Link to={`/customers/${c.customerId}`}>{c.customerName}</Link></div><div className="muted">{c.contactName ?? ''}</div></> : <span className="muted">Not linked</span>}</td>
                        <td>{c.engineerName ?? <span className="muted">Unmapped ({c.runoUserId ?? '—'})</span>}</td>
                        <td><MatchBadge status={c.contactMatchStatus} /></td>
                        <td className="mono">{formatDuration(c.durationSeconds)}</td>
                        <td><button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setExpanded(isOpen ? null : c.id)} aria-expanded={isOpen}>{isOpen ? 'Hide' : 'Details'}</button></td>
                      </tr>
                      {isOpen && (
                        <tr className="cm-detail-row">
                          <td colSpan={8}>
                            <div className="cm-detail-grid">
                              <div><span className="muted">External Call ID:</span> <span className="mono">{c.externalCallId}</span>{c.identityConflict && <span className="cm-badge cm-badge-amber" style={{ marginLeft: 6 }}>Identity conflict</span>}</div>
                              <div><span className="muted">Source date:</span> <span className="mono">{c.sourceDate}</span></div>
                              <div><span className="muted">Normalized phone:</span> <span className="mono">{c.normalizedPhone ?? 'Unsupported format'}</span></div>
                              <div><span className="muted">Process:</span> {c.processName}</div>
                              <div><span className="muted">Runo User ID:</span> <span className="mono">{c.runoUserId ?? '—'}</span></div>
                              <div><span className="muted">Status / Tag:</span> {c.sourceStatus ?? '—'}{c.sourceTag ? ` · ${c.sourceTag}` : ''}</div>
                              <div><span className="muted">Follow-up:</span> <FollowUpBadge status={c.followUpStatus} /></div>
                              <div><span className="muted">Work Order:</span> {c.linkedTicketId ? <Link to={`/tickets/${c.linkedTicketId}`}>{c.linkedTicketNo ?? `#${c.linkedTicketId}`}</Link> : <span className="muted">None</span>}</div>
                              {c.note && <div><span className="muted">Note:</span> {c.note}</div>}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="cm-pager">
          <span className="muted">Showing {rows.length} of {total} call{total === 1 ? '' : 's'}</span>
          <div className="cm-pager-actions">
            <button type="button" className="btn btn-secondary cm-btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="mono">Page {page} / {totalPages}</span>
            <button type="button" className="btn btn-secondary cm-btn-sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
      </section>
    </CallFrame>
  );
}

// ---- 3. Missed Calls ----------------------------------------------------------------------

export function CallMissed() {
  const canWrite = useCan('Call Management', 'write');
  const { isSnapshot, snapshotMeta, summary, items, loading, error: loadError, reload } = useRunoCallSource();
  const snapFu = useSnapshotFollowUps();
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [schedFp, setSchedFp] = useState<string | null>(null);
  const [schedDate, setSchedDate] = useState('');
  const [schedTime, setSchedTime] = useState('11:00');
  const [schedPriority, setSchedPriority] = useState<SnapshotFollowUpPriority>('medium');
  const [schedNote, setSchedNote] = useState('');

  const scheduledByFp = useMemo(() => {
    const map = new Map<string, SnapshotFollowUpItem>();
    for (const item of snapFu.data?.items ?? []) {
      map.set(item.snapshotFingerprint, item);
    }
    return map;
  }, [snapFu.data]);

  function openSchedule(fp: string) {
    const tomorrow = isoToIstInputs(new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString());
    setSchedFp(fp);
    setSchedDate(tomorrow.date);
    setSchedTime('11:00');
    setSchedPriority('medium');
    setSchedNote('');
    setError('');
  }

  async function submitSnapshotFollowUp(fp: string) {
    const iso = istInputsToIso(schedDate, schedTime);
    if (!iso) {
      setError('Please enter a valid follow-up date and time (IST).');
      return;
    }
    setBusyId(-1);
    setError('');
    try {
      await api('POST', '/runo/snapshot-follow-ups', {
        snapshotFingerprint: fp,
        followUpAt: iso,
        priority: schedPriority,
        note: schedNote,
      });
      setSchedFp(null);
      snapFu.reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to schedule follow-up.');
    } finally {
      setBusyId(null);
    }
  }

  async function markFollowUp(call: UnifiedRunoCall, status: 'pending' | 'completed') {
    if (call.isSnapshot) return;
    setBusyId(call.id);
    try {
      await api('PUT', `/runo/calls/${call.id}/workflow`, { followUpStatus: status });
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update follow-up status.');
    } finally {
      setBusyId(null);
    }
  }

  const missed = useMemo(
    () => filterRunoCalls(items, { direction: 'missed', fromDate, toDate }),
    [items, fromDate, toDate],
  );
  const displayError = error || loadError;

  return (
    <CallFrame title="Missed Calls" subtitle="Unanswered incoming calls requiring manual employee follow-up.">
      {isSnapshot && <SnapshotBanner meta={snapshotMeta} />}
      <section className="card">
        <div className="cm-filters">
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} aria-label="Missed calls from date" />
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} aria-label="Missed calls to date" />
          {(fromDate || toDate) && (
            <button type="button" className="btn btn-secondary" onClick={() => { setFromDate(''); setToDate(''); }}>Clear dates</button>
          )}
        </div>
        <div className="card-head">
          <h2>Missed call queue ({missed.length})</h2>
          <NavLink to="/call-management/follow-ups" className="btn btn-secondary cm-btn-sm">Open Follow-ups</NavLink>
        </div>
        {loading ? (
          <div className="cm-empty" aria-busy="true"><p className="muted">Loading missed calls…</p></div>
        ) : displayError ? (
          <div className="alert alert-error" role="alert">{displayError}</div>
        ) : summary && !summary.mapped ? (
          <UnmappedState />
        ) : missed.length === 0 ? (
          <div className="cm-empty">
            <p className="muted">
              {isSnapshot
                ? `No missed calls exist for snapshot ${fromDate || toDate ? `range ${fromDate || 'start'} to ${toDate || 'end'}` : formatSnapshotRange(snapshotMeta)}.`
                : 'No missed calls recorded for your account.'}
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Time (IST)</th><th>Phone</th><th>Customer</th><th>Employee</th><th>Match</th><th>Follow-up</th><th /></tr>
              </thead>
              <tbody>
                {missed.map((c) => {
                  const snapScheduled = c.fingerprint ? scheduledByFp.get(c.fingerprint) : undefined;
                  const isScheduling = Boolean(c.fingerprint && schedFp === c.fingerprint);
                  return (
                    <Fragment key={c.id}>
                      <tr>
                        <td className="mono">{formatDateTime(c.startedAt)}</td>
                        <td className="mono">{c.phoneNumber}</td>
                        <td>{c.customerId && c.customerName ? <Link to={`/customers/${c.customerId}`}>{c.customerName}</Link> : <span className="muted">Not linked</span>}</td>
                        <td>{c.engineerName ?? <span className="muted">Unmapped ({c.runoUserId ?? '—'})</span>}</td>
                        <td><MatchBadge status={c.contactMatchStatus} /></td>
                        <td>
                          {c.isSnapshot && snapScheduled ? (
                            <DisplayFollowUpBadge status={snapScheduled.displayStatus} />
                          ) : (
                            <FollowUpBadge status={c.followUpStatus} />
                          )}
                        </td>
                        <td>
                          {!canWrite ? (
                            <span className="muted">Read-only</span>
                          ) : c.isSnapshot ? (
                            c.identityConflict ? (
                              <span className="muted">Identity conflict</span>
                            ) : snapScheduled ? (
                              <NavLink to="/call-management/follow-ups" className="btn btn-secondary cm-btn-sm">View</NavLink>
                            ) : c.fingerprint ? (
                              <button type="button" className="btn btn-primary cm-btn-sm" onClick={() => openSchedule(c.fingerprint!)}>
                                Schedule Follow-up
                              </button>
                            ) : (
                              <span className="muted">Unavailable</span>
                            )
                          ) : c.followUpStatus === 'none' ? (
                            <button type="button" className="btn btn-secondary cm-btn-sm" disabled={busyId === c.id} onClick={() => markFollowUp(c, 'pending')}>Schedule follow-up</button>
                          ) : c.followUpStatus === 'pending' ? (
                            <button type="button" className="btn btn-secondary cm-btn-sm" disabled={busyId === c.id} onClick={() => markFollowUp(c, 'completed')}>Complete</button>
                          ) : (
                            <span className="muted">Done</span>
                          )}
                        </td>
                      </tr>
                      {isScheduling && c.fingerprint && (
                        <tr className="cm-detail-row">
                          <td colSpan={7}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                              <label className="small muted">Date <input type="date" value={schedDate} onChange={(e) => setSchedDate(e.target.value)} aria-label="Follow-up date" /></label>
                              <label className="small muted">Time (IST) <input type="time" value={schedTime} onChange={(e) => setSchedTime(e.target.value)} aria-label="Follow-up time (IST)" /></label>
                              <select value={schedPriority} onChange={(e) => setSchedPriority(e.target.value as SnapshotFollowUpPriority)} aria-label="Priority">
                                <option value="low">Low</option>
                                <option value="medium">Medium</option>
                                <option value="high">High</option>
                                <option value="urgent">Urgent</option>
                              </select>
                              <input type="text" value={schedNote} onChange={(e) => setSchedNote(e.target.value)} placeholder="Notes (max 2000 chars)…" aria-label="Follow-up note" style={{ minWidth: 220, flex: 1 }} maxLength={2000} />
                              <button type="button" className="btn btn-primary cm-btn-sm" disabled={busyId === -1} onClick={() => submitSnapshotFollowUp(c.fingerprint!)}>Save</button>
                              <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setSchedFp(null)}>Cancel</button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </CallFrame>
  );
}

// ---- 4. Follow-ups ------------------------------------------------------------------------

export function CallFollowUps() {
  const canWrite = useCan('Call Management', 'write');
  const [data, setData] = useState<RunoCallsResponse | null>(null);
  const snapFu = useSnapshotFollowUps();
  const [statusFilter, setStatusFilter] = useState<'all' | SnapshotFollowUpDisplayStatus>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [reschedId, setReschedId] = useState<number | null>(null);
  const [reschedDate, setReschedDate] = useState('');
  const [reschedTime, setReschedTime] = useState('11:00');
  const [reschedPriority, setReschedPriority] = useState<SnapshotFollowUpPriority>('medium');

  const load = useCallback(() => {
    let active = true;
    setLoading(true);
    api<RunoCallsResponse>('GET', '/runo/calls?followUpStatus=scheduled&page=1&pageSize=50')
      .then((res) => { if (active) { setData(res); setError(''); } })
      .catch((err) => { if (active) setError(err instanceof ApiError ? err.message : 'Unable to load follow-ups.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => load(), [load]);

  async function toggleProdStatus(f: RunoCallRow) {
    setBusyKey(`prod-${f.id}`);
    try {
      await api('PUT', `/runo/calls/${f.id}/workflow`, {
        followUpStatus: f.followUpStatus === 'completed' ? 'pending' : 'completed',
      });
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update follow-up.');
    } finally {
      setBusyKey(null);
    }
  }

  async function saveProdNote(callId: number) {
    setBusyKey(`prod-${callId}`);
    try {
      await api('PUT', `/runo/calls/${callId}/workflow`, { note: noteDraft });
      setEditingKey(null);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save note.');
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleSnapStatus(f: SnapshotFollowUpItem) {
    setBusyKey(`snap-${f.id}`);
    setError('');
    try {
      await api('PATCH', `/runo/snapshot-follow-ups/${f.id}`, {
        followUpStatus: f.followUpStatus === 'completed' ? 'pending' : 'completed',
      });
      snapFu.reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update snapshot follow-up.');
    } finally {
      setBusyKey(null);
    }
  }

  async function saveSnapNote(id: number) {
    setBusyKey(`snap-${id}`);
    setError('');
    try {
      await api('PATCH', `/runo/snapshot-follow-ups/${id}`, { note: noteDraft });
      setEditingKey(null);
      snapFu.reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save note.');
    } finally {
      setBusyKey(null);
    }
  }

  async function saveSnapReschedule(id: number) {
    const iso = istInputsToIso(reschedDate, reschedTime);
    if (!iso) {
      setError('Please enter a valid follow-up date and time (IST).');
      return;
    }
    setBusyKey(`snap-${id}`);
    setError('');
    try {
      await api('PATCH', `/runo/snapshot-follow-ups/${id}`, {
        followUpAt: iso,
        priority: reschedPriority,
      });
      setReschedId(null);
      snapFu.reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reschedule follow-up.');
    } finally {
      setBusyKey(null);
    }
  }

  const prodItems = data?.items ?? [];
  const snapItems = snapFu.data?.items ?? [];
  const filteredSnap = useMemo(
    () => (statusFilter === 'all' ? snapItems : snapItems.filter((x) => x.displayStatus === statusFilter)),
    [snapItems, statusFilter],
  );
  const filteredProd = useMemo(
    () =>
      statusFilter === 'all'
        ? prodItems
        : statusFilter === 'overdue'
          ? prodItems.filter((x) => x.followUpStatus === 'pending' && x.followUpAt && new Date(x.followUpAt).getTime() < Date.now())
          : prodItems.filter((x) => x.followUpStatus === statusFilter),
    [prodItems, statusFilter],
  );

  const isLoading = loading || snapFu.loading;
  const displayError = error || snapFu.error;
  const totalPending = (snapFu.data?.counts.pending ?? 0) + prodItems.filter((c) => c.followUpStatus === 'pending').length;
  const totalOverdue = snapFu.data?.counts.overdue ?? 0;
  const totalCompleted = (snapFu.data?.counts.completed ?? 0) + prodItems.filter((c) => c.followUpStatus === 'completed').length;

  return (
    <CallFrame title="Follow-ups" subtitle="Employee-scheduled local callbacks, priorities, and notes (no automatic reminder notifications).">
      <section className="card">
        <div className="card-head">
          <h2>Follow-up queue ({totalPending} pending{totalOverdue > 0 ? `, ${totalOverdue} overdue` : ''}, {totalCompleted} completed)</h2>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(['all', 'pending', 'overdue', 'completed'] as const).map((st) => (
              <button
                key={st}
                type="button"
                className={`btn cm-btn-sm ${statusFilter === st ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setStatusFilter(st)}
                style={{ textTransform: 'capitalize' }}
              >
                {st}
              </button>
            ))}
          </div>
        </div>
        {isLoading ? (
          <div className="cm-empty" aria-busy="true"><p className="muted">Loading follow-ups…</p></div>
        ) : displayError ? (
          <div className="alert alert-error" role="alert">{displayError}</div>
        ) : data && !data.mapped && !(snapFu.data?.mapped) ? (
          <UnmappedState />
        ) : filteredSnap.length === 0 && filteredProd.length === 0 ? (
          <div className="cm-empty">
            <p className="muted"><strong>No local HelpDesk Pro follow-ups match the current filter.</strong></p>
            <p className="muted small" style={{ maxWidth: 640, margin: '8px auto 12px' }}>
              Schedule follow-ups manually from authorized missed calls in <strong>Missed Calls</strong>.
              Runo OpenAPI v1.10.0 does not return scheduled callbacks in historical call logs, and HelpDesk Pro never fabricates follow-ups automatically.
            </p>
            <NavLink to="/call-management/missed" className="btn btn-primary cm-btn-sm">Open Missed Calls</NavLink>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Due (IST)</th><th>Source</th><th>Direction</th><th>Customer / Phone</th><th>Priority</th><th>Internal note</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {filteredSnap.map((f) => {
                  const key = `snap-${f.id}`;
                  const isEditing = editingKey === key;
                  const isResched = reschedId === f.id;
                  return (
                    <Fragment key={key}>
                      <tr>
                        <td className="mono">{formatDateTime(f.followUpAt)}</td>
                        <td><span className="cm-badge cm-badge-blue">Snapshot</span></td>
                        <td><DirectionBadge direction={f.direction} /></td>
                        <td>
                          <div>{f.customerId && f.customerName ? <Link to={`/customers/${f.customerId}`}>{f.customerName}</Link> : <span className="muted">Not linked</span>}</div>
                          <div className="mono muted">{f.phoneNumber ?? '—'}</div>
                        </td>
                        <td><PriorityBadge priority={f.priority} /></td>
                        <td>
                          {!canWrite ? (
                            <span>{f.note || <span className="muted">—</span>}</span>
                          ) : isEditing ? (
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <input type="text" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} aria-label="Internal note" style={{ minWidth: 160 }} maxLength={2000} />
                              <button type="button" className="btn btn-primary cm-btn-sm" disabled={busyKey === key} onClick={() => saveSnapNote(f.id)}>Save</button>
                              <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setEditingKey(null)}>Cancel</button>
                            </div>
                          ) : (
                            <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => { setEditingKey(key); setNoteDraft(f.note); }}>
                              {f.note || 'Add note'}
                            </button>
                          )}
                        </td>
                        <td><DisplayFollowUpBadge status={f.displayStatus} /></td>
                        <td>
                          {canWrite ? (
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                type="button"
                                className="btn btn-secondary cm-btn-sm"
                                onClick={() => {
                                  const ist = isoToIstInputs(f.followUpAt);
                                  setReschedId(isResched ? null : f.id);
                                  setReschedDate(ist.date);
                                  setReschedTime(ist.time);
                                  setReschedPriority(f.priority);
                                }}
                              >
                                Reschedule
                              </button>
                              <button type="button" className="btn btn-secondary cm-btn-sm" disabled={busyKey === key} onClick={() => toggleSnapStatus(f)}>
                                {f.followUpStatus === 'completed' ? 'Reopen' : 'Complete'}
                              </button>
                            </div>
                          ) : (
                            <span className="muted">Read-only</span>
                          )}
                        </td>
                      </tr>
                      {isResched && (
                        <tr className="cm-detail-row">
                          <td colSpan={8}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                              <label className="small muted">Date <input type="date" value={reschedDate} onChange={(e) => setReschedDate(e.target.value)} aria-label="Reschedule date" /></label>
                              <label className="small muted">Time (IST) <input type="time" value={reschedTime} onChange={(e) => setReschedTime(e.target.value)} aria-label="Reschedule time (IST)" /></label>
                              <select value={reschedPriority} onChange={(e) => setReschedPriority(e.target.value as SnapshotFollowUpPriority)} aria-label="Priority">
                                <option value="low">Low</option>
                                <option value="medium">Medium</option>
                                <option value="high">High</option>
                                <option value="urgent">Urgent</option>
                              </select>
                              <button type="button" className="btn btn-primary cm-btn-sm" disabled={busyKey === key} onClick={() => saveSnapReschedule(f.id)}>Save</button>
                              <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setReschedId(null)}>Cancel</button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {filteredProd.map((f) => {
                  const key = `prod-${f.id}`;
                  const isEditing = editingKey === key;
                  return (
                    <tr key={key}>
                      <td className="mono">{f.followUpAt ? formatDateTime(f.followUpAt) : '—'}</td>
                      <td><span className="cm-badge cm-badge-muted">Verified DB</span></td>
                      <td><DirectionBadge direction={f.direction} /></td>
                      <td><div>{f.customerId && f.customerName ? <Link to={`/customers/${f.customerId}`}>{f.customerName}</Link> : <span className="muted">Not linked</span>}</div><div className="mono muted">{f.phoneNumber}</div></td>
                      <td><span className="muted">—</span></td>
                      <td>
                        {!canWrite ? (
                          <span>{f.note || <span className="muted">—</span>}</span>
                        ) : isEditing ? (
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <input type="text" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} aria-label="Internal note" style={{ minWidth: 160 }} />
                            <button type="button" className="btn btn-primary cm-btn-sm" disabled={busyKey === key} onClick={() => saveProdNote(f.id)}>Save</button>
                            <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setEditingKey(null)}>Cancel</button>
                          </div>
                        ) : (
                          <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => { setEditingKey(key); setNoteDraft(f.note); }}>
                            {f.note || 'Add note'}
                          </button>
                        )}
                      </td>
                      <td><FollowUpBadge status={f.followUpStatus} /></td>
                      <td>
                        {canWrite ? (
                          <button type="button" className="btn btn-secondary cm-btn-sm" disabled={busyKey === key} onClick={() => toggleProdStatus(f)}>
                            {f.followUpStatus === 'completed' ? 'Reopen' : 'Complete'}
                          </button>
                        ) : (
                          <span className="muted">Read-only</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </CallFrame>
  );
}

// ---- 5. Runo User Mapping (Admin only) ----------------------------------------------------

type CandidateUser = {
  id: number;
  username: string;
  fullName: string;
  email: string | null;
  roles: string[];
  mappedRunoUserId: string | null;
};

type LiveRunoStatus = DemoRunoStatus & {
  directorySyncEnabled?: boolean;
  callLogImportEnabled?: boolean;
  budgetConfigured?: boolean;
  budgetTelemetryAvailable?: boolean;
  dailyBudget?: number;
  quotaHeadroom?: number;
  reservedHeadroom?: number;
  usableDailyQuota?: number;
  consumedLast24h?: number | null;
  remainingUsable?: number | null;
  activeCooldownUntil?: string | null;
  cachedUsersCount?: number;
  mappedUsersCount?: number;
  unmappedUsersCount?: number;
  lastDirectorySyncAt?: string | null;
  cachedCallsCount?: number;
};

export function CallUserMapping() {
  const [directory, setDirectory] = useState<RunoDirectoryRow[]>([]);
  const [candidates, setCandidates] = useState<CandidateUser[]>([]);
  const [empSearch, setEmpSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mappingUserId, setMappingUserId] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  async function syncDirectory() {
    setSyncing(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{ upserted: number }>('POST', '/runo/directory/sync');
      setNotice(`Synchronized ${res.upserted} Runo user(s).`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to synchronize Runo users.');
    } finally {
      setSyncing(false);
    }
  }

  const load = useCallback(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      api<{ items: RunoDirectoryRow[] }>('GET', '/runo/directory'),
      api<{ items: CandidateUser[] }>('GET', '/runo/directory/candidates'),
    ])
      .then(([dirRes, candRes]) => {
        if (!active) return;
        setDirectory(dirRes.items);
        setCandidates(candRes.items);
        setError('');
      })
      .catch((err) => { if (active) setError(err instanceof ApiError ? err.message : 'Unable to load Runo user directory.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => load(), [load]);

  const filteredCandidates = candidates.filter((u) => {
    const q = empSearch.trim().toLowerCase();
    if (!q) return true;
    return `${u.fullName} ${u.username} ${u.email ?? ''} ${u.roles.join(' ')}`.toLowerCase().includes(q);
  });

  async function saveMapping(row: RunoDirectoryRow) {
    const raw = (mappingUserId[row.runoUserId] ?? '').trim();
    const userId = raw ? Number(raw) : null;
    if (!userId || !Number.isInteger(userId) || userId <= 0) {
      setError('Select an existing HelpDesk Pro employee from the dropdown.');
      return;
    }
    const selectedCandidate = candidates.find((u) => u.id === userId);
    const overwrite = row.mappedUserId !== null || row.mappedEngineerId !== null;
    if (selectedCandidate?.roles.includes('Admin') && !window.confirm(`Warning: "${selectedCandidate.fullName || selectedCandidate.username}" has Administrator privileges. Map Runo user "${row.displayName || row.runoUserId}" to this Admin account?`)) {
      return;
    }
    if (overwrite && !window.confirm(`Replace existing mapping for ${row.displayName || row.runoUserId}?`)) {
      return;
    }
    setBusyId(row.runoUserId);
    setError('');
    setNotice('');
    try {
      await api('PUT', `/runo/mappings/${encodeURIComponent(row.runoUserId)}`, { userId, overwrite });
      setNotice(`Saved mapping for ${row.displayName || row.runoUserId}.`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save mapping.');
    } finally {
      setBusyId(null);
    }
  }

  const mappedCount = directory.filter((m) => m.mappedUserId !== null || m.mappedEngineerId !== null).length;
  const unmappedCount = directory.length - mappedCount;

  return (
    <CallFrame adminOnly title="Runo User Mapping" subtitle="Cached local Runo user directory and reviewed employee mappings (zero automatic login creation or permission grants).">
      <div className="cm-kpi-grid cm-kpi-grid-2">
        <div className="card cm-kpi">
          <div className="cm-kpi-label"><Users size={15} aria-hidden="true" /> Reviewed mappings</div>
          <div className="cm-kpi-value cm-val-green">{mappedCount}</div>
          <div className="muted">Of {directory.length} cached Runo user{directory.length === 1 ? '' : 's'}</div>
        </div>
        <div className="card cm-kpi">
          <div className="cm-kpi-label"><UserX size={15} aria-hidden="true" /> Unmapped users</div>
          <div className="cm-kpi-value cm-val-amber">{unmappedCount}</div>
          <div className="muted">Never auto-creates employees or overwrites mappings</div>
        </div>
      </div>

      {notice && <div className="alert alert-success" role="status" style={{ marginBottom: 14 }}>{notice}</div>}

      <section className="card">
        <div className="card-head">
          <h2>Local Runo directory</h2>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="search"
              placeholder="Filter employees…"
              value={empSearch}
              onChange={(e) => setEmpSearch(e.target.value)}
              aria-label="Filter HelpDesk Pro employees"
              style={{ width: 170 }}
            />
            <button type="button" className="btn btn-secondary cm-btn-sm" disabled={syncing} onClick={() => void syncDirectory()}>
              {syncing ? 'Syncing…' : 'Synchronize Runo Users'}
            </button>
          </div>
        </div>
        {loading ? (
          <div className="cm-empty" aria-busy="true"><p className="muted">Loading Runo user directory…</p></div>
        ) : error ? (
          <div className="alert alert-error" role="alert">{error}</div>
        ) : directory.length === 0 ? (
          <div className="cm-empty"><p className="muted">No cached Runo users yet. Run the approved admin directory sync after database backup and migration.</p></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Runo User</th><th>Phone / Email</th><th>Mapped Employee</th><th>Status</th><th>Last Synced</th><th>Map User ID</th></tr>
              </thead>
              <tbody>
                {directory.map((m) => {
                  const isMapped = m.mappedUserId !== null || m.mappedEngineerId !== null;
                  return (
                    <tr key={m.runoUserId}>
                      <td><div><strong>{m.displayName || m.runoUserId}</strong></div><div className="mono muted">{m.runoUserId}</div></td>
                      <td><div className="mono">{m.phoneNumber || '—'}</div><div className="muted">{m.email || ''}</div></td>
                      <td>
                        {m.mappedUserId ? <div>{m.mappedFullName || m.mappedUsername} <span className="mono muted">(#{m.mappedUserId})</span></div> : null}
                        {m.mappedEngineerName ? <div className="muted">{m.mappedEngineerName}</div> : null}
                        {!isMapped && <span className="muted">Not linked</span>}
                      </td>
                      <td>{isMapped ? <span className="cm-badge cm-badge-green"><Link2 size={13} aria-hidden="true" /> Mapped</span> : <span className="cm-badge cm-badge-amber">Unmapped</span>}</td>
                      <td className="muted">{formatDateTime(m.syncedAt)}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <select
                            value={mappingUserId[m.runoUserId] ?? (m.mappedUserId ? String(m.mappedUserId) : '')}
                            onChange={(e) => setMappingUserId((prev) => ({ ...prev, [m.runoUserId]: e.target.value }))}
                            style={{ minWidth: 190, maxWidth: 260 }}
                            aria-label={`Select HelpDesk employee for ${m.displayName || m.runoUserId}`}
                          >
                            <option value="">{filteredCandidates.length ? 'Select employee…' : 'No matching employees'}</option>
                            {filteredCandidates.map((u) => (
                              <option key={u.id} value={u.id}>
                                {(u.fullName || u.username)}{u.roles.length ? ` (${u.roles.join(', ')})` : ''}{u.email ? ` · ${u.email}` : ''}{u.mappedRunoUserId && u.mappedRunoUserId !== m.runoUserId ? ' [Mapped]' : ''}
                              </option>
                            ))}
                          </select>
                          <button type="button" className="btn btn-secondary cm-btn-sm" disabled={busyId === m.runoUserId} onClick={() => saveMapping(m)}>
                            {isMapped ? 'Replace' : 'Map'}
                          </button>
                          {!isMapped && (
                            <Link
                              to={`/users?prefillName=${encodeURIComponent(m.displayName || '')}&prefillEmail=${encodeURIComponent(m.email || '')}`}
                              className="btn btn-secondary cm-btn-sm"
                              title="Create a new HelpDesk Pro user account manually"
                            >
                              Onboard
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </CallFrame>
  );
}

// ---- 6. Customer Matching -----------------------------------------------------------------

export function CallCustomerMatching() {
  const canWrite = useCan('Call Management', 'write');
  const canReadCustomers = useCan('Customer', 'read');
  const [filter, setFilter] = useState<'all' | ExtendedMatchStatus>('all');
  const { isSnapshot, snapshotMeta, summary, items, loading, error, reload } = useRunoCallSource();
  const rows = useMemo(() => filterRunoCalls(items, { matchStatus: filter }), [items, filter]);

  const [activeFp, setActiveFp] = useState<string | null>(null);
  const [custQuery, setCustQuery] = useState('');
  const [custResults, setCustResults] = useState<Array<{ id: number; customerName: string }>>([]);
  const [selectedCustId, setSelectedCustId] = useState<string>('');
  const [contactOptions, setContactOptions] = useState<Array<{ id: number; contactName: string }>>([]);
  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [reason, setReason] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);

  const canManualLink = isSnapshot && canWrite && canReadCustomers;

  async function searchCustomers(q: string) {
    setCustQuery(q);
    if (q.trim().length < 2) {
      setCustResults([]);
      return;
    }
    try {
      const res = await api<{ items?: Array<{ id: number; customerName: string }> }>('GET', `/customers?search=${encodeURIComponent(q.trim())}&page=1&pageSize=10`);
      setCustResults(res.items ?? []);
    } catch {
      setCustResults([]);
    }
  }

  async function pickCustomer(custIdStr: string) {
    setSelectedCustId(custIdStr);
    setSelectedContactId('');
    setContactOptions([]);
    if (!custIdStr) return;
    try {
      const res = await api<{ contacts?: Array<{ id: number; contactName: string }> }>('GET', `/customers/${custIdStr}`);
      setContactOptions(res.contacts ?? []);
    } catch {
      setContactOptions([]);
    }
  }

  function openLinker(c: UnifiedRunoCall) {
    setActiveFp(c.fingerprint ?? null);
    setCustQuery(c.customerName ?? '');
    setCustResults(c.customerId && c.customerName ? [{ id: c.customerId, customerName: c.customerName }] : []);
    setSelectedCustId(c.customerId ? String(c.customerId) : '');
    setSelectedContactId(c.contactId ? String(c.contactId) : '');
    setReason('');
    setActionError('');
  }

  async function saveLink(fp: string) {
    if (!selectedCustId) { setActionError('Please select a customer.'); return; }
    if (!reason.trim()) { setActionError('An explicit association reason is required.'); return; }
    setBusy(true);
    setActionError('');
    try {
      await api('PUT', '/runo/snapshot-customer-links', {
        snapshotFingerprint: fp,
        customerId: Number(selectedCustId),
        contactId: selectedContactId ? Number(selectedContactId) : null,
        reason: reason.trim(),
      });
      setActiveFp(null);
      reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to save customer association.');
    } finally {
      setBusy(false);
    }
  }

  async function unlinkCustomer(fp: string) {
    if (!reason.trim()) { setActionError('Please enter a reason before unlinking.'); return; }
    setBusy(true);
    setActionError('');
    try {
      await api('DELETE', `/runo/snapshot-customer-links/${fp}`, { reason: reason.trim() });
      setActiveFp(null);
      reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to unlink customer.');
    } finally {
      setBusy(false);
    }
  }

  const sourceLabel = (c: UnifiedRunoCall) => {
    if (c.manualLink) return `Manual${c.manualReason ? `: ${c.manualReason}` : ''}`;
    if (c.contactMatchStatus === 'internal') return 'Internal colleague (Runo directory)';
    if (c.contactMatchStatus === 'ambiguous') return 'Multiple customers share this number; never auto-linked.';
    if (c.contactMatchStatus === 'matched') {
      const via = c.matchSource === 'contacts.whatsapp' ? 'contacts.whatsapp' : 'contacts.mobile';
      return c.contactAmbiguous ? `Automatic (${via}) · multiple contacts within same customer` : `Automatic (${via})`;
    }
    return c.normalizedPhone ? 'No active contact match found.' : 'Unsupported phone format.';
  };

  return (
    <CallFrame title="Customer Matching" subtitle="Review matched, ambiguous, internal, and unmatched numbers without auto-creating customer records.">
      {isSnapshot && <SnapshotBanner meta={snapshotMeta} />}
      {loading ? (
        <div className="card" aria-busy="true"><p className="muted">Loading customer matching…</p></div>
      ) : error ? (
        <div className="alert alert-error" role="alert">{error}</div>
      ) : summary && !summary.mapped ? (
        <UnmappedState />
      ) : (
        <>
          <div className="cm-kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
            <button type="button" className={`card cm-kpi cm-kpi-btn${filter === 'matched' ? ' active' : ''}`} onClick={() => setFilter(filter === 'matched' ? 'all' : 'matched')}>
              <div className="cm-kpi-label"><CheckCircle2 size={15} aria-hidden="true" /> Matched</div>
              <div className="cm-kpi-value cm-val-green">{summary?.matched ?? 0}</div>
              <div className="muted">Automatic or manual customer match</div>
            </button>
            <button type="button" className={`card cm-kpi cm-kpi-btn${filter === 'ambiguous' ? ' active' : ''}`} onClick={() => setFilter(filter === 'ambiguous' ? 'all' : 'ambiguous')}>
              <div className="cm-kpi-label"><AlertTriangle size={15} aria-hidden="true" /> Ambiguous</div>
              <div className="cm-kpi-value cm-val-amber">{summary?.ambiguous ?? 0}</div>
              <div className="muted">Multiple distinct customers share number</div>
            </button>
            <button type="button" className={`card cm-kpi cm-kpi-btn${filter === 'internal' ? ' active' : ''}`} onClick={() => setFilter(filter === 'internal' ? 'all' : 'internal')}>
              <div className="cm-kpi-label"><Users size={15} aria-hidden="true" /> Internal</div>
              <div className="cm-kpi-value cm-val-blue">{summary?.internal ?? 0}</div>
              <div className="muted">Colleague in Runo directory</div>
            </button>
            <button type="button" className={`card cm-kpi cm-kpi-btn${filter === 'unmatched' ? ' active' : ''}`} onClick={() => setFilter(filter === 'unmatched' ? 'all' : 'unmatched')}>
              <div className="cm-kpi-label"><Info size={15} aria-hidden="true" /> Unmatched</div>
              <div className="cm-kpi-value">{summary?.unmatched ?? 0}</div>
              <div className="muted">No active Indian mobile match</div>
            </button>
          </div>

          <section className="card">
            <div className="card-head">
              <h2>Match review ({filter === 'all' ? 'All authorized calls' : filter})</h2>
              {filter !== 'all' && <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setFilter('all')}>Show all</button>}
            </div>
            {actionError && <div className="alert alert-error" role="alert" style={{ marginBottom: 10 }}>{actionError}</div>}
            {rows.length === 0 ? (
              <div className="cm-empty"><p className="muted">No authorized calls in this matching state.</p></div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>Call ID</th><th>Phone</th><th>Status</th><th>Matched Customer</th><th>Source / Reason</th><th /></tr>
                  </thead>
                  <tbody>
                    {rows.map((c) => {
                      const isEditing = Boolean(c.fingerprint && activeFp === c.fingerprint);
                      return (
                        <Fragment key={c.id}>
                          <tr>
                            <td className="mono">{c.externalCallId}</td>
                            <td className="mono">{c.phoneNumber}</td>
                            <td><MatchBadge status={c.contactMatchStatus} manualLink={c.manualLink} /></td>
                            <td>{c.customerId && c.customerName ? <><Link to={`/customers/${c.customerId}`}>{c.customerName}</Link>{c.contactName ? ` (${c.contactName})` : ''}</> : <span className="muted">—</span>}</td>
                            <td className="muted">{sourceLabel(c)}</td>
                            <td>
                              {canManualLink && c.fingerprint && !c.identityConflict ? (
                                <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => (isEditing ? setActiveFp(null) : openLinker(c))}>
                                  {c.manualLink ? 'Change Customer' : c.contactMatchStatus === 'matched' ? 'Override' : 'Link Customer'}
                                </button>
                              ) : c.identityConflict ? (
                                <span className="muted">Conflict</span>
                              ) : null}
                            </td>
                          </tr>
                          {isEditing && c.fingerprint && (
                            <tr className="cm-detail-row">
                              <td colSpan={6}>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                                  {c.contactMatchStatus === 'ambiguous' && (
                                    <span className="cm-badge cm-badge-amber">Multiple customers share this phone — verify carefully</span>
                                  )}
                                  <input type="search" value={custQuery} onChange={(e) => searchCustomers(e.target.value)} placeholder="Search customer (min 2 chars)…" aria-label="Search customer" style={{ minWidth: 200 }} />
                                  <select value={selectedCustId} onChange={(e) => pickCustomer(e.target.value)} aria-label="Select customer" style={{ minWidth: 180 }}>
                                    <option value="">Select customer…</option>
                                    {custResults.map((cu) => <option key={cu.id} value={String(cu.id)}>{cu.customerName}</option>)}
                                  </select>
                                  {contactOptions.length > 0 && (
                                    <select value={selectedContactId} onChange={(e) => setSelectedContactId(e.target.value)} aria-label="Select contact">
                                      <option value="">Optional contact…</option>
                                      {contactOptions.map((co) => <option key={co.id} value={String(co.id)}>{co.contactName}</option>)}
                                    </select>
                                  )}
                                  <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Association / unlink reason (required)…" aria-label="Association reason" maxLength={500} style={{ minWidth: 220, flex: 1 }} />
                                  <button type="button" className="btn btn-primary cm-btn-sm" disabled={busy} onClick={() => saveLink(c.fingerprint!)}>Save Link</button>
                                  {c.manualLink && (
                                    <button type="button" className="btn btn-secondary cm-btn-sm" disabled={busy} onClick={() => unlinkCustomer(c.fingerprint!)}>Unlink</button>
                                  )}
                                  <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setActiveFp(null)}>Cancel</button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </CallFrame>
  );
}

// ---- 7. Integration Status (Admin only) ---------------------------------------------------

export function CallIntegrationStatus() {
  const [status, setStatus] = useState<LiveRunoStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api<LiveRunoStatus>('GET', '/runo/status')
      .then((res) => { if (active) { setStatus(res); setError(''); } })
      .catch((err) => { if (active) setError(err instanceof ApiError ? err.message : 'Unable to fetch Runo integration status.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  return (
    <CallFrame adminOnly title="Integration Status" subtitle="Backend-reported Runo directory sync state, local PostgreSQL counts, and API budget safety policy.">
      {loading ? (
        <div className="card" aria-busy="true"><p className="muted">Checking Runo integration status…</p></div>
      ) : error ? (
        <div className="alert alert-error" role="alert">Could not read live integration status: {error}</div>
      ) : (
        <div className="cm-kpi-grid">
          <div className="card cm-kpi">
            <div className="cm-kpi-label"><ShieldCheck size={15} aria-hidden="true" /> Manual directory sync</div>
            <div className="cm-kpi-value">{status?.directorySyncEnabled ? 'Enabled' : 'Disabled'}</div>
            <div className="muted">Admin-triggered GET /v1/user only</div>
          </div>
          <div className="card cm-kpi">
            <div className="cm-kpi-label"><Users size={15} aria-hidden="true" /> Cached Runo users</div>
            <div className="cm-kpi-value cm-val-blue">{status?.cachedUsersCount ?? 0}</div>
            <div className="muted">{status?.mappedUsersCount ?? 0} mapped · {status?.unmappedUsersCount ?? 0} unmapped</div>
          </div>
          <div className="card cm-kpi">
            <div className="cm-kpi-label"><Clock size={15} aria-hidden="true" /> Last directory sync</div>
            <div className="cm-kpi-value" style={{ fontSize: 18 }}>{status?.lastDirectorySyncAt ? 'Synced' : 'Never'}</div>
            <div className="muted">{status?.lastDirectorySyncAt ? formatDateTime(status.lastDirectorySyncAt) : 'No sync recorded'}</div>
          </div>
          <div className="card cm-kpi">
            <div className="cm-kpi-label"><Info size={15} aria-hidden="true" /> Remaining usable budget</div>
            <div className="cm-kpi-value">{status?.budgetTelemetryAvailable ? (status.remainingUsable ?? 0) : (status?.usableDailyQuota ?? 0)}</div>
            <div className="muted">
              {status?.budgetTelemetryAvailable
                ? `${status.consumedLast24h ?? 0} used / ${status.usableDailyQuota ?? 0} usable (${status.dailyBudget ?? 0} cap, ${status.reservedHeadroom ?? 0} headroom)`
                : `Usable / ${status?.dailyBudget ?? 0} daily cap (live DB telemetry unavailable)`}
            </div>
          </div>
        </div>
      )}

      <section className="card">
        <div className="card-head"><h2>Reported status details</h2></div>
        <div className="table-wrap">
          <table className="table">
            <tbody>
              <tr><td><strong>Manual user directory sync</strong></td><td className="mono">{status?.directorySyncEnabled ? 'Enabled' : 'Disabled'}</td><td className="muted">Requires RUNO_ENABLED=true and RUNO_BUDGET_DATABASE_URL.</td></tr>
              <tr><td><strong>Automatic synchronization</strong></td><td className="mono">{status?.automaticSync ? 'Enabled' : 'Disabled'}</td><td className="muted">Zero background Runo polling active.</td></tr>
              <tr><td><strong>Historical call-log import</strong></td><td className="mono">{status?.callLogImportEnabled ? 'Enabled' : 'Disabled'}</td><td className="muted">Disabled pending provider global callId uniqueness confirmation.</td></tr>
              <tr><td><strong>Cached call logs (local DB)</strong></td><td className="mono">{status?.cachedCallsCount ?? 0}</td><td className="muted">Reads from PostgreSQL with zero Runo API requests.</td></tr>
              <tr><td><strong>Persistent budget cooldown</strong></td><td className="mono">{status?.activeCooldownUntil ? `Active until ${formatDateTime(status.activeCooldownUntil)}` : status?.budgetTelemetryAvailable ? 'None' : 'Unavailable'}</td><td className="muted">Read-only check against helpdesk_runo_live_budget.</td></tr>
              <tr><td><strong>Credentials configured</strong></td><td className="mono">{status ? (status.configured ? 'Yes' : 'No') : '—'}</td><td className="muted">Credentials are never exposed to the browser.</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </CallFrame>
  );
}
