/**
 * Work order → Customer Feedback: the feedback link (generate / copy / WhatsApp / replace),
 * its status and the customer's answer. Delivery is never claimed: WhatsApp is only "opened".
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Copy, Link2, MessageCircle, RefreshCw } from 'lucide-react';
import { api, ApiError, formatDateTime } from '../../api';

type Req = {
  id: number; feedbackNo: string; status: string; contactName: string; createdAt: string; expiresAt: string | null; expired: boolean;
  openedAt: string | null; whatsappOpenedAt: string | null; submittedAt: string | null; source: string | null;
  overallRating: number | null; behaviour: string | null; resolution: string | null; resolutionLabel: string | null; comment: string;
  revokedAt: string | null; revokedReason: string; engineerName?: string | null; whatsappTo?: string;
};
type Info = {
  eligible: boolean; ticketStatus: string; status: string; current: Req | null; link: string | null; linkMissing: boolean; message: string | null;
  history: Req[]; events: { event: string; detail: string; at: string; by: string | null }[];
  can: { generate: boolean; send: boolean; resend: boolean };
};

const TONE: Record<string, string> = { 'Not Sent': 'grey', 'Link Generated': 'blue', 'WhatsApp Opened': 'amber', Sent: 'amber', Received: 'green' };
const RES_TONE: Record<string, string> = { Yes: 'green', Partial: 'amber', No: 'red' };
const stars = (n: number | null) => (n ? '★'.repeat(n) : '—');

export function FeedbackRequestPanel({ ticketId, onChanged }: { ticketId: number; onChanged?: () => void }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [compose, setCompose] = useState(false);
  const [mobile, setMobile] = useState('');
  const [text, setText] = useState('');
  const [replace, setReplace] = useState(false);
  const [reason, setReason] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [showLog, setShowLog] = useState(false);

  const load = useCallback(async () => {
    try {
      setInfo(await api<Info>('GET', `/tickets/${ticketId}/feedback-request`));
      setError('');
    } catch (e) {
      // No Customer Feedback permission: the section simply isn't shown
      if (e instanceof ApiError && e.status === 403) setInfo(null);
      else setError(e instanceof ApiError ? e.message : 'Could not load the feedback request.');
    }
  }, [ticketId]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<Info | void>, done?: string) => {
    setBusy(true);
    setError('');
    setNote('');
    setFields({});
    try {
      const r = await fn();
      if (r) setInfo(r);
      else await load();
      if (done) setNote(done);
      onChanged?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) setFields(e.fields);
      setError(e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  if (!info) return error ? <div className="alert alert-error">{error}</div> : null;
  const c = info.current;

  const copy = async () => {
    if (!info.link) return;
    try {
      await navigator.clipboard.writeText(info.link);
      setNote('Link copied.');
      void api('POST', `/tickets/${ticketId}/feedback-request/copied`).catch(() => undefined);
    } catch {
      window.prompt('Copy the feedback link:', info.link);
    }
  };
  const openWa = () =>
    run(async () => {
      // Open the tab first (phones block pop-ups opened after a wait)
      const w = window.open('', '_blank');
      try {
        const r = await api<{ url: string }>('POST', `/tickets/${ticketId}/feedback-request/whatsapp`, { mobile, message: text });
        if (w) w.location.href = r.url;
        else window.location.href = r.url;
        setCompose(false);
      } catch (e) {
        w?.close();
        throw e;
      }
    }, 'WhatsApp opened with the message. Press Send in WhatsApp — delivery is not confirmed here.');

  return (
    <div className="fbr">
      <div className="fbr-head">
        <span className={`badge badge-${TONE[info.status] ?? 'grey'}`}>{info.status}</span>
        {c && <span className="mono small">{c.feedbackNo}</span>}
        {c?.expired && <span className="badge badge-red">Link expired</span>}
        {c && !c.submittedAt && c.openedAt && <span className="small muted">Opened by the customer {formatDateTime(c.openedAt)}</span>}
      </div>

      {!info.eligible && !c && <p className="hint">The feedback link is made when the work order is Resolved.</p>}
      {c?.submittedAt && c.source === 'Staff' && <p className="muted small">Feedback was taken by phone and entered by staff ({formatDateTime(c.submittedAt)}); details below.</p>}

      {c && !c.submittedAt && (
        <dl className="kv fbr-kv">
          <dt>Contact</dt>
          <dd>{c.contactName || '—'}</dd>
          <dt>WhatsApp</dt>
          <dd>{c.whatsappTo || '—'}</dd>
          <dt>Engineer</dt>
          <dd>{c.engineerName || '—'}</dd>
          <dt>Link made</dt>
          <dd>
            {formatDateTime(c.createdAt)}
            {c.expiresAt && <span className="muted"> · valid till {formatDateTime(c.expiresAt)}</span>}
          </dd>
          {c.whatsappOpenedAt && (
            <>
              <dt>WhatsApp</dt>
              <dd>Opened {formatDateTime(c.whatsappOpenedAt)} (delivery not confirmed)</dd>
            </>
          )}
        </dl>
      )}

      {info.link && (
        <div className="fbr-link">
          <Link2 size={14} aria-hidden />
          <input type="text" readOnly value={info.link} aria-label="Feedback link" onFocus={(e) => e.target.select()} />
          <button type="button" className="btn btn-small btn-secondary" onClick={() => void copy()}>
            <Copy size={14} /> Copy
          </button>
        </div>
      )}
      {info.linkMissing && <p className="hint">This link was sent before the new portal; it still works for the customer but cannot be shown again. Replace it to get a link you can copy.</p>}

      {c?.submittedAt && c.source !== 'Staff' && (
        <div className="fbr-answer">
          <div className="fbr-row">
            <span>Overall rating</span>
            <b className="stars" aria-label={`${c.overallRating} of 5`}>
              {stars(c.overallRating)}
            </b>
          </div>
          {c.behaviour && (
            <div className="fbr-row">
              <span>Engineer behaviour{c.engineerName ? ` · ${c.engineerName}` : ''}</span>
              <b>{c.behaviour}</b>
            </div>
          )}
          {c.resolution && (
            <div className="fbr-row">
              <span>Issue resolved?</span>
              <span className={`badge badge-${RES_TONE[c.resolution]}`}>{c.resolutionLabel}</span>
            </div>
          )}
          {c.comment && <p className="fb-comment">“{c.comment}”</p>}
          <p className="muted small">
            {c.source === 'Staff' ? 'Taken by phone and entered by staff' : `From the feedback link${c.contactName ? ` (${c.contactName})` : ''}`} · {formatDateTime(c.submittedAt)}
          </p>
        </div>
      )}

      <div className="fbr-actions">
        {info.can.generate && (
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(() => api<Info>('POST', `/tickets/${ticketId}/feedback-request`), 'Feedback link generated.')}>
            Generate Feedback Link
          </button>
        )}
        {info.can.send && !compose && (
          <button
            type="button"
            className="btn btn-small btn-whatsapp"
            disabled={busy}
            onClick={() => {
              setMobile(c?.whatsappTo && !c.whatsappTo.includes('•') ? c.whatsappTo : '');
              setText(info.message ?? '');
              setCompose(true);
            }}
          >
            <MessageCircle size={14} /> {c?.whatsappOpenedAt ? 'Resend via WhatsApp' : 'Send Feedback via WhatsApp'}
          </button>
        )}
        {info.can.resend && !replace && (
          <button type="button" className="btn btn-small btn-secondary" disabled={busy} onClick={() => setReplace(true)} title="Make a new link; the old one stops working">
            <RefreshCw size={14} /> New link
          </button>
        )}
        {(c?.submittedAt || info.history.some((h) => h.submittedAt)) && (
          <Link to={`/feedback?ticketId=${ticketId}`} className="btn btn-small btn-secondary">
            View in Customer Feedback
          </Link>
        )}
      </div>

      {compose && (
        <div className="fbr-compose">
          <label className="field">
            <span>WhatsApp number</span>
            <input type="tel" inputMode="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="10-digit mobile" className={fields.mobile ? 'invalid' : undefined} />
            {fields.mobile && <p className="error">{fields.mobile}</p>}
          </label>
          <label className="field">
            <span>Message (you can edit it; the link is always included)</span>
            <textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="form-actions">
            <button type="button" className="btn btn-small btn-whatsapp" disabled={busy} onClick={() => void openWa()}>
              Open WhatsApp
            </button>
            <button type="button" className="link-btn" onClick={() => setCompose(false)}>
              Cancel
            </button>
          </div>
          <p className="hint">WhatsApp opens with this message. The status shows "WhatsApp Opened" — we can't confirm it was sent or delivered.</p>
        </div>
      )}

      {replace && (
        <form
          className="fbr-compose"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await api<Info>('POST', `/tickets/${ticketId}/feedback-request/replace`, { reason });
              setReplace(false);
              setReason('');
              return r;
            }, 'New link made. The old link no longer works.');
          }}
        >
          <label className="field">
            <span>Why a new link?</span>
            <input type="text" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Link expired / sent to the wrong number" className={fields.reason ? 'invalid' : undefined} />
            {fields.reason && <p className="error">{fields.reason}</p>}
          </label>
          <div className="form-actions">
            <button type="submit" className="btn btn-small" disabled={busy}>
              Make new link
            </button>
            <button type="button" className="link-btn" onClick={() => setReplace(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {note && <div className="alert alert-success">{note}</div>}
      {error && !Object.keys(fields).length && <div className="alert alert-error">{error}</div>}

      {(info.history.length > 0 || info.events.length > 0) && (
        <button type="button" className="link-btn small" onClick={() => setShowLog((x) => !x)} aria-expanded={showLog}>
          {showLog ? 'Hide history' : `History (${info.events.length} event${info.events.length === 1 ? '' : 's'}${info.history.length ? `, ${info.history.length} earlier request${info.history.length > 1 ? 's' : ''}` : ''})`}
        </button>
      )}
      {showLog && (
        <div className="fbr-log">
          {info.history.map((h) => (
            <div key={h.id} className="fbr-old">
              <span className="mono">{h.feedbackNo}</span> · {h.submittedAt ? `Received ${formatDateTime(h.submittedAt)} · ${stars(h.overallRating)}${h.resolutionLabel ? ` · ${h.resolutionLabel}` : ''}` : `Replaced ${h.revokedAt ? formatDateTime(h.revokedAt) : ''}${h.revokedReason ? ` – ${h.revokedReason}` : ''}`}
            </div>
          ))}
          <ol>
            {info.events.map((e, i) => (
              <li key={i}>
                <b>{e.event}</b> · {formatDateTime(e.at)}
                {e.by && ` · ${e.by}`}
                {e.detail && <span className="muted"> – {e.detail}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
