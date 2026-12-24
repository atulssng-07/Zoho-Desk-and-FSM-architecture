/** Service Reports module: list with filters, and the report page (read, PDF, verify / send back, history). */
import { useMoreFilters } from '../../components/MoreFilters';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { DateRange, ListEmpty } from '../../components/ListControls';
import { api, ApiError } from '../../api';
import { useCan } from '../../App';
import { Charges, Checklist, inr, PHOTO_CATEGORIES, STATUS_CLASS, when, type Context, type Report } from './shared';

type Row = {
  id: number;
  reportNo: string;
  status: string;
  callId: number;
  callNo: string;
  ticketId: number | null;
  ticketNo: string | null;
  customerName: string;
  siteName: string;
  engineerName: string | null;
  visitDate: string | null;
  submittedAt: string | null;
  rating: number | null;
  equipmentStatus: string;
  followUpRequired: boolean;
  pdfAttachmentId: number | null;
  exceptions: boolean;
};
type List = { items: Row[]; total: number; page: number; pages: number; counts: { status: string; n: number }[] };
const visitDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** Filters other pages link with (e.g. a 360° dashboard): one customer, engineer, category or work order. */
const LINK_FILTERS = ['customerId', 'engineerId', 'categoryId', 'ticketId'];
const LINK_LABEL: Record<string, string> = { customerId: 'Customer', engineerId: 'Engineer', categoryId: 'Category', ticketId: 'Work Order' };
const statuses = { all: 'All statuses', Submitted: 'To verify', Rejected: 'Sent back', Draft: 'Draft', Verified: 'Verified' };

