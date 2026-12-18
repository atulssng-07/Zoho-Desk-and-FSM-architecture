/**
 * Previous Work Order History: right-side panel of the Create / Edit Work Order form.
 * Refreshes by itself (debounced) when site, floor, category or sub-category change; answers that arrive after a
 * newer change are dropped, and old results are cleared at once so nothing stale is shown.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../../api';

type Item = {
  id: number;
  no: string;
  subject: string;
  status: string;
  coverage: string;
  reopenCount: number;
  createdAt: string;
  resolvedAt: string | null;
  resolutionType: string | null;
  resolutionNotes: string;
  description: string;
  customerName: string;
  siteName: string;
  floorName: string | null;
  categoryName: string;
  subcategoryName: string | null;
  engineers: string | null;
  visits: number;
  lastVisitDate: string | null;
  report: { id: number; no: string; status: string; diagnosis: string; workPerformed: string; recommendations: string; equipmentStatus: string; materials: string | null } | null;
  match: string;
  isOpen: boolean;
};
type Data =
  | { ready: false; message: string }
  | {
      ready: true;
      withFloor: boolean;
      scope: 'all' | 'own';
      rules: { minCount: number; days: number; exactSub: boolean; resolvedOnly: boolean; reopenSeparate: boolean };
      summary: { total: number; exact: number; resolved: number; open: number; cancelled: number };
      repeat: { isRepeat: boolean; inPeriod: number; allTime: number; recurring: boolean; reopened: number | null; lastFix: { id: number; no: string; date: string | null; notes: string; type: string | null } | null; message: string };
      openSimilar: { id: number; no: string; subject: string; status: string }[];
      items: Item[];
      page: { limit: number; offset: number; total: number };
    };

const day = (d: string | null) => (d ? new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const MATCH_CLS: Record<string, string> = { 'Exact Match': 'm-exact', 'Same Floor & Category': 'm-floorcat', 'Same Category': 'm-floorcat', 'Same Floor': 'm-floor', 'Related Category': 'm-related', 'Same Site': 'm-floor' };
const PAGE = 8;

export function WorkOrderHistory(props: { customerId: number | null; siteId: string; floorId: string; categoryId: string; subcategoryId: string; excludeId?: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<number | null>(null);
  const seq = useRef(0);
  const lastKey = useRef('');
  const key = [props.customerId, props.siteId, props.floorId, props.categoryId, props.subcategoryId, props.excludeId].join('|');
  const [retry, setRetry] = useState(0);

  useEffect(() => setLimit(PAGE), [key]);
  useEffect(() => {
    const my = ++seq.current;
    if (lastKey.current !== key) {
      setData(null); // never leave old results for another site / floor
      setOpen(null);
      lastKey.current = key;
    }
    if (!props.siteId) {
      setState('idle');
      return;
    }
    setState('loading');
    const q = new URLSearchParams({ siteId: props.siteId, limit: String(limit) });
    if (props.customerId) q.set('customerId', String(props.customerId));
    if (props.floorId) q.set('floorId', props.floorId);
    if (props.categoryId) q.set('categoryId', props.categoryId);
    if (props.subcategoryId) q.set('subcategoryId', props.subcategoryId);
    if (props.excludeId) q.set('excludeId', props.excludeId);
    const t = setTimeout(() => {
      api<Data>('GET', `/tickets/history?${q}`)
        .then((d) => {
          if (my !== seq.current) return; // a newer selection is on its way
          setData(d);
          setState('idle');
        })
        .catch((e) => {
          if (my !== seq.current) return;
          setState(e instanceof ApiError && e.status === 403 ? 'idle' : 'error');
        });
    }, 350);
    return () => clearTimeout(t);
  }, [key, limit, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <aside id="woh" className="woh card" aria-label="Previous Work Order History">
      <h2 className="section-title">Previous Work Order History</h2>
      <p className="muted small woh-sub">Historical service records for the selected location and complaint category.</p>
      {!props.siteId && <p className="woh-empty">Select a Site and Floor to view previous service history.</p>}
      {props.siteId && state === 'loading' && <p className="woh-empty">Fetching previous Work Order history…</p>}
      {state === 'error' && (
        <p className="woh-empty">
          Unable to fetch previous Work Order history.{' '}
          <button type="button" className="link-btn" onClick={() => setRetry((x) => x + 1)}>
            Retry
          </button>
        </p>
      )}
      {data && data.ready && (
        <>
          {!props.floorId && <p className="hint small">Choose the floor for the closest matches.</p>}
          <div className="woh-kpis">
            <div>
              <b>{data.summary.total}</b>
              <span>Previous</span>
            </div>
            <div className="k-exact">
              <b>{data.summary.exact}</b>
              <span>Exact</span>
            </div>
            <div className="k-good">
              <b>{data.summary.resolved}</b>
              <span>Resolved</span>
            </div>
            <div className={data.summary.open ? 'k-warn' : ''}>
              <b>{data.summary.open}</b>
              <span>Open</span>
            </div>
            <div className={data.repeat.isRepeat ? 'k-bad' : ''}>
              <b>{data.repeat.inPeriod}</b>
              <span>Repeat ({data.rules.days} d)</span>
            </div>
            <div>
              <b>{data.summary.cancelled}</b>
              <span>Cancelled</span>
            </div>
          </div>
          {data.scope === 'own' && <p className="hint small">Only work orders you logged or are assigned to are shown and counted.</p>}

          {data.openSimilar.length > 0 && (
            <div className="alert alert-warn woh-alert">
              <b>An existing Work Order for a similar issue is still open:</b>{' '}
              {data.openSimilar.map((o, i) => (
                <span key={o.id}>
                  {i > 0 && ', '}
                  <Link to={`/tickets/${o.id}`} target="_blank">
                    {o.no}
                  </Link>{' '}
                  ({o.status})
                </span>
              ))}
            </div>
          )}
          {props.categoryId && (
            <div className={`woh-repeat ${data.repeat.isRepeat ? 'bad' : ''}`}>
              <div>
                {data.repeat.isRepeat ? '⚠ ' : ''}
                {data.repeat.message}
                {data.repeat.recurring && <b> Recurring problem: {data.repeat.allTime} times in all.</b>}
                {data.repeat.reopened ? <> Reopened before: {data.repeat.reopened}.</> : null}
              </div>
              {data.repeat.lastFix && (
                <div className="small">
                  Last fix ({day(data.repeat.lastFix.date)}, <Link to={`/tickets/${data.repeat.lastFix.id}`} target="_blank">{data.repeat.lastFix.no}</Link>): {data.repeat.lastFix.notes || data.repeat.lastFix.type || '—'}
                </div>
              )}
            </div>
          )}

          {data.items.length === 0 ? (
            <p className="woh-empty">No previous Work Orders found for this location and category.</p>
          ) : (
            <ul className="woh-list">
              {data.items.map((w) => (
                <li key={w.id} className={w.isOpen ? 'is-open' : w.status === 'Cancelled' ? 'is-cancelled' : ''}>
                  <button type="button" className="woh-row" onClick={() => setOpen(open === w.id ? null : w.id)} aria-expanded={open === w.id}>
                    <span className={`woh-match ${MATCH_CLS[w.match] ?? ''}`}>{w.match}</span>
                    <span className="woh-no mono">{w.no}</span>
                    <span className={`woh-status s-${w.status.replace(/[^a-z]/gi, '').toLowerCase()}`}>{w.status}</span>
                    <span className="woh-subject">{w.subject}</span>
                    <span className="woh-meta">
                      {[w.floorName, w.subcategoryName ? `${w.categoryName} › ${w.subcategoryName}` : w.categoryName].filter(Boolean).join(' · ')}
                    </span>
                    <span className="woh-meta">
                      {day(w.createdAt)}
                      {w.engineers ? ` · ${w.engineers}` : ''}
                      {w.report ? ' · 📄 report' : ''}
                    </span>
                  </button>
                  {open === w.id && (
                    <div className="woh-detail">
                      {w.description && (
                        <p>
                          <span className="muted">Problem:</span> {w.description}
                        </p>
                      )}
                      {w.report?.diagnosis && (
                        <p>
                          <span className="muted">Diagnosis:</span> {w.report.diagnosis}
                        </p>
                      )}
                      {w.report?.workPerformed && (
                        <p>
                          <span className="muted">Work done:</span> {w.report.workPerformed}
                        </p>
                      )}
                      {w.report?.materials && (
                        <p>
                          <span className="muted">Parts / materials:</span> {w.report.materials}
                        </p>
                      )}
                      {(w.resolutionNotes || w.resolutionType) && (
                        <p>
                          <span className="muted">Resolution{w.resolvedAt ? ` (${day(w.resolvedAt)})` : ''}:</span> {w.resolutionNotes || w.resolutionType}
                        </p>
                      )}
                      {w.report?.recommendations && (
                        <p>
                          <span className="muted">Recommended:</span> {w.report.recommendations}
                        </p>
                      )}
                      <p className="small muted">
                        Visits: {w.visits}
                        {w.lastVisitDate ? ` (last ${day(w.lastVisitDate)})` : ''} · Coverage: {w.coverage}
                        {w.reopenCount ? ` · reopened ${w.reopenCount}×` : ''}
                      </p>
                      <div className="row-gap">
                        <Link to={`/tickets/${w.id}`} target="_blank" className="btn btn-small btn-secondary">
                          View Work Order ↗
                        </Link>
                        {w.report && (
                          <Link to={`/service-reports/${w.report.id}`} target="_blank" className="btn btn-small btn-secondary">
                            Service report {w.report.no} ↗
                          </Link>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {data.page.total > data.items.length && (
            <button type="button" className="btn btn-small btn-secondary woh-more" onClick={() => setLimit((l) => Math.min(50, l + PAGE))} disabled={limit >= 50}>
              {limit >= 50 ? `Showing the latest 50 of ${data.page.total}` : `Show more (${data.page.total - data.items.length} more)`}
            </button>
          )}
        </>
      )}
    </aside>
  );
}
