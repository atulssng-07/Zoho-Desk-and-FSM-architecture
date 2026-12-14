/**
 * WhatsApp / Email / Call icons for a customer (page header and each contact row).
 * Shown only if Role Permissions → Communication allows it for the user.
 *  - WhatsApp: pick the person (or any number), write the text, open WhatsApp
 *  - Call: opens the phone dialer with the number (tel:)
 *  - Email: the email box (sent from our server)
 * Each use is kept in the customer's communication history.
 */
import { useState } from 'react';
import { api, type Contact } from '../api';
import { useCan } from '../App';
import { EmailComposer } from './EmailComposer';

const ten = (v: string) => {
  let d = (v ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
};
const OTHER = -1;

export const WaIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.1 5.1 0 0 0 1.1 2.7 11.7 11.7 0 0 0 4.5 4c1.7.7 2.3.8 3.2.7a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3Z" />
  </svg>
);
export const MailIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="m3 7 9 6 9-6" />
  </svg>
);
export const PhoneIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z" />
  </svg>
);

type Mode = { kind: 'whatsapp' | 'call'; contactId?: number } | { kind: 'email'; to?: string[] } | null;

/** Dialog to WhatsApp or call one of the customer's contacts (or another number). */
function ReachDialog({ kind, customerId, customerName, contacts, contactId, onClose, onDone }: { kind: 'whatsapp' | 'call'; customerId: number; customerName: string; contacts: Contact[]; contactId?: number; onClose: () => void; onDone?: (msg: string) => void }) {
  const numberOf = (c: Contact) => (kind === 'whatsapp' ? ten(c.whatsapp) || ten(c.mobile) : ten(c.mobile) || ten(c.whatsapp));
  const people = contacts.filter((c) => numberOf(c));
  const first = contactId && people.some((c) => c.id === contactId) ? contactId : people.find((c) => c.isPrimary)?.id ?? people[0]?.id ?? OTHER;
  const [pick, setPick] = useState<number>(first);
  const [other, setOther] = useState('');
  const person = people.find((c) => c.id === pick);
  const mobile = pick === OTHER ? ten(other) : person ? numberOf(person) : '';
  const firstName = person?.contactName.split(' ')[0] ?? '';
  const [text, setText] = useState(`Namaste${firstName ? ` ${firstName}` : ''},\n\n\n– Team Dreamzcraft`);
  const [edited, setEdited] = useState(false);
  const greeting = (name: string) => `Namaste${name ? ` ${name.split(' ')[0]}` : ''},\n\n\n– Team Dreamzcraft`;
  const choose = (id: number) => {
    setPick(id);
    if (!edited) setText(greeting(people.find((c) => c.id === id)?.contactName ?? ''));
  };
  const log = () => {
    void api('POST', `/customers/${customerId}/contact-log`, { channel: kind === 'whatsapp' ? 'WhatsApp' : 'Call', mobile, contactId: person && pick !== OTHER ? person.id : null, message: kind === 'whatsapp' ? text : '' })
      .then(() => onDone?.(kind === 'whatsapp' ? `WhatsApp opened for ${person?.contactName ?? mobile}.` : `Calling ${person?.contactName ?? mobile}…`))
      .catch(() => undefined);
  };
  const href = mobile ? (kind === 'whatsapp' ? `https://wa.me/91${mobile}?text=${encodeURIComponent(text)}` : `tel:+91${mobile}`) : '';

  return (
    <div className="qa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="qa-box card" role="dialog" aria-modal="true" aria-label={kind === 'whatsapp' ? 'WhatsApp' : 'Call'}>
        <div className="wa-head">
          <span className={kind === 'whatsapp' ? 'wa-logo' : 'call-logo'}>{kind === 'whatsapp' ? <WaIcon /> : <PhoneIcon />}</span>
          <h2 className="section-title">
            {kind === 'whatsapp' ? 'WhatsApp' : 'Call'} · {customerName}
          </h2>
        </div>
        <div className="field">
          <label htmlFor="reach-who">{kind === 'whatsapp' ? 'Send to' : 'Call'}</label>
          <select id="reach-who" value={pick} onChange={(e) => choose(Number(e.target.value))} autoFocus>
            {people.map((c) => (
              <option key={c.id} value={c.id}>
                {c.contactName}
                {c.designation ? ` (${c.designation})` : ''} · {numberOf(c)}
                {c.isPrimary ? ' ★' : ''}
              </option>
            ))}
            <option value={OTHER}>Another number…</option>
          </select>
        </div>
        {pick === OTHER && (
          <div className="field">
            <label htmlFor="reach-other">Mobile number</label>
            <input id="reach-other" type="tel" inputMode="tel" placeholder="10-digit mobile" value={other} onChange={(e) => setOther(e.target.value)} autoFocus className={other && !ten(other) ? 'invalid' : undefined} />
            {other && !ten(other) && <p className="error">Enter a 10-digit mobile number.</p>}
          </div>
        )}
        {kind === 'whatsapp' && (
          <div className="field">
            <label htmlFor="reach-text">Message</label>
            <textarea id="reach-text" rows={5} value={text} onChange={(e) => (setText(e.target.value), setEdited(true))} />
          </div>
        )}
        <div className="actions">
          <a className={`btn ${kind === 'whatsapp' ? 'btn-whatsapp' : ''}${href ? '' : ' disabled'}`} href={href || undefined} target={kind === 'whatsapp' ? '_blank' : undefined} rel="noreferrer" onClick={() => (log(), kind === 'call' && setTimeout(onClose, 300))}>
            {kind === 'whatsapp' ? 'Open WhatsApp' : `Call ${mobile ? `+91 ${mobile.slice(0, 5)} ${mobile.slice(5)}` : ''}`}
          </a>
          <button type="button" className="link-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="hint">{kind === 'whatsapp' ? 'Opens WhatsApp with the text ready — press Send there.' : 'On a phone this opens the dialer. On a computer it opens your calling app (if any).'} It is noted in the customer's communication history.</p>
      </div>
    </div>
  );
}

