/**
 * Send a ticket message on WhatsApp: choose the message (ticket logged / status update /
 * feedback link), the number (the one used on the ticket, another contact, or any number),
 * edit the text, then open WhatsApp. The send is written on the ticket's timeline.
 */
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api';

type Kind = 'created' | 'update' | 'feedback';
type Info = {
  ticketNo: string;
  status: string;
  numbers: { label: string; name: string; mobile: string }[];
  templates: { kind: Kind; label: string; message: string }[];
  defaultKind: Kind;
  feedbackUrl: string | null;
  feedbackDone: boolean;
};
const OTHER = 'other';
const tenDigits = (v: string) => {
  let d = v.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
};

export function WhatsAppSend({ ticketId, kind, intro, onClose, onSent }: { ticketId: number; kind?: Kind; intro?: string; onClose: () => void; onSent?: () => void }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  const [chosenKind, setChosenKind] = useState<Kind | null>(kind ?? null);
  const [pick, setPick] = useState('');
  const [other, setOther] = useState({ mobile: '', name: '' });
  const [text, setText] = useState('');
  const [edited, setEdited] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api<Info>('GET', `/tickets/${ticketId}/whatsapp`)
      .then((i) => {
        setInfo(i);
        setChosenKind((k) => (k && i.templates.some((t) => t.kind === k) ? k : i.defaultKind));
        setPick(i.numbers[0]?.mobile ?? OTHER);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.'));
  }, [ticketId]);

  const person = pick === OTHER ? { mobile: tenDigits(other.mobile), name: other.name.trim() } : info?.numbers.find((n) => n.mobile === pick) ?? { mobile: '', name: '' };
  const template = info?.templates.find((t) => t.kind === chosenKind);
  // Message follows the chosen type and person until it is edited by hand
  const built = useMemo(() => (template ? template.message.replace(' {name},', person.name ? ` ${person.name.split(' ')[0]},` : ',').replace('{name}', person.name) : ''), [template, person.name]);
  useEffect(() => {
    if (!edited) setText(built);
  }, [built, edited]);

  const href = person.mobile ? `https://wa.me/91${person.mobile}?text=${encodeURIComponent(text)}` : '';
  const sent = () => {
    // Written on the timeline; WhatsApp itself opens from the link
    void api('POST', `/tickets/${ticketId}/whatsapp`, { kind: edited ? 'custom' : chosenKind, mobile: person.mobile, name: person.name })
      .then(() => onSent?.())
      .catch(() => undefined);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this message:', text);
    }
  };

  return (
    <div className="qa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="qa-box card wa-box" role="dialog" aria-modal="true" aria-label="Send on WhatsApp">
        <div className="wa-head">
          <span className="wa-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20">
              <path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.1 5.1 0 0 0 1.1 2.7 11.7 11.7 0 0 0 4.5 4c1.7.7 2.3.8 3.2.7a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3Z" />
            </svg>
          </span>
          <h2 className="section-title">Send on WhatsApp{info ? ` · ${info.ticketNo}` : ''}</h2>
        </div>
        {intro && <p className="hint">{intro}</p>}
        {error && <div className="alert alert-error">{error}</div>}
        {!info && !error && <p className="muted">Loading…</p>}
        {info && (
          <>
            <div className="field">
              <label>Message</label>
              <div className="chips">
                {info.templates.map((t) => (
                  <button type="button" key={t.kind} className={`chip${chosenKind === t.kind ? ' on' : ''}`} onClick={() => (setChosenKind(t.kind), setEdited(false))}>
                    {t.label}
                  </button>
                ))}
              </div>
              {info.feedbackDone && <p className="hint">Feedback already received for this work order.</p>}
              {!info.feedbackUrl && !info.feedbackDone && <p className="hint">The feedback link appears once the work order is Resolved.</p>}
            </div>
            <div className="field">
              <label htmlFor="wa-number">Send to</label>
              <select id="wa-number" value={pick} onChange={(e) => setPick(e.target.value)}>
                {info.numbers.map((n) => (
                  <option key={n.mobile} value={n.mobile}>
                    {n.name ? `${n.name} · ` : ''}
                    {n.mobile} — {n.label}
                  </option>
                ))}
                <option value={OTHER}>Another number…</option>
              </select>
            </div>
            {pick === OTHER && (
              <div className="field-row">
                <div className="field">
                  <label htmlFor="wa-other">Mobile number</label>
                  <input id="wa-other" type="tel" inputMode="tel" placeholder="10-digit mobile" value={other.mobile} autoFocus onChange={(e) => setOther({ ...other, mobile: e.target.value })} className={other.mobile && !tenDigits(other.mobile) ? 'invalid' : undefined} />
                  {other.mobile && !tenDigits(other.mobile) && <p className="error">Enter a 10-digit mobile number.</p>}
                </div>
                <div className="field">
                  <label htmlFor="wa-other-name">Name (optional)</label>
                  <input id="wa-other-name" type="text" maxLength={140} value={other.name} onChange={(e) => setOther({ ...other, name: e.target.value })} />
                </div>
              </div>
            )}
            <div className="field">
              <label htmlFor="wa-text">Text (you can change it)</label>
              <textarea id="wa-text" rows={8} value={text} onChange={(e) => (setText(e.target.value), setEdited(true))} />
              {edited && (
                <button type="button" className="link-btn small" onClick={() => setEdited(false)}>
                  Reset text
                </button>
              )}
            </div>
            <div className="actions">
              <a className={`btn btn-whatsapp${href ? '' : ' disabled'}`} href={href || undefined} target="_blank" rel="noreferrer" onClick={sent} aria-disabled={!href}>
                Open WhatsApp
              </a>
              <button type="button" className="btn btn-secondary" onClick={() => void copy()}>
                {copied ? 'Copied ✓' : 'Copy text'}
              </button>
              <button type="button" className="link-btn" onClick={onClose}>
                Close
              </button>
            </div>
            <p className="hint">Opens WhatsApp (phone app or WhatsApp Web) with this text ready — press Send there. It is noted on the work order timeline.</p>
          </>
        )}
      </div>
    </div>
  );
}
