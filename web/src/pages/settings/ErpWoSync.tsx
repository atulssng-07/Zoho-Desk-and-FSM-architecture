/**
 * Settings → ERPNext Work Order Sync (Phase 1: HelpDesk Pro → ERPNext Maintenance Visit).
 * Setup (prepare ERPNext, company, Sales Person, switch on), health, initial sync with preview,
 * field mapping, and the sync log with retry and conflict review.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { RefreshCw } from 'lucide-react';
import { api, ApiError, formatDateTime } from '../../api';
import { useAuth, useCan } from '../../App';
import { PageActions } from '../../components/PageNav';

type Settings = { enabled: boolean; syncFrom: string | null; company: string; salesPerson: string; maintenanceType: 'Breakdown' | 'Unscheduled'; fieldsReadyAt: string | null };
type Health = {
  settings: Settings;
  state: { lastRunAt: string | null; lastSuccessAt: string | null; connectionOk: boolean | null; connectionMessage: string };
  counts: Record<string, number>;
  fieldMap: { info: string; erp: string; owner: string; note: string }[];
  configured: boolean;
  erpUrl: string;
};
type Prep = { connection?: { url: string; apiUser: string; checkedAt: string }; checks?: { doctype: string; need: string; ok: boolean; message: string }[]; fields: { fieldname: string; label: string; fieldtype: string; exists: boolean }[]; missing: number; canReadVisits: boolean; visitMessage: string; companies: string[]; salesPersons: { name: string; employee: string }[]; created?: string[] };
type PlanRow = { ticketId: number; workOrder: string; created: string; status: string; customer: string; customerErpId: string; action: string; group: string; visit: string; note: string };
type Preview = {
  settings: { company: string; salesPerson: string; syncFrom: string | null; fieldsReady: boolean };
  scope: { from: string | null; oldest: string | null; newest: string | null; byStatus: Record<string, number> };
  metrics: {
    totalWorkOrders: number; alreadyLinked: number; inScope: number; existingErpRecords: number | null; matching: number; toCreate: number; toUpdate: number;
    unmatchedErp: number; duplicateCandidates: number; missingCustomers: number; invalidMappings: number; validationErrors: number; withWarnings: number;
  };
  samples: Record<'create' | 'link' | 'duplicate' | 'missingCustomer' | 'invalidMapping' | 'validationError', PlanRow[]>;
  erpnext: { visitsWithoutWorkOrder: number; orphans: { workOrder: string; visits: string[] }[]; duplicates: { workOrder: string; visits: string[] }[]; fieldsMissing: boolean; errors: string[] };
};
type LogRow = {
  id: number; ticketId: number | null; customerId: number | null; customerName: string | null; direction: string; operation: string; status: string;
  sourceDoc: string; destDoc: string; message: string; attempt: number; nextRetryAt: string | null; sent: Record<string, unknown> | null; previous: Record<string, unknown> | null;
  reviewedAt: string | null; createdAt: string; woSync: string | null;
};
type Msg = { ok: boolean; text: string } | null;

const TONE: Record<string, string> = { success: 'green', failed: 'red', skipped: 'grey', conflict: 'amber' };
const err = (e: unknown, d: string) => (e instanceof ApiError ? e.message : d);

export function ErpWoSync() {
  const { user } = useAuth();
  const isAdmin = !!user?.isAdmin;
  const canSync = useCan('Sync Log', 'sync');
  const [h, setH] = useState<Health | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState('');
  const [logKey, setLogKey] = useState(0);
  const load = useCallback(() => api<Health>('GET', '/erp-wo-sync').then(setH).catch((e) => setMsg({ ok: false, text: err(e, 'Could not load the sync status.') })), []);
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
      await load();
      setLogKey((k) => k + 1);
    } catch (e) {
      setMsg({ ok: false, text: err(e, 'Something went wrong.') });
    } finally {
      setBusy('');
    }
  };
  type RunResult = { processed: number; created: number; linked: number; updated: number; failed: number; skipped: number; conflicts: number; stoppedBy?: string };
  const runText = (r: RunResult) =>
    r.processed ? `${r.processed} sent: ${r.created} created, ${r.linked} linked, ${r.updated} updated, ${r.failed} failed, ${r.skipped} skipped${r.stoppedBy ? ` — stopped: ${r.stoppedBy}` : ''}.` : 'Nothing to send: ERPNext is up to date.';

  if (!h) return msg ? <div className="alert alert-error">{msg.text}</div> : <p className="loading">Loading…</p>;
  const s = h.settings;
  const c = h.counts;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>ERPNext Work Order Sync</h1>
          <p className="muted">Every work order becomes one ERPNext Maintenance Visit, linked for good.</p>
        </div>
        <PageActions>
          {canSync && s.enabled && (
            <>
              {Number(c.failed) > 0 && (
                <button type="button" className="btn btn-secondary btn-small" disabled={!!busy} onClick={() => void act('retry', async () => runText(await api<RunResult>('POST', '/erp-wo-sync/retry-failed')))}>
                  Retry failed ({c.failed})
                </button>
              )}
              <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void act('run', async () => runText(await api<RunResult>('POST', '/erp-wo-sync/run')))}>
                <RefreshCw size={14} className={busy === 'run' ? 'spin' : undefined} /> {busy === 'run' ? 'Syncing…' : 'Sync now'}
              </button>
            </>
          )}
        </PageActions>
      </div>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {!h.configured && <div className="alert alert-warn">ERPNext is not configured on the server. Add ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET to .env and restart.</div>}

      <section className="card erpwo-status">
        <div className="erpwo-status-head">
          <div>
            <span className={`badge badge-${s.enabled ? 'green' : 'grey'}`}>{s.enabled ? 'On' : 'Off'}</span>{' '}
            <b>HelpDesk Pro → ERPNext</b>
            <span className="muted small">
              {' '}· ERPNext {h.state.connectionOk === false ? <span className="text-error">not reachable: {h.state.connectionMessage}</span> : h.state.connectionOk ? 'connected' : 'not contacted yet'}
              {h.state.lastSuccessAt && ` · last success ${formatDateTime(h.state.lastSuccessAt)}`}
              {s.syncFrom && ` · sending work orders created from ${formatDateTime(s.syncFrom)}`}
            </span>
          </div>
          <span className="small muted">Runs every 2 minutes and right after a change. ERPNext → HelpDesk Pro comes in Phase 2.</span>
        </div>
        <div className="erpwo-kpis">
          {[
            ['Synced', c.synced, ''],
            ['Waiting', c.pending, ''],
            ['Failed', c.failed, Number(c.failed) ? 'red' : ''],
            ['Skipped', c.skipped, ''],
            ['Blocked', c.blocked, Number(c.blocked) ? 'amber' : ''],
            ['Created in ERPNext', c.created, ''],
            ['Updates sent', c.updated, ''],
            ['Duplicates prevented', c.duplicates_prevented, ''],
            ['Conflicts to review', c.conflicts_open, Number(c.conflicts_open) ? 'amber' : ''],
          ].map(([label, n, tone]) => (
            <div key={String(label)} className={`erpwo-kpi ${tone ? `tone-${String(tone)}` : ''}`}>
              <b>{Number(n ?? 0)}</b>
              <span>{label}</span>
            </div>
          ))}
        </div>
      </section>

      {isAdmin && <Setup h={h} onDone={() => void load()} setMsg={setMsg} />}
      {isAdmin && s.enabled && <Initial onDone={() => void load()} />}

      <details className="card erpwo-map">
        <summary>
          <b>Field mapping and ownership</b> <span className="muted small">— what goes where, which system is the master</span>
        </summary>
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>Information</th>
                <th>ERPNext Maintenance Visit field</th>
                <th>Master</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {h.fieldMap.map((f) => (
                <tr key={f.info}>
                  <td>{f.info}</td>
                  <td className="mono small">{f.erp}</td>
                  <td>{f.owner}</td>
                  <td className="small muted">{f.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">
          A field changed in ERPNext and in HelpDesk Pro at the same time: the master's value is applied, the other value is kept in the log below and flagged as a conflict to review. Fields not listed are never changed.
        </p>
      </details>

      <SyncLog key={logKey} erpUrl={h.erpUrl} canSync={canSync && s.enabled} onChanged={() => void load()} />
    </>
  );
}

function Setup({ h, onDone, setMsg }: { h: Health; onDone: () => void; setMsg: (m: Msg) => void }) {
  const s = h.settings;
  const [prep, setPrep] = useState<Prep | null>(null);
  const [form, setForm] = useState({ company: s.company, salesPerson: s.salesPerson, maintenanceType: s.maintenanceType });
  const [busy, setBusy] = useState('');
  const check = async () => {
    setBusy('check');
    try {
      setPrep(await api<Prep>('GET', '/erp-wo-sync/prepare'));
    } catch (e) {
      setMsg({ ok: false, text: err(e, 'Could not read ERPNext.') });
    } finally {
      setBusy('');
    }
  };
  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    try {
      setMsg({ ok: true, text: await fn() });
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: err(e, 'Not saved.') });
    } finally {
      setBusy('');
    }
  };
  const companies = prep?.companies.length ? prep.companies : form.company ? [form.company] : [];
  const people = prep?.salesPersons.length ? prep.salesPersons.map((p) => p.name) : form.salesPerson ? [form.salesPerson] : [];
  return (
    <section className="card">
      <h2 className="card-title">Setup</h2>
      <ol className="erpwo-steps">
        <li className={s.fieldsReadyAt ? 'done' : ''}>
          <div>
            <b>Prepare ERPNext</b> — adds a “HelpDesk Pro” section of {prep?.fields.length ?? 24} fields to Maintenance Visit (work order number, exact status, priority, engineer, site, project…). Existing fields are left alone. Needs an API user with the System Manager role.
            {s.fieldsReadyAt && <span className="muted small"> Done {formatDateTime(s.fieldsReadyAt)}.</span>}
          </div>
          <div className="erpwo-row">
            <button type="button" className="btn btn-secondary btn-small" disabled={!!busy} onClick={() => void check()}>
              {busy === 'check' ? 'Checking…' : 'Check ERPNext'}
            </button>
            {prep?.connection && (
              <span className="small">
                Connected to <b>{prep.connection.url.replace(/^https?:\/\//, '')}</b> as <b>{prep.connection.apiUser}</b>
              </span>
            )}
            {prep && (
              <>
                <span className="small">
                  {prep.missing ? `${prep.missing} field${prep.missing === 1 ? '' : 's'} to add` : 'All fields are in ERPNext'}
                  {!prep.canReadVisits && <span className="text-error"> · cannot read Maintenance Visit: {prep.visitMessage}</span>}
                </span>
                {(prep.missing > 0 || !s.fieldsReadyAt) && (
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={!!busy}
                    onClick={() =>
                      void run('prep', async () => {
                        const r = await api<Prep>('POST', '/erp-wo-sync/prepare');
                        setPrep(r);
                        return r.created?.length ? `Added ${r.created.length} fields to Maintenance Visit in ERPNext.` : 'ERPNext already had every field.';
                      })
                    }
                  >
                    {busy === 'prep' ? 'Adding…' : prep.missing ? `Add ${prep.missing} fields` : 'Mark as prepared'}
                  </button>
                )}
              </>
            )}
          </div>
          {prep?.checks && (
            <ul className="erpwo-checks">
              {prep.checks.map((c) => (
                <li key={c.doctype} className={c.ok ? 'ok' : 'bad'} title={c.message}>
                  <span aria-hidden="true">{c.ok ? '✓' : '✗'}</span> <b>{c.doctype}</b> <span className="muted">— {c.ok ? c.need : c.message}</span>
                </li>
              ))}
            </ul>
          )}
        </li>
        <li className={s.company && s.salesPerson ? 'done' : ''}>
          <div>
            <b>Defaults for new visits</b> — a Maintenance Visit needs a company and a Sales Person. The engineer's own Sales Person (linked to the same ERPNext Employee) is used when there is one; otherwise the default below.
          </div>
          <div className="erpwo-form">
            <label>
              <span>Company</span>
              {companies.length ? (
                <select value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })}>
                  <option value="">Choose…</option>
                  {companies.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              ) : (
                <input type="text" value={form.company} placeholder="Click Check ERPNext to list companies" onChange={(e) => setForm({ ...form, company: e.target.value })} />
              )}
            </label>
            <label>
              <span>Default Sales Person</span>
              {people.length ? (
                <select value={form.salesPerson} onChange={(e) => setForm({ ...form, salesPerson: e.target.value })}>
                  <option value="">Choose…</option>
                  {people.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              ) : (
                <input type="text" value={form.salesPerson} placeholder="e.g. Service Team" onChange={(e) => setForm({ ...form, salesPerson: e.target.value })} />
              )}
            </label>
            <label>
              <span>Maintenance Type</span>
              <select value={form.maintenanceType} onChange={(e) => setForm({ ...form, maintenanceType: e.target.value as Settings['maintenanceType'] })}>
                <option>Breakdown</option>
                <option>Unscheduled</option>
              </select>
            </label>
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void run('save', async () => (await api('PUT', '/erp-wo-sync/settings', form), 'Saved.'))}>
              Save
            </button>
          </div>
        </li>
        <li className={s.enabled ? 'done' : ''}>
          <div>
            <b>Switch on</b> — work orders created from that moment are sent to ERPNext. Older ones wait for the initial sync below (preview first).
          </div>
          <div className="erpwo-row">
            <button
              type="button"
              className={`btn btn-small ${s.enabled ? 'btn-secondary' : ''}`}
              disabled={!!busy}
              onClick={() => void run('toggle', async () => (await api('PUT', '/erp-wo-sync/settings', { enabled: !s.enabled }), s.enabled ? 'Sync switched off. Nothing more is sent until it is switched on.' : 'Sync switched on.'))}
            >
              {s.enabled ? 'Switch off' : 'Switch on'}
            </button>
          </div>
        </li>
      </ol>
    </section>
  );
}

function Initial({ onDone }: { onDone: () => void }) {
  const [from, setFrom] = useState('');
  const [p, setP] = useState<Preview | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const preview = async () => {
    setBusy('preview');
    setMsg(null);
    try {
      setP(await api<Preview>('GET', `/erp-wo-sync/initial/preview${from ? `?from=${from}` : ''}`));
    } catch (e) {
      setMsg({ ok: false, text: err(e, 'Could not build the preview.') });
    } finally {
      setBusy('');
    }
  };
  const confirm = async () => {
    setBusy('confirm');
    try {
      const r = await api<{ approved: number }>('POST', '/erp-wo-sync/initial/confirm', from ? { from } : {});
      setMsg({ ok: true, text: `${r.approved} older work orders approved. They are sent in batches over the next minutes; existing ERPNext visits are linked, not duplicated.` });
      setP(null);
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: err(e, 'Not approved.') });
    } finally {
      setBusy('');
    }
  };
  return (
    <section className="card">
      <h2 className="card-title">Initial sync — older work orders</h2>
      <p className="small muted">Shows what would happen before anything is written. A visit in ERPNext that already carries the work order number is linked; work orders are never matched by customer name.</p>
      <div className="erpwo-row">
        <label className="inline small">
          From{' '}
          <input type="date" value={from} onChange={(e) => (setFrom(e.target.value), setP(null))} aria-label="Only work orders created from" />
        </label>
        <button type="button" className="btn btn-secondary btn-small" disabled={!!busy} onClick={() => void preview()}>
          {busy === 'preview' ? 'Reading ERPNext…' : 'Preview'}
        </button>
      </div>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      {p && <PreviewReport p={p} from={from} busy={busy} onConfirm={() => void confirm()} />}
    </section>
  );
}

const GROUPS: { key: keyof Preview['samples']; title: string }[] = [
  { key: 'create', title: 'Would be created' },
  { key: 'link', title: 'Would be linked (matched)' },
  { key: 'duplicate', title: 'Duplicate candidates' },
  { key: 'missingCustomer', title: 'Missing customers' },
  { key: 'invalidMapping', title: 'Invalid mappings' },
  { key: 'validationError', title: 'Validation errors' },
];

function PreviewReport({ p, from, busy, onConfirm }: { p: Preview; from: string; busy: string; onConfirm: () => void }) {
  const m = p.metrics;
  const sendable = m.toCreate + m.toUpdate;
  const rows: [string, number | string, string?][] = [
    ['Total HelpDesk Pro work orders', m.totalWorkOrders],
    ['Already linked to an ERPNext visit', m.alreadyLinked],
    ['Older work orders in this preview', m.inScope],
    ['Existing ERPNext Maintenance Visits', m.existingErpRecords ?? 'not read'],
    ['Matching records', m.matching, 'linked now + would be linked'],
    ['Records to create', m.toCreate],
    ['Records to update (link)', m.toUpdate],
    ['Unmatched ERPNext visits', m.unmatchedErp, 'made in ERPNext or with an unknown number — not touched'],
    ['Duplicate candidates', m.duplicateCandidates],
    ['Records with missing customers', m.missingCustomers],
    ['Records with invalid mappings', m.invalidMappings],
    ['Records with validation errors', m.validationErrors],
    ['Rows with warnings (still sent)', m.withWarnings, 'e.g. project or contact not in ERPNext'],
  ];
  return (
    <div className="erpwo-preview">
      {p.erpnext.errors.length > 0 && <div className="alert alert-warn">Could not read everything from ERPNext: {p.erpnext.errors.join(' · ')}</div>}
      {p.erpnext.fieldsMissing && <div className="alert alert-warn">ERPNext does not have the HelpDesk fields yet (Prepare ERPNext), so no visit can be matched by work order number.</div>}
      <div className="table-wrap">
        <table className="table compact erpwo-metrics">
          <thead>
            <tr>
              <th>Metric</th>
              <th className="num">Result</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([l, n, note]) => (
              <tr key={l}>
                <td>{l}</td>
                <td className="num">
                  <b>{n}</b>
                </td>
                <td className="small muted">{note ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        Created {p.scope.oldest ? formatDateTime(p.scope.oldest) : '—'} to {p.scope.newest ? formatDateTime(p.scope.newest) : '—'}
        {Object.keys(p.scope.byStatus).length > 0 && ` · ${Object.entries(p.scope.byStatus).map(([k, v]) => `${k} ${v}`).join(' · ')}`}
      </p>
      {GROUPS.filter((g) => p.samples[g.key].length).map((g) => (
        <details key={g.key} className="erpwo-sample">
          <summary className="small">
            <b>{g.title}</b> — first {p.samples[g.key].length}
          </summary>
          <div className="table-wrap">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Work order</th>
                  <th>Created</th>
                  <th>Status</th>
                  <th>Customer</th>
                  <th>ERPNext ID</th>
                  <th>ERPNext visit</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {p.samples[g.key].map((r) => (
                  <tr key={r.ticketId}>
                    <td>
                      <Link to={`/tickets/${r.ticketId}`} className="mono">
                        {r.workOrder}
                      </Link>
                    </td>
                    <td className="small nowrap">{r.created.slice(0, 10)}</td>
                    <td className="small">{r.status}</td>
                    <td className="small">{r.customer}</td>
                    <td className="small mono">{r.customerErpId || '—'}</td>
                    <td className="small mono">{r.visit || '—'}</td>
                    <td className="small">{r.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ))}
      {(p.erpnext.orphans.length > 0 || p.erpnext.duplicates.length > 0) && (
        <details className="erpwo-sample">
          <summary className="small">
            <b>ERPNext visits to check</b> — numbers HelpDesk Pro doesn't have, or carried twice
          </summary>
          <ul className="small">
            {p.erpnext.orphans.map((o) => (
              <li key={`o${o.workOrder}`}>
                {o.visits.join(', ')} → {o.workOrder} (no such work order here)
              </li>
            ))}
            {p.erpnext.duplicates.map((o) => (
              <li key={`d${o.workOrder}`}>
                {o.workOrder} is on {o.visits.join(', ')}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="form-actions erpwo-preview-actions">
        <a className="btn btn-secondary" href={`/api/erp-wo-sync/initial/preview.csv${from ? `?from=${from}` : ''}`} download>
          Download full preview (CSV)
        </a>
        <button type="button" className="btn" disabled={!!busy || !sendable || p.erpnext.errors.length > 0} title={p.erpnext.errors.length ? 'ERPNext could not be read fully: fix the connection and preview again' : undefined} onClick={onConfirm}>
          {busy === 'confirm' ? 'Approving…' : `Approve and send ${sendable} work orders`}
        </button>
      </div>
      <p className="small muted">
        Nothing has been sent.{' '}
        {p.erpnext.errors.length ? 'Approval is locked until ERPNext can be read fully.' : 'Approving starts sending in batches; blocked and skipped rows stay as they are and appear in the log.'}
      </p>
    </div>
  );
}

function SyncLog({ erpUrl, canSync, onChanged }: { erpUrl: string; canSync: boolean; onChanged: () => void }) {
  const [q, setQ] = useState({ status: '', q: '', from: '', to: '', page: 1 });
  const [data, setData] = useState<{ items: LogRow[]; total: number; pageSize: number } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [note, setNote] = useState<Msg>(null);
  const load = useCallback(() => {
    const p = new URLSearchParams();
    for (const k of ['status', 'q', 'from', 'to'] as const) if (q[k]) p.set(k, q[k]);
    if (q.page > 1) p.set('page', String(q.page));
    return api<{ items: LogRow[]; total: number; pageSize: number }>('GET', `/erp-wo-sync/log?${p}`).then(setData).catch(() => setData({ items: [], total: 0, pageSize: 30 }));
  }, [q]);
  useEffect(() => {
    void load();
  }, [load]);
  const retry = async (row: LogRow, recreate = false) => {
    if (!row.ticketId) return;
    try {
      const r = await api<{ status: string; error: string }>('POST', `/erp-wo-sync/tickets/${row.ticketId}/retry`, { recreate });
      setNote({ ok: r.status === 'synced', text: r.status === 'synced' ? `${row.sourceDoc} synced.` : `${row.sourceDoc}: ${r.error || r.status}` });
      await load();
      onChanged();
    } catch (e) {
      setNote({ ok: false, text: err(e, 'Retry failed.') });
    }
  };
  const review = async (row: LogRow) => {
    await api('POST', `/erp-wo-sync/log/${row.id}/review`).catch(() => undefined);
    await load();
    onChanged();
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const erpLink = (name: string) => (erpUrl && name && !name.includes(',') ? `${erpUrl}/app/maintenance-visit/${encodeURIComponent(name)}` : null);
  return (
    <section className="card">
      <div className="section-head">
        <h2 className="section-title">
          Sync log <span className="count">{data?.total ?? ''}</span>
        </h2>
        <div className="head-actions erpwo-filters">
          <select value={q.status} onChange={(e) => setQ({ ...q, status: e.target.value, page: 1 })} aria-label="Status">
            <option value="">All results</option>
            <option value="success">Success</option>
            <option value="failed">Failed</option>
            <option value="skipped">Skipped</option>
            <option value="conflict">Conflicts</option>
            <option value="open-conflict">Conflicts to review</option>
          </select>
          <input type="search" placeholder="Work order or visit no." value={q.q} onChange={(e) => setQ({ ...q, q: e.target.value, page: 1 })} aria-label="Search the log" />
          <input type="date" value={q.from} onChange={(e) => setQ({ ...q, from: e.target.value, page: 1 })} aria-label="From" />
          <input type="date" value={q.to} onChange={(e) => setQ({ ...q, to: e.target.value, page: 1 })} aria-label="To" />
        </div>
      </div>
      {note && <div className={`alert ${note.ok ? 'alert-success' : 'alert-error'}`}>{note.text}</div>}
      <div className="table-wrap">
        <table className="table compact">
          <thead>
            <tr>
              <th>When</th>
              <th>Work order</th>
              <th>Customer</th>
              <th>Action</th>
              <th>Result</th>
              <th>ERPNext visit</th>
              <th>Details</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!data && (
              <tr>
                <td colSpan={8} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {data && !data.items.length && (
              <tr>
                <td colSpan={8} className="empty">
                  Nothing logged yet.
                </td>
              </tr>
            )}
            {data?.items.map((r) => {
              const link = erpLink(r.destDoc);
              const hasDiff = !!(r.previous && Object.keys(r.previous).length);
              return (
                <tr key={r.id} className={r.status === 'conflict' && !r.reviewedAt ? 'row-warn' : undefined}>
                  <td className="small nowrap">{formatDateTime(r.createdAt)}</td>
                  <td>{r.ticketId ? <Link to={`/tickets/${r.ticketId}`} className="mono">{r.sourceDoc || `#${r.ticketId}`}</Link> : <span className="muted">—</span>}</td>
                  <td className="small">{r.customerId ? <Link to={`/customers/${r.customerId}/dashboard`}>{r.customerName}</Link> : '—'}</td>
                  <td className="small">{r.operation}</td>
                  <td>
                    <span className={`badge badge-${TONE[r.status] ?? 'grey'}`}>{r.status}</span>
                    {r.status === 'conflict' && (r.reviewedAt ? <div className="small muted">reviewed</div> : null)}
                  </td>
                  <td className="small mono">{link ? <a href={link} target="_blank" rel="noreferrer">{r.destDoc}</a> : r.destDoc || '—'}</td>
                  <td className="small erpwo-msg">
                    {r.message}
                    {hasDiff && (
                      <>
                        {' '}
                        <button type="button" className="link-btn small" onClick={() => setOpen(open === r.id ? null : r.id)}>
                          {open === r.id ? 'Hide values' : 'Show values'}
                        </button>
                        {open === r.id && (
                          <table className="erpwo-diff">
                            <thead>
                              <tr>
                                <th>Field</th>
                                <th>Was in ERPNext</th>
                                <th>Now (HelpDesk Pro)</th>
                              </tr>
                            </thead>
                            <tbody>
                              {Object.keys(r.previous!).map((k) => (
                                <tr key={k}>
                                  <td className="mono">{k}</td>
                                  <td>{String(r.previous![k] ?? '')}</td>
                                  <td>{String(r.sent?.[k] ?? '')}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </>
                    )}
                  </td>
                  <td className="nowrap">
                    {canSync && r.status === 'conflict' && !r.reviewedAt && hasDiff && (
                      <button type="button" className="btn btn-secondary btn-small" onClick={() => void review(r)}>
                        Mark reviewed
                      </button>
                    )}
                    {canSync && r.ticketId && r.status === 'failed' && r.woSync === 'failed' && (
                      <>
                        <button type="button" className="btn btn-secondary btn-small" onClick={() => void retry(r)}>
                          Retry
                        </button>
                        {/no longer exists|was cancelled in ERPNext/.test(r.message) && (
                          <button type="button" className="btn btn-secondary btn-small" onClick={() => void retry(r, true)}>
                            Re-create
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="pager">
          <button type="button" className="btn btn-small btn-secondary" disabled={q.page <= 1} onClick={() => setQ({ ...q, page: q.page - 1 })}>
            ← Previous
          </button>
          <span className="small muted">
            Page {q.page} of {pages}
          </span>
          <button type="button" className="btn btn-small btn-secondary" disabled={q.page >= pages} onClick={() => setQ({ ...q, page: q.page + 1 })}>
            Next →
          </button>
        </div>
      )}
    </section>
  );
}

/** Work order page: where its ERPNext visit stands. */
export function ErpSyncLine({ ticketId }: { ticketId: number }) {
  type Info = { enabled: boolean; eligible: boolean; mvName: string | null; url: string | null; status: string; syncedAt: string | null; nextRetryAt: string | null; error: string; submitted: boolean; canRetry: boolean };
  const [i, setI] = useState<Info | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<Info>('GET', `/tickets/${ticketId}/erp-sync`).then(setI).catch(() => setI(null)), [ticketId]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!i || (!i.enabled && !i.mvName)) return null;
  const retry = async () => {
    setBusy(true);
    try {
      setI({ ...(await api<Info>('POST', `/erp-wo-sync/tickets/${ticketId}/retry`)), canRetry: i.canRetry });
    } catch {
      /* the line keeps the last state */
    } finally {
      setBusy(false);
    }
  };
  const label: Record<string, string> = { synced: 'Synced', pending: 'Waiting to sync', failed: 'Sync failed', skipped: 'Not sent', conflict: 'Blocked', 'not-synced': 'Not sent (before the sync start)' };
  const tone: Record<string, string> = { synced: 'green', pending: 'grey', failed: 'red', skipped: 'grey', conflict: 'amber', 'not-synced': 'grey' };
  return (
    <div className={`erp-line erp-${i.status}`}>
      <span className="erp-line-label">ERPNext</span>
      {i.mvName && (i.url ? <a href={i.url} target="_blank" rel="noreferrer" className="mono">{i.mvName}</a> : <span className="mono">{i.mvName}</span>)}
      <span className={`badge badge-${tone[i.status] ?? 'grey'}`}>{label[i.status] ?? i.status}</span>
      {i.submitted && <span className="small muted">submitted</span>}
      {i.syncedAt && i.status === 'synced' && <span className="small muted">{formatDateTime(i.syncedAt)}</span>}
      {i.error && i.status !== 'synced' && <span className="small erp-line-err">{i.error}{i.nextRetryAt ? ` (next try ${formatDateTime(i.nextRetryAt)})` : ''}</span>}
      {i.canRetry && i.enabled && i.eligible && i.status !== 'synced' && (
        <button type="button" className="link-btn small" disabled={busy} onClick={() => void retry()}>
          {busy ? 'Sending…' : 'Send now'}
        </button>
      )}
    </div>
  );
}

