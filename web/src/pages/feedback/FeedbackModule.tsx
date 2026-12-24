/** Customer Feedback module: answers to the feedback links, filters, analytics and CSV export. */
import { PageActions } from '../../components/PageNav';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Download, Settings } from 'lucide-react';
import { api, ApiError, formatDateTime } from '../../api';
import { useCan } from '../../App';

type Row = {
  id: number; feedbackNo: string; ticketId: number; ticketNo: string; customerId: number; customerName: string; contactName: string;
  engineerId: number | null; engineerName: string | null; completedAt: string | null; overallRating: number | null; behaviour: string | null;
  resolution: string | null; resolutionLabel: string | null; comment: string; submittedAt: string | null; source: string | null; state: string;
};
type ListResp = { items: Row[]; total: number; page: number; pageSize: number; counts: Record<string, number>; filters: { engineers: { id: number; name: string }[] } };
type Summary = {
  requested: number; received: number; responseRate: number | null; pending: number; expired: number; avgRating: number | null;
  distribution: { rating: number; n: number }[]; resolution: { Yes: number; Partial: number; No: number };
  months: { month: string; n: number; avg: number }[];
  byEngineer: { id: number; name: string; n: number; avg: string; behaviour: string | null; unresolved: number }[];
  byCustomer: { id: number; name: string; n: number; avg: string }[];
};

const STATES = ['Received', 'Pending', 'Expired', 'Replaced'] as const;
const STATE_TONE: Record<string, string> = { Received: 'green', 'Link Generated': 'blue', 'WhatsApp Opened': 'amber', Sent: 'amber', Expired: 'red', Replaced: 'grey' };
const RES_TONE: Record<string, string> = { Yes: 'green', Partial: 'amber', No: 'red' };
const KEYS = ['q', 'from', 'to', 'customerId', 'engineerId', 'rating', 'resolution', 'ticketId', 'state', 'page'];
const stars = (n: number | null) => (n ? '★'.repeat(n) : '—');
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });

