/**
 * Phase 5B — Service Employee Call Workspace.
 * Connects directly to RBAC-scoped backend APIs (/api/runo/calls, /api/runo/summary)
 * with explicit loading, empty, error, and unmapped-employee states.
 * Includes an opt-in synthetic demo preview mode (never mixed with real API data).
 * Zero live Runo API requests, zero polling, zero automatic Work Order creation.
 */
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPlus,
  Clock,
  Info,
  Link2,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  ShieldAlert,
  UserX,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../../api';
import { useCan } from '../../App';
import {
  DEMO_CUSTOMER_CONTEXTS,
  DEMO_EMPLOYEE_CALLS,
  type DemoCallDirection,
  type DemoEmployeeCall,
  type DemoFollowUpStatus,
} from './fixtures';
import { filterRunoCalls, formatSnapshotRange, useRunoCallSource, type UnifiedRunoCall } from './useRunoCallData';

type ApiCallRow = {
  id: number;
  externalCallId: string;
  sourceDate: string;
  processName: string;
  runoUserId: string | null;
  phoneNumber: string;
  normalizedPhone: string | null;
  contactMatchStatus: 'matched' | 'unmatched' | 'ambiguous';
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
  followUpStatus: DemoFollowUpStatus;
  followUpAt: string | null;
  note: string;
  linkedTicketId: number | null;
  linkedTicketNo: string | null;
  linkedTicketStatus: string | null;
};