export function ServiceReportList() {
  const [sp, setSp] = useSearchParams();
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState(sp.get('q') ?? '');
  const approver = useCan('Service Report', 'approve');
  const raw = sp.get('status') ?? (approver ? 'Submitted' : 'all');
  const status = raw === 'all' ? '' : raw;
  const page = Number(sp.get('page') ?? 1);
  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(sp);
    for (const [key, value] of Object.entries(changes)) value ? next.set(key, value) : next.delete(key);
    if (!('page' in changes)) next.delete('page');
    setSp(next, { replace: true });
  };
  const param = (key: string, value: string) => update({ [key]: value });
  const reset = () => { setQ(''); setSp({}, { replace: true }); };
  const clear = () => { setQ(''); setSp({ status: 'all' }, { replace: true }); };
  const search = sp.get('q') ?? '';
  useEffect(() => setQ(search), [search]);
  useEffect(() => {
    let current = true;
    setData(null);
    setError('');
    const qs = new URLSearchParams();
    for (const k of ['q', 'from', 'to', 'rating', ...LINK_FILTERS]) if (sp.get(k)) qs.set(k, sp.get(k)!);
    if (status) qs.set('status', status);
    qs.set('page', String(page));
    api<List>('GET', `/service-reports?${qs}`)
      .then(result => { if (current) setData(result); })
      .catch(e => { if (current) setError(e instanceof ApiError ? e.message : 'Could not load service reports.'); });
    return () => { current = false; };
  }, [sp, status, page]);
  const count = (key: string) => key === 'all'
    ? data?.counts.reduce((sum, c) => sum + c.n, 0) ?? 0
    : data?.counts.find(c => c.status === key)?.n ?? 0;
  const filtered = count('all') > 0 || ['q', 'from', 'to', 'rating', 'page', ...LINK_FILTERS].some(key => sp.get(key));
  const linked = LINK_FILTERS.filter(k => sp.get(k));
  const more = useMoreFilters(['rating', 'from', 'to'].filter(k => sp.get(k)).length);

  return (
    <div className="wo service-list">
      <form className={`wo-toolbar report-filters${more.moreClass}`} onSubmit={e => { e.preventDefault(); param('q', q.trim()); }}>
        <label className="wo-filter-group wo-filter-search">
          <span className="wo-filter-label">Search</span>
          <input type="search" placeholder="Search report, work order, visit, customer or site..." value={q} onChange={e => setQ(e.target.value)} />
        </label>
        <label className="wo-filter-group">
          <span className="wo-filter-label">Status</span>
          <select value={status || 'all'} onChange={e => param('status', e.target.value)} aria-label="Status">
            {Object.entries(statuses).map(([key, title]) => (
              <option key={key} value={key}>{title}{data ? ` (${count(key)})` : ''}</option>
            ))}
          </select>
        </label>
        {more.toggle}
        <label className="wo-filter-group wo-filter-more">
          <span className="wo-filter-label">Rating</span>
          <select value={sp.get('rating') ?? ''} onChange={e => param('rating', e.target.value)} aria-label="Rating">
            <option value="">Any rating</option>
            {[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n} ★</option>)}
          </select>
        </label>
        <div className="wo-filter-group wo-filter-date wo-filter-more">
          <span className="wo-filter-label">Visit date</span>
          <DateRange from={sp.get('from') ?? ''} to={sp.get('to') ?? ''} apply={update} />
        </div>
        <button className="btn btn-secondary btn-small">Search</button>
        <button type="button" className="link-btn small list-reset" onClick={reset}>Reset</button>
      </form>
      {linked.length > 0 && (
        <div className="filter-chips">
          {linked.map(k => (
            <span key={k} className="chip">
              {LINK_LABEL[k]}{k === 'customerId' && data?.items?.[0] ? `: ${data.items[0].customerName}` : ''}
              <button type="button" aria-label={`Remove ${LINK_LABEL[k]} filter`} onClick={() => param(k, '')}>×</button>
            </span>
          ))}
        </div>
      )}
      {error ? <div role="alert" className="alert alert-error">{error}</div> : !data ? (
        <div className="muted" role="status">Loading…</div>
      ) : data.items.length === 0 ? (
        <ListEmpty reports filtered={filtered} clear={clear} />
      ) : (
        <>
          <div className="table-wrap list-scroll" role="region" aria-label="Service reports" tabIndex={0}>
            <table className="report-table">
              <thead>
                <tr>
                  <th>Report</th>
                  <th>Work order / visit</th>
                  <th>Customer · site</th>
                  <th>Engineer</th>
                  <th>Visit date</th>
                  <th>Equipment</th>
                  <th>Rating</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/service-reports/${r.id}`} className="mono">
                        {r.reportNo}
                      </Link>
                      {r.pdfAttachmentId && (
                        <a href={`/api/service-reports/${r.id}/pdf`} target="_blank" rel="noreferrer" className="small" style={{ marginLeft: 6 }}>
                          PDF
                        </a>
                      )}
                    </td>
                    <td className="small">
                      {r.ticketNo && <Link to={`/tickets/${r.ticketId}`}>{r.ticketNo}</Link>}
                      <div>
                        <Link to={`/calls/${r.callId}`} className="muted">
                          {r.callNo}
                        </Link>
                      </div>
                    </td>
                    <td>
                      {r.customerName}
                      <div className="small muted">{r.siteName}</div>
                    </td>
                    <td className="small">{r.engineerName}</td>
                    <td className="small">{r.visitDate ? visitDate.format(new Date(r.visitDate)) : '—'}</td>
                    <td className="small">
                      {r.equipmentStatus || '—'}
                      {r.followUpRequired && <span className="chip chip-warn">Follow-up</span>}
                      {r.exceptions && <span className="chip chip-warn" title="Customer not available, signature refused or no completion photo">Exception</span>}
                    </td>
                    <td className={r.rating != null && r.rating < 3 ? 'text-bad' : ''}>{r.rating ? `${r.rating} ★` : '—'}</td>
                    <td>
                      <span className={`badge ${STATUS_CLASS[r.status] ?? ''}`}>{statuses[r.status as keyof typeof statuses] ?? r.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.pages > 1 && (
            <div className="pager">
              <button type="button" className="btn btn-small btn-secondary" disabled={page <= 1} onClick={() => param('page', String(page - 1))}>
                ← Prev
              </button>
              <span className="small">
                Page {page} of {data.pages} · {data.total} reports
              </span>
              <button type="button" className="btn btn-small btn-secondary" disabled={page >= data.pages} onClick={() => param('page', String(page + 1))}>
                Next →
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function ServiceReportView() {
  const canPrint = useCan('Service Report', 'print');
  const { reportId } = useParams();
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const [d, setD] = useState<{ context: Context; report: Report } | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState(sp.get('submitted') ? 'Service report submitted. The visit is complete and your coordinator has been told.' : '');
  const [remarks, setRemarks] = useState('');
  const [resolveWo, setResolveWo] = useState(true);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api<{ context: Context; report: Report }>('GET', `/service-reports/${reportId}`)
      .then(setD)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the report.'));
  }, [reportId]);
  useEffect(load, [load]);
  if (error && !d) return <div className="page alert alert-error">{error}</div>;
  if (!d) return <div className="page muted">Loading…</div>;
  const { context: c, report: r } = d;

  const act = async (kind: 'approve' | 'reject' | 'pdf') => {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const out = await api<Report & { resolveError?: string }>('POST', `/service-reports/${r.id}/${kind}`, kind === 'approve' ? { remarks, resolveWorkOrder: resolveWo && !!r.ticketId } : kind === 'reject' ? { remarks } : {});
      setMsg(kind === 'approve' ? `Report verified${resolveWo && r.ticketId && !out.resolveError ? ' and work order resolved' : ''}.` : kind === 'reject' ? 'Sent back to the engineer for correction.' : 'PDF made again.');
      if (out.resolveError) setError(`Verified, but the work order was not resolved: ${out.resolveError}`);
      setRemarks('');
      load();
    } catch (e) {
      setError(e instanceof ApiError ? Object.values(e.fields)[0] ?? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };
  const sig = (t: 'Customer' | 'Engineer') => r.signatures.find((s) => s.signerType === t);
  const row = (label: string, value: React.ReactNode) =>
    value ? (
      <>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </>
    ) : null;

  return (
    <div className="page sr-view">
      <div className="page-head">
        <div>
          <div className="muted small">
            {c.workOrder && <Link to={`/tickets/${c.workOrder.id}`}>{c.workOrder.no}</Link>} · <Link to={`/calls/${r.callId}`}>{c.call.no}</Link>
          </div>
          <h1>
            {r.reportNo} <span className={`chip ${STATUS_CLASS[r.status]}`}>{r.status === 'Submitted' ? 'Awaiting verification' : r.status === 'Rejected' ? 'Sent back' : r.status}</span>
            {r.revision > 1 && <span className="chip">Revision {r.revision}</span>}
          </h1>
          <div className="small">
            {c.customer?.name} · {c.site?.name}
          </div>
        </div>
        <div className="page-actions">
          {r.pdf && canPrint && (
            <>
              <a className="btn btn-secondary btn-small" href={`/api/service-reports/${r.id}/pdf`} target="_blank" rel="noreferrer">
                View PDF
              </a>
              <a className="btn btn-secondary btn-small" href={`/api/service-reports/${r.id}/pdf?download=1`}>
                Download
              </a>
            </>
          )}
          {r.status !== 'Draft' && canPrint && (r.canApprove || r.pdfError) && (
            <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={() => void act('pdf')}>
              Remake PDF
            </button>
          )}
          {r.editable && (
            <button type="button" className="btn btn-small" onClick={() => navigate(`/calls/${r.callId}/report`)}>
              {r.status === 'Rejected' ? 'Correct & resubmit' : 'Continue report'}
            </button>
          )}
        </div>
      </div>
      {msg && <div className="alert alert-success">{msg}</div>}
      {error && <div className="alert alert-error">{error}</div>}
      {r.pdfError && <div className="alert alert-warn">PDF could not be made: {r.pdfError}</div>}
      {r.status === 'Rejected' && r.reviewRemarks && (
        <div className="alert alert-warn">
          <strong>Sent back:</strong> {r.reviewRemarks}
        </div>
      )}

      {r.canApprove && (
        <section className="card sr-review">
          <h2 className="section-title">Verify this report</h2>
          {!r.ready && <div className="alert alert-warn">Some checklist items are not complete (see below).</div>}
          <label className="field">
            <span>Remarks (needed to send back)</span>
            <textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="What to correct, or a note for the record" />
          </label>
          {r.ticketId && (
            <label className="check">
              <input type="checkbox" checked={resolveWo} onChange={(e) => setResolveWo(e.target.checked)} /> Also mark work order {c.workOrder?.no} as Resolved
            </label>
          )}
          <div className="row-gap">
            <button type="button" className="btn" disabled={busy} onClick={() => void act('approve')}>
              ✓ Verify report
            </button>
            <button type="button" className="btn btn-danger" disabled={busy || remarks.trim().length < 5} onClick={() => void act('reject')}>
              Send back for correction
            </button>
          </div>
        </section>
      )}

      <div className="sr-grid">
        <section className="card">
          <h2 className="section-title">Work done</h2>
          <dl className="sr-dl">
            {row('Problem observed', r.problemObserved)}
            {row('Work performed', r.workPerformed)}
            {row('Final status', r.equipmentStatus)}
            {row('Pending issues', r.pendingIssues)}
            {/* Older reports: shown only when filled */}
            {row('Initial inspection', r.initialInspection)}
            {row('Diagnosis', r.diagnosis)}
            {row('Rectification', r.rectification)}
            {row('Testing', r.testing)}
            {row('Why not fully operational', r.statusReason)}
            {row('Recommendations', r.recommendations)}
            {row('Further visit', r.followUpRequired && r.followUpNote !== r.pendingIssues ? `Yes – ${r.followUpNote}` : '')}
            {row('Additional work (needs approval)', r.additionalWorkNote)}
            {row('Remarks', r.remarks)}
          </dl>
        </section>
        <section className="card">
          <h2 className="section-title">Checklist</h2>
          <Checklist items={r.checklist} />
          {c.charges && (
            <>
              <h2 className="section-title">Charges</h2>
              <Charges c={c.charges} />
            </>
          )}
        </section>
      </div>

      <section className="card">
        <h2 className="section-title">Photos {r.photos.length > 0 && <span className="count">{r.photos.length}</span>}</h2>
        {r.photos.length === 0 && <p className="muted">{r.photoException ? `No photos: ${r.photoException}` : 'No photos.'}</p>}
        {PHOTO_CATEGORIES.filter((pc) => r.photos.some((p) => p.category === pc.key)).map((pc) => (
          <div key={pc.key}>
            <h3 className="sub-title">{pc.label}</h3>
            <div className="sr-thumbs big">
              {r.photos
                .filter((p) => p.category === pc.key)
                .map((p) => (
                  <a key={p.id} href={`/api/service-reports/${r.id}/photos/${p.id}`} target="_blank" rel="noreferrer">
                    <img src={`/api/service-reports/${r.id}/photos/${p.id}`} alt={p.caption || pc.label} loading="lazy" />
                  </a>
                ))}
            </div>
          </div>
        ))}
      </section>

      <div className="sr-grid">
        <section className="card">
          <h2 className="section-title">Materials</h2>
          {r.materials.length === 0 ? (
            <p className="muted">None used.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Qty</th>
                  <th>Serial</th>
                </tr>
              </thead>
              <tbody>
                {r.materials.map((m, i) => (
                  <tr key={i}>
                    <td>
                      {m.itemName}
                      <div className="small muted mono">{m.itemCode}</div>
                    </td>
                    <td>
                      {m.qty} {m.uom}
                    </td>
                    <td className="small">{m.serialNo || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h2 className="section-title">Visit</h2>
          <dl className="sr-dl">
            {row('Arrived', when(r.arrivalAt))}
            {row('Work', `${when(r.workStartAt)} → ${when(r.workEndAt)}`)}
            {row('Checked out', when(r.checkoutAt))}
            {row('Labour hours', r.labourHours != null ? String(r.labourHours) : '')}
            {row('Travel', r.travelMinutes != null ? `${r.travelMinutes} min` : '')}
            {row('Technicians', String(r.technicians))}
          </dl>
        </section>
        <section className="card">
          <h2 className="section-title">Customer feedback</h2>
          {r.customerNotAvailable ? (
            <p>
              <span className="chip chip-warn">Customer not available</span> {r.notAvailableReason}
            </p>
          ) : (
            <dl className="sr-dl">
              {row('Rating', r.rating ? <span className={r.rating < 3 ? 'text-bad' : ''}>{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}</span> : '—')}
              {row('Issue resolved', r.issueResolved == null ? '' : r.issueResolved ? 'Yes' : 'No')}
              {row('Working properly', r.equipmentWorking == null ? '' : r.equipmentWorking ? 'Yes' : 'No')}
              {row('Another visit', r.anotherVisit == null ? '' : r.anotherVisit ? 'Yes' : 'No')}
              {row('Would recommend', r.wouldRecommend == null ? '' : r.wouldRecommend ? 'Yes' : 'No')}
              {row('Feedback', r.feedback)}
              {row('Remarks', r.customerRemarks)}
              {row('Given by', `${r.feedbackName}${r.feedbackDesignation ? `, ${r.feedbackDesignation}` : ''}`)}
            </dl>
          )}
          <h2 className="section-title">Signatures</h2>
          <div className="sr-sigs">
            {(['Customer', 'Engineer'] as const).map((t) => (
              <figure key={t}>
                {sig(t) ? <img src={`/api/service-reports/${r.id}/signatures/${t}?v=${sig(t)!.signedAt}`} alt={`${t} signature`} /> : <div className="sig-none">{t === 'Customer' && r.signatureRefused ? `Refused: ${r.refusalReason}` : t === 'Customer' && r.customerNotAvailable ? 'Not available' : 'Not signed'}</div>}
                <figcaption className="small">
                  <strong>{t}</strong>: {sig(t)?.signerName ?? '—'}
                  {sig(t) && <div className="muted">{when(sig(t)!.signedAt)}</div>}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      </div>

      <section className="card">
        <h2 className="section-title">History</h2>
        <ul className="timeline">
          {r.history.map((h) => (
            <li key={h.id}>
              <strong>{h.action}</strong> by {h.by ?? '—'} · <span className="muted small">{when(h.at)}</span>
              {h.remarks && <div className="small">{h.remarks}</div>}
            </li>
          ))}
          {r.history.length === 0 && <li className="muted">Not submitted yet.</li>}
        </ul>
        {r.revisions.length > 1 && (
          <details>
            <summary className="small">What changed between revisions</summary>
            {r.revisions.slice(1).map((v) => (
              <div key={v.revisionNo} className="small sr-diff">
                <strong>Revision {v.revisionNo}</strong> ({when(v.at)}, {v.by}){v.reason && ` – ${v.reason}`}
                <ul>
                  {Object.keys(v.updatedData ?? {})
                    .filter((k) => JSON.stringify(v.updatedData?.[k]) !== JSON.stringify(v.previousData?.[k]))
                    .map((k) => (
                      <li key={k}>
                        <span className="mono">{k}</span>: <del>{fmt(v.previousData?.[k])}</del> → <ins>{fmt(v.updatedData?.[k])}</ins>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </details>
        )}
        {r.verifiedAt && (
          <p className="small muted">
            Verified {when(r.verifiedAt)} by {r.verifiedByName}
            {r.reviewRemarks && r.status === 'Verified' ? ` – ${r.reviewRemarks}` : ''}
          </p>
        )}
        {c.charges && <p className="small muted">Approved charge on the visit: {inr(c.charges.approved)}</p>}
      </section>
    </div>
  );
}

const fmt = (v: unknown) => {
  if (v == null || v === '') return '—';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
};