/** Icon buttons. `contact` = icons for one contact row; otherwise the whole customer. */
export function ContactActions({ customerId, customerName, contacts, contact, ticketId, onDone, size = 'md' }: { customerId: number; customerName: string; contacts: Contact[]; contact?: Contact; ticketId?: number; onDone?: (msg: string) => void; size?: 'sm' | 'md' }) {
  const canWa = useCan('Communication', 'whatsapp');
  const canMail = useCan('Communication', 'email');
  const canCall = useCan('Communication', 'call');
  const [mode, setMode] = useState<Mode>(null);
  if (!canWa && !canMail && !canCall) return null;
  const hasWa = contact ? !!(ten(contact.whatsapp) || ten(contact.mobile)) : true;
  const hasMobile = contact ? !!(ten(contact.mobile) || ten(contact.whatsapp)) : true;
  const hasMail = contact ? !!contact.email : true;
  return (
    <span className={`contact-actions ca-${size}`}>
      {canWa && (
        <button type="button" className="ca-btn ca-wa" title={contact ? `WhatsApp ${contact.contactName}` : 'WhatsApp'} aria-label={contact ? `WhatsApp ${contact.contactName}` : 'WhatsApp'} disabled={!hasWa} onClick={() => setMode({ kind: 'whatsapp', contactId: contact?.id })}>
          <WaIcon />
          {size === 'md' && <span>WhatsApp</span>}
        </button>
      )}
      {canMail && (
        <button type="button" className="ca-btn ca-mail" title={contact ? (hasMail ? `Email ${contact.email}` : 'No email address') : 'Email'} aria-label={contact ? `Email ${contact.contactName}` : 'Email'} disabled={!hasMail} onClick={() => setMode({ kind: 'email', to: contact ? [contact.email.toLowerCase()] : undefined })}>
          <MailIcon />
          {size === 'md' && <span>Email</span>}
        </button>
      )}
      {canCall && (
        <button type="button" className="ca-btn ca-call" title={contact ? `Call ${contact.contactName}` : 'Call'} aria-label={contact ? `Call ${contact.contactName}` : 'Call'} disabled={!hasMobile} onClick={() => setMode({ kind: 'call', contactId: contact?.id })}>
          <PhoneIcon />
          {size === 'md' && <span>Call</span>}
        </button>
      )}
      {mode && mode.kind !== 'email' && <ReachDialog kind={mode.kind} customerId={customerId} customerName={customerName} contacts={contacts} contactId={mode.contactId} onClose={() => setMode(null)} onDone={onDone} />}
      {mode?.kind === 'email' && <EmailComposer customerId={customerId} to={mode.to} ticketId={ticketId} onClose={() => setMode(null)} onSent={onDone} />}
    </span>
  );
}
