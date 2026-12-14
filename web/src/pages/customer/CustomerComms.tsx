/** Customer → Communication: every email, WhatsApp and call, newest first. */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, formatDateTime } from '../../api';
import { useCustomer } from './CustomerLayout';
import { MailIcon, PhoneIcon, WaIcon } from '../../components/ContactActions';

type Row = {
  id: number;
  channel: 'Email' | 'WhatsApp' | 'Call';
  toAddress: string;
  cc: string[];
  fromAddress: string;
  subject: string;
  body: string;
  files: { name: string; size: number }[];
  status: string;
  error: string;
  createdAt: string;
  ticketId: number | null;
  ticketNo: string | null;
  contactName: string | null;
  userName: string | null;
};
const ICON = { Email: <MailIcon />, WhatsApp: <WaIcon />, Call: <PhoneIcon /> };

export function CustomerComms() {
  const { data } = useCustomer();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [channel, setChannel] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      api<Row[]>('GET', `/customers/${data.customer.id}/communications${channel ? `?channel=${channel}` : ''}`)
        .then(setRows)
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.')),
    [data.customer.id, channel],
  );
  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener('hdp:changed', again);
    return () => window.removeEventListener('hdp:changed', again);
  }, [load]);

  return (
    <section className="card">
      <div className="section-head">
        <h2 className="section-title">Communication history</h2>
        <div className="chips">
          {['', 'Email', 'WhatsApp', 'Call'].map((c) => (
            <button type="button" key={c || 'all'} className={`chip${channel === c ? ' on' : ''}`} onClick={() => setChannel(c)}>
              {c || 'All'}
            </button>
          ))}
        </div>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows?.length === 0 && <p className="muted">Nothing yet. Use the WhatsApp, Email and Call buttons at the top.</p>}
      <ul className="comm-list">
        {rows?.map((r) => (
          <li key={r.id} className={`comm-item comm-${r.channel.toLowerCase()}`}>
            <span className="comm-icon" aria-hidden="true">
              {ICON[r.channel]}
            </span>
            <div className="comm-main">
              <div className="comm-line">
                <b>{r.channel === 'Email' ? r.subject || '(no subject)' : r.channel === 'Call' ? 'Call' : 'WhatsApp'}</b>
                {r.status === 'Failed' && <span className="badge badge-red">Failed</span>}
                {r.ticketNo && (
                  <Link to={`/tickets/${r.ticketId}`} className="mono small">
                    {r.ticketNo}
                  </Link>
                )}
              </div>
              <div className="muted small">
                To {r.contactName ? `${r.contactName} · ` : ''}
                {r.toAddress}
                {r.cc.length ? ` · CC ${r.cc.join(', ')}` : ''}
                {r.files.length ? ` · 📎 ${r.files.map((f) => f.name).join(', ')}` : ''}
              </div>
              {r.status === 'Failed' && <div className="error small">{r.error}</div>}
              {r.body && r.channel !== 'Email' && <div className="comm-text">{r.body}</div>}
              {r.channel === 'Email' && r.body && (
                <>
                  <button type="button" className="link-btn small" onClick={() => setOpen(open === r.id ? null : r.id)}>
                    {open === r.id ? 'Hide message' : 'Show message'}
                  </button>
                  {/* Cleaned on the server before saving */}
                  {open === r.id && <div className="comm-mail" dangerouslySetInnerHTML={{ __html: r.body }} />}
                </>
              )}
            </div>
            <div className="comm-when small muted">
              {formatDateTime(r.createdAt)}
              <br />
              {r.userName}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