type ApiCallsResponse = {
  items: ApiCallRow[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  mapped: boolean;
};

type ApiSummary = {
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
};

const formatDuration = (seconds: number): string => {
  if (seconds <= 0) return '0s';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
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

function MatchBadge({ status }: { status: 'matched' | 'unmatched' | 'ambiguous' | 'internal' }) {
  if (status === 'matched') return <span className="cm-badge cm-badge-green">Matched</span>;
  if (status === 'ambiguous') return <span className="cm-badge cm-badge-amber">Ambiguous</span>;
  if (status === 'internal') return <span className="cm-badge cm-badge-blue">Internal</span>;
  return <span className="cm-badge cm-badge-muted">Unmatched</span>;
}

function FollowUpBadge({ status }: { status: DemoFollowUpStatus }) {
  if (status === 'pending') return <span className="cm-badge cm-badge-amber">Pending</span>;
  if (status === 'completed') return <span className="cm-badge cm-badge-green">Completed</span>;
  return <span className="cm-badge cm-badge-muted">None</span>;
}

export function EmployeeCallWorkspace() {
  const canRead = useCan('Call Management', 'read');
  const canWrite = useCan('Call Management', 'write');
  const canCreateTicket = useCan('Ticket', 'create');

  const [mode, setMode] = useState<'api' | 'demo'>('api');
  const source = useRunoCallSource();
  const loading = source.loading;
  const apiError = source.error;
  const apiMapped = source.summary?.mapped ?? true;
  const apiSummary = source.summary;
  const isSnapshot = source.isSnapshot;
  const loadApi = source.reload;

  const [demoCalls, setDemoCalls] = useState<DemoEmployeeCall[]>(DEMO_EMPLOYEE_CALLS);
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [direction, setDirection] = useState<'all' | DemoCallDirection>('all');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [woDraft, setWoDraft] = useState<{ callId: number; description: string; category: string; subcategory: string; priority: 'P1' | 'P2' | 'P3' | 'P4' } | null>(null);
  const [woNotice, setWoNotice] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [noteText, setNoteText] = useState('');
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [apiNoteDraft, setApiNoteDraft] = useState('');
  const [apiFollowUpDate, setApiFollowUpDate] = useState('');
  const [apiTicketIdInput, setApiTicketIdInput] = useState('');
  const [workflowMsg, setWorkflowMsg] = useState('');

  const apiCalls: UnifiedRunoCall[] = useMemo(
    () => filterRunoCalls(source.items, { search, direction, fromDate: dateFilter, toDate: dateFilter }),
    [source.items, search, direction, dateFilter],
  );

  useEffect(() => {
    if (mode === 'api' && apiCalls.length > 0) {
      setSelectedId((prev) => (prev && apiCalls.some((c) => c.id === prev) ? prev : apiCalls[0]!.id));
    }
  }, [mode, apiCalls]);

  const demoFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return demoCalls.filter((c) => {
      if (dateFilter && c.sourceDate !== dateFilter) return false;
      if (direction !== 'all' && c.direction !== direction) return false;
      if (q && !`${c.customerName ?? ''} ${c.phoneNumber} ${c.externalCallId}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [demoCalls, search, dateFilter, direction]);

  if (!canRead) {
    return (
      <div className="card">
        <h1>Access denied</h1>
        <p className="muted">
          Your role does not have permission to view <strong>Call Management</strong>. Ask an administrator to grant access in Role Permissions.
        </p>
      </div>
    );
  }

  const isDemo = mode === 'demo';
  const rows = isDemo ? demoFiltered : apiCalls;
  const selectedDemo = isDemo ? demoCalls.find((c) => c.id === selectedId) ?? null : null;
  const selectedApi = !isDemo ? apiCalls.find((c) => c.id === selectedId) ?? null : null;
  const demoCtx = selectedDemo?.demoCustomerId ? DEMO_CUSTOMER_CONTEXTS[selectedDemo.demoCustomerId] ?? null : null;

  useEffect(() => {
    if (!selectedApi) return;
    setApiNoteDraft(selectedApi.note ?? '');
    setApiFollowUpDate(selectedApi.followUpAt ? selectedApi.followUpAt.slice(0, 16) : '');
    setApiTicketIdInput(selectedApi.linkedTicketId ? String(selectedApi.linkedTicketId) : '');
    setWorkflowMsg('');
  }, [selectedApi?.id]);

  async function saveApiWorkflow(patch: { followUpStatus?: DemoFollowUpStatus; followUpAt?: string | null; note?: string; linkedTicketId?: number | null }) {
    if (!selectedApi) return;
    setWorkflowBusy(true);
    setWorkflowMsg('');
    try {
      await api('PUT', `/runo/calls/${selectedApi.id}/workflow`, patch);
      setWorkflowMsg('Saved to local database.');
      loadApi();
    } catch (err) {
      setWorkflowMsg(err instanceof ApiError ? err.message : 'Unable to save call workflow.');
    } finally {
      setWorkflowBusy(false);
    }
  }

  const confirmDemoWo = () => {
    if (!woDraft) return;
    const target = demoCalls.find((c) => c.id === woDraft.callId);
    if (!target || target.linkedWorkOrder) {
      setWoDraft(null);
      setWoNotice('Duplicate Work Order prevented: this call is already linked.');
      return;
    }
    const demoNo = `DEMO-WO-PREVIEW-${woDraft.callId}`;
    setDemoCalls((prev) => prev.map((c) => (c.id === woDraft.callId ? { ...c, linkedWorkOrder: demoNo } : c)));
    setWoNotice(`Demo preview only: linked ${target.externalCallId} to ${demoNo}. No database record was created.`);
    setWoDraft(null);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>My Call Workspace</h1>
          <p className="muted">RBAC-scoped operational workspace for Runo calls, customer context, follow-ups, and Work Orders.</p>
        </div>
        {!isSnapshot && (
          <div className="ew-scope-switch">
            <button
              type="button"
              className={`btn ${mode === 'api' ? '' : 'btn-secondary'} cm-btn-sm`}
              onClick={() => { setMode('api'); setSelectedId(null); }}
            >
              Backend API (RBAC)
            </button>
            <button
              type="button"
              className={`btn ${mode === 'demo' ? '' : 'btn-secondary'} cm-btn-sm`}
              onClick={() => { setMode('demo'); setSelectedId(1); }}
            >
              Synthetic demo preview
            </button>
          </div>
        )}
      </div>

      <div className="alert cm-demo-banner" role="note">
        <Info size={16} aria-hidden="true" />
        <span>
          {isDemo ? (
            <><strong>Synthetic demo preview:</strong> Non-persistent fictional data only. Live calling, recording playback, and real-time events are not supported by Runo OpenAPI v1.10.0.</>
          ) : isSnapshot ? (
            <><strong>Historical Snapshot (Read-Only):</strong> Actual Runo historical data for <strong>{formatSnapshotRange(source.snapshotMeta)}</strong>. Work Order creation and follow-up mutations are <strong>disabled</strong> for unverified snapshot records.</>
          ) : (
            <><strong>Connected to local RBAC-scoped APIs:</strong> Showing authorized rows from the local database only. Live Runo sync remains <strong>disabled</strong>; unsupported calling/recording/webhook features are not simulated.</>
          )}
        </span>
      </div>

      {woNotice && <div className="alert alert-success" role="status" style={{ marginBottom: 14 }}>{woNotice}</div>}

      {!isDemo && loading ? (
        <div className="card" aria-busy="true"><p className="muted">Loading authorized calls…</p></div>
      ) : !isDemo && apiError ? (
        <div className="alert alert-error" role="alert">Could not load Call Workspace: {apiError}</div>
      ) : !isDemo && !apiMapped ? (
        <section className="card ew-unmapped">
          <div className="ew-unmapped-title">
            <UserX size={20} aria-hidden="true" />
            <h2>Runo user mapping required</h2>
          </div>
          <p className="muted">
            Your HelpDesk Pro account is not linked to a reviewed Runo user ID yet. Ask an administrator to review and link your account under <strong>Call Management → User Mapping</strong>.
          </p>
          <button type="button" className="btn btn-secondary" style={{ marginTop: 12 }} onClick={() => { setMode('demo'); setSelectedId(1); }}>
            Preview workflow with synthetic demo data
          </button>
        </section>
      ) : (
        <>
          <div className="cm-kpi-grid">
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><Phone size={15} aria-hidden="true" /> Total calls</div>
              <div className="cm-kpi-value">{isDemo ? demoCalls.length : (apiSummary?.total ?? 0)}</div>
              <div className="muted">{isDemo ? 'Synthetic demo records' : 'Authorized DB records'}</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><PhoneIncoming size={15} aria-hidden="true" /> Incoming</div>
              <div className="cm-kpi-value cm-val-blue">{isDemo ? demoCalls.filter((c) => c.direction === 'incoming').length : (apiSummary?.incoming ?? 0)}</div>
              <div className="muted">In current RBAC scope</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><PhoneOutgoing size={15} aria-hidden="true" /> Outgoing</div>
              <div className="cm-kpi-value cm-val-green">{isDemo ? demoCalls.filter((c) => c.direction === 'outgoing').length : (apiSummary?.outgoing ?? 0)}</div>
              <div className="muted">In current RBAC scope</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><PhoneMissed size={15} aria-hidden="true" /> Missed</div>
              <div className="cm-kpi-value cm-val-red">{isDemo ? demoCalls.filter((c) => c.direction === 'missed').length : (apiSummary?.missed ?? 0)}</div>
              <div className="muted">Manual follow-up only</div>
            </div>
            <div className="card cm-kpi">
              <div className="cm-kpi-label"><Clock size={15} aria-hidden="true" /> Avg duration</div>
              <div className="cm-kpi-value">
                {isDemo
                  ? formatDuration(Math.round(demoCalls.reduce((s, c) => s + c.durationSeconds, 0) / Math.max(1, demoCalls.filter((c) => c.direction !== 'missed').length)))
                  : formatDuration(apiSummary?.avgDurationSeconds ?? 0)}
              </div>
              <div className="muted">Connected calls</div>
            </div>
          </div>

          <div className="ew-layout">
            <section className="card" style={{ marginBottom: 0 }}>
              <div className="card-head">
                <h2>My calls ({rows.length})</h2>
              </div>
              <div className="cm-filters">
                <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer or phone…" aria-label="Search my calls" />
                <input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} aria-label="Filter by date" />
                <select value={direction} onChange={(e) => setDirection(e.target.value as 'all' | DemoCallDirection)} aria-label="Filter by direction">
                  <option value="all">All directions</option>
                  <option value="incoming">Incoming</option>
                  <option value="outgoing">Outgoing</option>
                  <option value="missed">Missed</option>
                </select>
              </div>

              {rows.length === 0 ? (
                <div className="cm-empty">
                  <p className="muted">No call logs found in this scope yet.</p>
                  {!isDemo && (
                    <button type="button" className="btn btn-secondary cm-btn-sm" style={{ marginTop: 8 }} onClick={() => { setMode('demo'); setSelectedId(1); }}>
                      Open synthetic demo preview
                    </button>
                  )}
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Time (IST)</th>
                        <th>Direction</th>
                        <th>Customer / Phone</th>
                        <th>Match</th>
                        <th>Duration</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((c) => {
                        const isSel = selectedId === c.id;
                        const isExp = expandedId === c.id;
                        return (
                          <Fragment key={c.id}>
                            <tr className={isSel ? 'ew-row-selected' : undefined} onClick={() => setSelectedId(c.id)} style={{ cursor: 'pointer' }}>
                              <td className="mono">{formatDateTime(c.startedAt)}</td>
                              <td><DirectionBadge direction={c.direction} /></td>
                              <td>
                                <div>{c.customerName ?? <span className="muted">Not linked</span>}</div>
                                <div className="mono muted">{c.phoneNumber}</div>
                              </td>
                              <td><MatchBadge status={c.contactMatchStatus} /></td>
                              <td className="mono">{formatDuration(c.durationSeconds)}</td>
                              <td onClick={(e) => e.stopPropagation()}>
                                <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setExpandedId(isExp ? null : c.id)}>
                                  {isExp ? 'Hide' : 'Details'}
                                </button>
                              </td>
                            </tr>
                            {isExp && (
                              <tr className="cm-detail-row">
                                <td colSpan={6}>
                                  <div className="cm-detail-grid">
                                    <div><span className="muted">Call ID:</span> <span className="mono">{c.externalCallId}</span></div>
                                    <div><span className="muted">Date:</span> <span className="mono">{c.sourceDate}</span></div>
                                    <div><span className="muted">Process:</span> {c.processName}</div>
                                    <div><span className="muted">Runo user:</span> <span className="mono">{c.runoUserId ?? '—'}</span></div>
                                    <div><span className="muted">Status:</span> {c.sourceStatus ?? '—'}</div>
                                    <div><span className="muted">Normalized:</span> <span className="mono">{c.normalizedPhone ?? '—'}</span></div>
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

            <aside className="card" style={{ marginBottom: 0 }}>
              <div className="card-head">
                <h2>Customer context</h2>
              </div>
              {isDemo && selectedDemo ? (
                selectedDemo.contactMatchStatus === 'ambiguous' ? (
                  <div className="alert cm-demo-banner" role="alert">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span><strong>Ambiguous match ({selectedDemo.matchedCandidates} contacts):</strong> Never auto-selected.</span>
                  </div>
                ) : selectedDemo.contactMatchStatus === 'unmatched' || !demoCtx ? (
                  <div className="alert" role="note" style={{ background: 'var(--bg)', border: '1px solid var(--line)' }}>
                    <ShieldAlert size={16} aria-hidden="true" />
                    <span><strong>Unmatched contact:</strong> Verify manually before creating a Work Order.</span>
                  </div>
                ) : (
                  <div className="ew-ctx">
                    <div>
                      <div className="ew-ctx-title">{demoCtx.customerName}</div>
                      <div className="muted">{demoCtx.contactName} · <span className="mono">{demoCtx.contactPhone}</span></div>
                    </div>
                    <div><strong>AMC &amp; warranty</strong><div className="muted">{demoCtx.amcCoverage}</div><div className="muted">{demoCtx.warrantyStatus}</div></div>
                    <div><strong>Sites</strong><ul className="ew-list">{demoCtx.sites.map((s) => <li key={s}>{s}</li>)}</ul></div>
                    <div><strong>Equipment</strong><ul className="ew-list">{demoCtx.equipment.map((e) => <li key={e}>{e}</li>)}</ul></div>
                  </div>
                )
              ) : selectedApi ? (
                selectedApi.contactMatchStatus === 'matched' && selectedApi.customerId ? (
                  <div className="ew-ctx">
                    <div>
                      <div className="ew-ctx-title">{selectedApi.customerName}</div>
                      <div className="muted">{selectedApi.contactName ?? 'Contact linked'} · <span className="mono">{selectedApi.phoneNumber}</span></div>
                    </div>
                    <Link to={`/customers/${selectedApi.customerId}`} className="btn btn-secondary cm-btn-sm">
                      Open Customer 360° (AMC, sites &amp; history)
                    </Link>
                  </div>
                ) : (
                  <div className="alert" role="note" style={{ background: 'var(--bg)', border: '1px solid var(--line)' }}>
                    <ShieldAlert size={16} aria-hidden="true" />
                    <span><strong>{selectedApi.contactMatchStatus === 'ambiguous' ? 'Ambiguous match' : 'Unmatched contact'}:</strong> No customer auto-selected.</span>
                  </div>
                )
              ) : (
                <p className="muted">Select a call to view customer context.</p>
              )}

              {!isDemo && selectedApi && !selectedApi.isSnapshot && (
                <div className="ew-ctx" style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>Follow-up &amp; note</strong>
                    <FollowUpBadge status={selectedApi.followUpStatus} />
                  </div>
                  {canWrite ? (
                    <>
                      <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
                        <span className="muted">Follow-up due (optional)</span>
                        <input type="datetime-local" value={apiFollowUpDate} onChange={(e) => setApiFollowUpDate(e.target.value)} />
                      </label>
                      <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
                        <span className="muted">Internal call note</span>
                        <textarea rows={2} value={apiNoteDraft} onChange={(e) => setApiNoteDraft(e.target.value)} placeholder="Add call summary or next step…" />
                      </label>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary cm-btn-sm"
                          disabled={workflowBusy}
                          onClick={() => saveApiWorkflow({
                            note: apiNoteDraft,
                            followUpAt: apiFollowUpDate ? new Date(apiFollowUpDate).toISOString() : null,
                          })}
                        >
                          Save note
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary cm-btn-sm"
                          disabled={workflowBusy}
                          onClick={() => saveApiWorkflow({
                            followUpStatus: selectedApi.followUpStatus === 'pending' ? 'completed' : 'pending',
                            followUpAt: apiFollowUpDate ? new Date(apiFollowUpDate).toISOString() : null,
                            note: apiNoteDraft,
                          })}
                        >
                          {selectedApi.followUpStatus === 'pending' ? 'Complete follow-up' : 'Schedule follow-up'}
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="muted" style={{ fontSize: 13 }}>
                      <div>{selectedApi.note || 'No internal note recorded.'}</div>
                      {selectedApi.followUpAt && <div className="mono" style={{ marginTop: 4 }}>Due: {formatDateTime(selectedApi.followUpAt)}</div>}
                      <div style={{ marginTop: 4 }}><em>Read-only access — ask an administrator for Call Management write permission to update.</em></div>
                    </div>
                  )}
                  <div style={{ display: 'grid', gap: 6, fontSize: 13 }}>
                    <span className="muted">Linked Work Order</span>
                    {selectedApi.linkedTicketId ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Link to={`/tickets/${selectedApi.linkedTicketId}`} className="cm-badge cm-badge-blue">
                          <Link2 size={12} aria-hidden="true" /> {selectedApi.linkedTicketNo ?? `#${selectedApi.linkedTicketId}`}
                        </Link>
                        {canWrite && (
                          <button
                            type="button"
                            className="btn btn-secondary cm-btn-sm"
                            disabled={workflowBusy}
                            onClick={() => saveApiWorkflow({ linkedTicketId: null })}
                          >
                            Unlink
                          </button>
                        )}
                      </div>
                    ) : canWrite && canCreateTicket ? (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          type="number"
                          min={1}
                          value={apiTicketIdInput}
                          onChange={(e) => setApiTicketIdInput(e.target.value)}
                          placeholder="Work Order ID"
                          style={{ width: 120 }}
                          aria-label="Work Order ID to link"
                        />
                        <button
                          type="button"
                          className="btn btn-secondary cm-btn-sm"
                          disabled={workflowBusy || !apiTicketIdInput}
                          onClick={() => saveApiWorkflow({ linkedTicketId: Number(apiTicketIdInput) })}
                        >
                          Link WO
                        </button>
                      </div>
                    ) : (
                      <span className="muted">None linked</span>
                    )}
                  </div>
                  {workflowMsg && <div className="muted" role="status" style={{ fontSize: 12 }}>{workflowMsg}</div>}
                </div>
              )}

              {canCreateTicket && (isDemo ? selectedDemo : selectedApi && !selectedApi.isSnapshot) && (
                <div className="ew-ctx-actions">
                  {isDemo && selectedDemo ? (
                    <button
                      type="button"
                      className="btn"
                      disabled={!!selectedDemo.linkedWorkOrder}
                      onClick={() => setWoDraft({
                        callId: selectedDemo.id,
                        description: `Follow-up from ${selectedDemo.direction} call ${selectedDemo.externalCallId} (${selectedDemo.phoneNumber}).`,
                        category: selectedDemo.serviceCategory,
                        subcategory: 'General',
                        priority: selectedDemo.direction === 'missed' ? 'P2' : 'P3',
                      })}
                    >
                      <ClipboardPlus size={15} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />
                      {selectedDemo.linkedWorkOrder ? `Linked: ${selectedDemo.linkedWorkOrder}` : 'Create Work Order (demo)'}
                    </button>
                  ) : selectedApi ? (
                    selectedApi.linkedTicketId ? (
                      <Link to={`/tickets/${selectedApi.linkedTicketId}`} className="btn btn-secondary">
                        <Link2 size={15} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />
                        Linked: {selectedApi.linkedTicketNo ?? `#${selectedApi.linkedTicketId}`}
                      </Link>
                    ) : (
                      <Link
                        to={`/tickets/new?runoCallId=${selectedApi.id}${selectedApi.customerId ? `&customerId=${selectedApi.customerId}` : ''}`}
                        className="btn"
                      >
                        <ClipboardPlus size={15} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />
                        Create Work Order
                      </Link>
                    )
                  ) : null}
                </div>
              )}
            </aside>
          </div>

          {isDemo && (
            <section className="card" style={{ marginTop: 16 }}>
              <div className="card-head">
                <h2>Follow-up workspace (demo)</h2>
              </div>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Due (IST)</th>
                      <th>Type</th>
                      <th>Customer / Phone</th>
                      <th>Internal note</th>
                      <th>Linked WO</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {demoCalls.filter((f) => f.followUpStatus === 'pending').map((f) => (
                      <tr key={f.id}>
                        <td className="mono">{f.followUpAt ? formatDateTime(f.followUpAt) : '—'}</td>
                        <td><DirectionBadge direction={f.direction} /></td>
                        <td><div>{f.customerName ?? <span className="muted">Not linked</span>}</div><div className="mono muted">{f.phoneNumber}</div></td>
                        <td>
                          {editingNoteId === f.id ? (
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input value={noteText} onChange={(e) => setNoteText(e.target.value)} aria-label="Edit internal note" />
                              <button type="button" className="btn cm-btn-sm" onClick={() => { setDemoCalls((p) => p.map((x) => (x.id === f.id ? { ...x, followUpNote: noteText } : x))); setEditingNoteId(null); }}>Save</button>
                            </div>
                          ) : (f.followUpNote || <span className="muted">—</span>)}
                        </td>
                        <td>{f.linkedWorkOrder ? <span className="cm-badge cm-badge-blue"><Link2 size={12} aria-hidden="true" /> {f.linkedWorkOrder}</span> : <span className="muted">—</span>}</td>
                        <td><FollowUpBadge status={f.followUpStatus} /></td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => { setEditingNoteId(f.id); setNoteText(f.followUpNote); }}>Note</button>{' '}
                          <button type="button" className="btn btn-secondary cm-btn-sm" onClick={() => setDemoCalls((p) => p.map((x) => (x.id === f.id ? { ...x, followUpStatus: 'completed' } : x)))}>
                            <CheckCircle2 size={13} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 4 }} />
                            Complete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {woDraft && (
            <div className="ew-modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm Work Order creation">
              <div className="card ew-modal">
                <div className="card-head"><h2>Confirm Work Order (demo preview)</h2></div>
                <div className="ew-form">
                  <label>Issue description<textarea rows={3} value={woDraft.description} onChange={(e) => setWoDraft({ ...woDraft, description: e.target.value })} /></label>
                  <div className="ew-form-row">
                    <label>Category<input value={woDraft.category} onChange={(e) => setWoDraft({ ...woDraft, category: e.target.value })} /></label>
                    <label>Subcategory<input value={woDraft.subcategory} onChange={(e) => setWoDraft({ ...woDraft, subcategory: e.target.value })} /></label>
                    <label>Priority<select value={woDraft.priority} onChange={(e) => setWoDraft({ ...woDraft, priority: e.target.value as 'P1' | 'P2' | 'P3' | 'P4' })}><option>P1</option><option>P2</option><option>P3</option><option>P4</option></select></label>
                  </div>
                </div>
                <div className="ew-modal-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setWoDraft(null)}>Cancel</button>
                  <button type="button" className="btn" onClick={confirmDemoWo}>Confirm demo Work Order</button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