export function FeedbackModule() {
  const [sp, setSp] = useSearchParams();
  const [data, setData] = useState<ListResp | null>(null);
  const [sum, setSum] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState(sp.get('q') ?? '');
  const canExport = useCan('Customer Feedback', 'export');
  const canSettings = useCan('Customer Feedback', 'settings');
  const query = KEYS.filter((k) => sp.get(k)).map((k) => `${k}=${encodeURIComponent(sp.get(k)!)}`).join('&');

  useEffect(() => {
    api<ListResp>('GET', `/feedback?${query}`)
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load feedback.'));
    const sq = KEYS.filter((k) => !['page', 'state', 'rating', 'resolution'].includes(k) && sp.get(k)).map((k) => `${k}=${encodeURIComponent(sp.get(k)!)}`).join('&');
    api<Summary>('GET', `/feedback/summary?${sq}`).then(setSum).catch(() => setSum(null));
  }, [query, sp]);

  const set = (k: string, v: string) => {
    const p = new URLSearchParams(sp);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== 'page') p.delete('page');
    setSp(p);
  };
  const linked = ['customerId', 'ticketId'].filter((k) => sp.get(k));
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const resTotal = sum ? sum.resolution.Yes + sum.resolution.Partial + sum.resolution.No : 0;
  const maxDist = sum ? Math.max(1, ...sum.distribution.map((d) => d.n)) : 1;
  const maxMonth = sum ? Math.max(1, ...sum.months.map((m) => m.n)) : 1;

  return (
    <div className="fbm">
      <div className="page-head">
        <div>
          <h1>Customer Feedback</h1>
          <p className="muted">Answers from the feedback links sent after completed work orders.</p>
        </div>
        <PageActions>
        <div className="head-actions">
          {canExport && (
            <a className="btn btn-secondary btn-small" href={`/api/feedback/export.csv?${query}`}>
              <Download size={14} /> Export CSV
            </a>
          )}
          {canSettings && (
            <Link className="btn btn-secondary btn-small" to="/settings/feedback">
              <Settings size={14} /> Settings
            </Link>
          )}
        </div>
        </PageActions>
      </div>

      {sum && (
        <section className="fbm-kpis" aria-label="Summary">
          <div className="fbm-kpi">
            <span>Average rating</span>
            <b>{sum.avgRating === null ? 'N/A' : `${sum.avgRating} ★`}</b>
            <small>{sum.received} answer{sum.received === 1 ? '' : 's'}</small>
          </div>
          <div className="fbm-kpi" title="Work orders that answered ÷ work orders that got a feedback link">
            <span>Response rate</span>
            <b>{sum.responseRate === null ? 'N/A' : `${sum.responseRate}%`}</b>
            <small>
              {sum.received} of {sum.requested} requested
            </small>
          </div>
          <button type="button" className="fbm-kpi" onClick={() => set('state', 'Pending')}>
            <span>Awaiting feedback</span>
            <b>{sum.pending}</b>
            <small>open links</small>
          </button>
          <button type="button" className="fbm-kpi" onClick={() => set('state', 'Expired')}>
            <span>Expired links</span>
            <b>{sum.expired}</b>
            <small>no answer</small>
          </button>
          <button type="button" className="fbm-kpi" onClick={() => set('resolution', 'No')}>
            <span>Said still pending</span>
            <b className={sum.resolution.No ? 'text-error' : ''}>{sum.resolution.No}</b>
            <small>unresolved complaints</small>
          </button>
        </section>
      )}

      {sum && sum.received > 0 && (
        <section className="fbm-charts">
          <div className="d360-chart">
            <div className="d360-chart-head">
              <h3>Rating distribution</h3>
            </div>
            <ul className="d360-rank">
              {sum.distribution.map((d) => (
                <li key={d.rating}>
                  <button type="button" onClick={() => set('rating', String(d.rating))}>
                    <span className="d360-rank-label">{'★'.repeat(d.rating)}</span>
                    <span className="d360-rank-bar">
                      <i style={{ width: `${(d.n / maxDist) * 100}%`, background: '#f2a600' }} />
                    </span>
                    <b>{d.n}</b>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="d360-chart">
            <div className="d360-chart-head">
              <h3>Issue resolved?</h3>
            </div>
            <div className="fbm-split" role="img" aria-label={`Resolved ${sum.resolution.Yes}, partially ${sum.resolution.Partial}, still pending ${sum.resolution.No}`}>
              {(['Yes', 'Partial', 'No'] as const).map((k) =>
                sum.resolution[k] ? <i key={k} className={`res-${k}`} style={{ flexGrow: sum.resolution[k] }} title={`${k}: ${sum.resolution[k]}`} /> : null,
              )}
            </div>
            <ul className="fbm-legend">
              {(['Yes', 'Partial', 'No'] as const).map((k) => (
                <li key={k}>
                  <button type="button" onClick={() => set('resolution', k)}>
                    <i className={`res-${k}`} /> {{ Yes: 'Resolved', Partial: 'Partially', No: 'Still pending' }[k]} <b>{sum.resolution[k]}</b>
                    {resTotal > 0 && <span className="muted"> ({Math.round((sum.resolution[k] / resTotal) * 100)}%)</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="d360-chart">
            <div className="d360-chart-head">
              <h3>Monthly feedback</h3>
              <span className="muted small">answers · average ★</span>
            </div>
            <ul className="d360-rank">
              {sum.months.map((m) => (
                <li key={m.month}>
                  <span>
                    <span className="d360-rank-label">{monthLabel(m.month)}</span>
                    <span className="d360-rank-bar">
                      <i style={{ width: `${(m.n / maxMonth) * 100}%` }} />
                    </span>
                    <b>
                      {m.n} · {m.avg}★
                    </b>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="d360-chart">
            <div className="d360-chart-head">
              <h3>Engineer-wise ratings</h3>
            </div>
            <div className="table-wrap">
              <table className="table compact">
                <thead>
                  <tr>
                    <th>Engineer</th>
                    <th>Answers</th>
                    <th>Avg ★</th>
                    <th>Behaviour</th>
                    <th>Still pending</th>
                  </tr>
                </thead>
                <tbody>
                  {sum.byEngineer.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <button type="button" className="link-btn" onClick={() => set('engineerId', String(e.id))}>
                          {e.name}
                        </button>
                      </td>
                      <td>{e.n}</td>
                      <td>{Number(e.avg).toFixed(1)}</td>
                      <td title="Excellent 5 · Good 4 · Average 3 · Poor 1">{e.behaviour === null ? '—' : Number(e.behaviour).toFixed(1)}</td>
                      <td className={e.unresolved ? 'text-error' : ''}>{e.unresolved}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="d360-chart">
            <div className="d360-chart-head">
              <h3>Customer-wise ratings</h3>
            </div>
            <ul className="d360-rank">
              {sum.byCustomer.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => set('customerId', String(c.id))}>
                    <span className="d360-rank-label">{c.name}</span>
                    <span className="d360-rank-bar">
                      <i style={{ width: `${(Number(c.avg) / 5) * 100}%`, background: '#f2a600' }} />
                    </span>
                    <b>
                      {Number(c.avg).toFixed(1)}★ · {c.n}
                    </b>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <form
        className="list-filters"
        onSubmit={(e) => {
          e.preventDefault();
          set('q', q.trim());
        }}
      >
        <input type="search" placeholder="Search feedback ID, work order, customer, comment" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <label className="sr-only" htmlFor="fb-from">
          Completed from
        </label>
        <input id="fb-from" type="date" value={sp.get('from') ?? ''} onChange={(e) => set('from', e.target.value)} title="Service completed from" />
        <label className="sr-only" htmlFor="fb-to">
          Completed to
        </label>
        <input id="fb-to" type="date" value={sp.get('to') ?? ''} onChange={(e) => set('to', e.target.value)} title="Service completed to" />
        <select value={sp.get('engineerId') ?? ''} onChange={(e) => set('engineerId', e.target.value)} aria-label="Engineer">
          <option value="">All engineers</option>
          {data?.filters.engineers.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </select>
        <select value={sp.get('rating') ?? ''} onChange={(e) => set('rating', e.target.value)} aria-label="Overall rating">
          <option value="">Any rating</option>
          {[5, 4, 3, 2, 1].map((r) => (
            <option key={r} value={r}>
              {'★'.repeat(r)}
            </option>
          ))}
        </select>
        <select value={sp.get('resolution') ?? ''} onChange={(e) => set('resolution', e.target.value)} aria-label="Issue resolved">
          <option value="">Any resolution</option>
          <option value="Yes">Yes, resolved</option>
          <option value="Partial">Partially resolved</option>
          <option value="No">No, still pending</option>
        </select>
        <button type="button" className="link-btn small" onClick={() => (setQ(''), setSp(new URLSearchParams()))}>
          Reset
        </button>
      </form>
      {linked.length > 0 && (
        <div className="filter-chips">
          {linked.map((k) => (
            <span key={k} className="chip">
              {k === 'customerId' ? `Customer${data?.items[0] ? `: ${data.items[0].customerName}` : ''}` : `Work order${data?.items[0] ? `: ${data.items[0].ticketNo}` : ''}`}
              <button type="button" aria-label="Remove filter" onClick={() => set(k, '')}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={!sp.get('state')} className={!sp.get('state') ? 'active' : ''} onClick={() => set('state', '')}>
          All <span className="count">{data?.counts.all ?? 0}</span>
        </button>
        {STATES.map((s) => (
          <button key={s} type="button" role="tab" aria-selected={sp.get('state') === s} className={sp.get('state') === s ? 'active' : ''} onClick={() => set('state', s)}>
            {s === 'Pending' ? 'Awaiting' : s} <span className="count">{data?.counts[s] ?? 0}</span>
          </button>
        ))}
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Feedback ID</th>
              <th>Work Order</th>
              <th>Customer</th>
              <th>Contact</th>
              <th>Engineer</th>
              <th>Completed</th>
              <th>Rating</th>
              <th>Behaviour</th>
              <th>Issue resolved?</th>
              <th>Comments</th>
              <th>Submitted</th>
            </tr>
          </thead>
          <tbody>
            {!data && (
              <tr>
                <td colSpan={11} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {data && !data.items.length && (
              <tr>
                <td colSpan={11} className="empty">
                  No feedback here yet. Links are made when work orders are resolved.
                </td>
              </tr>
            )}
            {data?.items.map((r) => (
              <tr key={r.id}>
                <td className="mono">{r.feedbackNo}</td>
                <td>
                  <Link to={`/tickets/${r.ticketId}#customer-feedback`} className="mono">
                    {r.ticketNo}
                  </Link>
                </td>
                <td>
                  <Link to={`/customers/${r.customerId}/dashboard`}>{r.customerName}</Link>
                </td>
                <td>{r.contactName || '—'}</td>
                <td>{r.engineerName ?? '—'}</td>
                <td>{r.completedAt ? new Date(r.completedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</td>
                <td>{r.overallRating ? <span className="stars">{stars(r.overallRating)}</span> : <span className={`badge badge-${STATE_TONE[r.state] ?? 'grey'}`}>{r.state}</span>}</td>
                <td>{r.behaviour ?? '—'}</td>
                <td>{r.resolution ? <span className={`badge badge-${RES_TONE[r.resolution]}`}>{r.resolutionLabel}</span> : '—'}</td>
                <td className="fbm-comment">{r.comment || '—'}</td>
                <td>
                  {r.submittedAt ? formatDateTime(r.submittedAt) : '—'}
                  {r.source === 'Staff' && <div className="muted small">by phone</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="pager">
          <button type="button" className="btn btn-small btn-secondary" disabled={(data?.page ?? 1) <= 1} onClick={() => set('page', String((data?.page ?? 1) - 1))}>
            ← Previous
          </button>
          <span className="small muted">
            Page {data?.page} of {pages} · {data?.total} records
          </span>
          <button type="button" className="btn btn-small btn-secondary" disabled={(data?.page ?? 1) >= pages} onClick={() => set('page', String((data?.page ?? 1) + 1))}>
            Next →
          </button>
        </div>
      )}
    </div>
  );
}

/** Settings → Customer Feedback: Google Review link, link validity, automatic links. */
export function FeedbackSettings() {
  const [s, setS] = useState<{ googleReviewUrl: string; linkDays: number | string; autoGenerate: boolean } | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const canEdit = useCan('Customer Feedback', 'settings');
  useEffect(() => {
    api<{ googleReviewUrl: string; linkDays: number; autoGenerate: boolean }>('GET', '/settings/feedback').then(setS).catch(() => undefined);
  }, []);
  if (!s) return <p className="loading">Loading…</p>;
  const save = async () => {
    setFields({});
    try {
      setS(await api('PUT', '/settings/feedback', s));
      setMsg({ ok: true, text: 'Saved.' });
    } catch (e) {
      if (e instanceof ApiError) setFields(e.fields);
      setMsg({ ok: false, text: e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Not saved.' });
    }
  };
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Customer Feedback Settings</h1>
          <p className="muted">The feedback link customers get after a work order is completed.</p>
        </div>
      </div>
      <div className="card form" style={{ maxWidth: 640 }}>
        <label className="field">
          <span>Google Review link (shown on every thank-you page)</span>
          <input type="url" value={s.googleReviewUrl} disabled={!canEdit} onChange={(e) => setS({ ...s, googleReviewUrl: e.target.value })} className={fields.googleReviewUrl ? 'invalid' : undefined} />
          {fields.googleReviewUrl && <p className="error">{fields.googleReviewUrl}</p>}
        </label>
        <label className="field" style={{ maxWidth: 260 }}>
          <span>Link valid for (days, 0 = never expires)</span>
          <input type="number" min={0} max={365} value={s.linkDays} disabled={!canEdit} onChange={(e) => setS({ ...s, linkDays: e.target.value })} className={fields.linkDays ? 'invalid' : undefined} />
          {fields.linkDays && <p className="error">{fields.linkDays}</p>}
        </label>
        <label className="check-item">
          <input type="checkbox" checked={s.autoGenerate} disabled={!canEdit} onChange={(e) => setS({ ...s, autoGenerate: e.target.checked })} /> Make the feedback link automatically when a work order is Resolved
        </label>
        <p className="hint small">Nothing is sent automatically: the coordinator opens WhatsApp with the message and presses Send. Cancelled work orders never get a link.</p>
        {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
        {canEdit ? (
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => void save()}>
              Save
            </button>
          </div>
        ) : (
          <p className="hint">Only users with “Manage settings” on Customer Feedback can change these.</p>
        )}
      </div>
    </div>
  );
}
