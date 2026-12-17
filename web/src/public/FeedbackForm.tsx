/** Customer link: rate the service, the overall experience and each engineer (once). */
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { api, ApiError } from '../api';

type Info = {
  status: 'open' | 'done' | 'not-ready';
  ticketNo: string;
  subject: string;
  customerName: string;
  siteName: string;
  city: string;
  engineers: { id: number; name: string; designation: string }[];
  labels: string[];
};

function Stars({ label, hint, value, onChange, error }: { label: string; hint?: string; value: number; onChange: (n: number) => void; error?: string }) {
  return (
    <div className="pf-q">
      <div className="pf-label">{label}</div>
      {hint && <div className="muted small">{hint}</div>}
      <div className="pf-stars" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button type="button" key={n} role="radio" aria-checked={value === n} aria-label={`${n} of 5`} className={n <= value ? 'on' : ''} onClick={() => onChange(n)}>
            ★
          </button>
        ))}
      </div>
      <div className="pf-word">{value ? ['Very poor', 'Poor', 'OK', 'Good', 'Excellent'][value - 1] : ' '}</div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

export function FeedbackForm() {
  const { token = '' } = useParams();
  const [info, setInfo] = useState<Info | null>(null);
  const [loadError, setLoadError] = useState('');
  const [service, setService] = useState(0);
  const [experience, setExperience] = useState(0);
  const [eng, setEng] = useState<Record<number, number>>({});
  const [comment, setComment] = useState('');
  const [name, setName] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    api<Info>('GET', `/public/feedback/${token}`)
      .then(setInfo)
      .catch((err) => setLoadError(err instanceof ApiError && err.status === 404 ? 'This link is not valid. Please ask Dreamzcraft for a new one.' : 'Could not open the link. Check the internet and try again.'));
  }, [token]);

  const send = async () => {
    const f: Record<string, string> = {};
    if (!service) f.serviceRating = 'Please choose a rating.';
    if (!experience) f.experienceRating = 'Please choose a rating.';
    setFields(f);
    if (Object.keys(f).length) return;
    setSending(true);
    setError('');
    try {
      await api('POST', `/public/feedback/${token}`, {
        serviceRating: service,
        experienceRating: experience,
        engineers: Object.entries(eng).map(([engineerId, rating]) => ({ engineerId: Number(engineerId), rating })),
        comment,
        name,
      });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fields).length) setFields(err.fields);
      else setError(err instanceof ApiError ? err.message : 'Could not send. Check the internet and try again.');
    } finally {
      setSending(false);
    }
  };

  if (loadError) return <div className="public-card center">{loadError}</div>;
  if (!info) return <p className="muted">Loading…</p>;
  if (done || info.status === 'done')
    return (
      <div className="public-card center">
        <div className="pf-thanks" aria-hidden="true">🙏</div>
        <h1>Thank you!</h1>
        <p>{done ? 'Your feedback has been received. It helps us serve you better.' : 'Feedback for this work order was already received.'}</p>
        <p className="muted small">Work Order {info.ticketNo}</p>
      </div>
    );
  if (info.status === 'not-ready')
    return (
      <div className="public-card center">
        <h1>Work in progress</h1>
        <p>Work Order {info.ticketNo} is not finished yet. Please use this link once the work is done.</p>
      </div>
    );

  return (
    <div className="public-card">
      <p className="muted small">
        Work Order {info.ticketNo} · {info.customerName}
        {info.siteName ? ` · ${info.siteName}` : ''}
      </p>
      <h1>How did we do?</h1>
      <p className="muted">{info.subject}</p>

      <Stars label="Service" hint="Was the problem fixed properly?" value={service} onChange={setService} error={fields.serviceRating} />
      <Stars label="Overall experience" hint="Response, communication, timeliness" value={experience} onChange={setExperience} error={fields.experienceRating} />
      {info.engineers.length > 0 && (
        <div className="pf-group">
          <div className="pf-label">Our engineer{info.engineers.length > 1 ? 's' : ''}</div>
          {info.engineers.map((e) => (
            <Stars key={e.id} label={e.name} hint={e.designation} value={eng[e.id] ?? 0} onChange={(n) => setEng({ ...eng, [e.id]: n })} error={fields[`engineer.${e.id}`]} />
          ))}
        </div>
      )}
      <div className="field">
        <label htmlFor="pf-comment">Anything to tell us? (optional)</label>
        <textarea id="pf-comment" rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="pf-name">Your name (optional)</label>
        <input id="pf-name" type="text" maxLength={140} value={name} onChange={(e) => setName(e.target.value)} />
        {fields.name && <p className="error">{fields.name}</p>}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <button type="button" className="btn btn-block" disabled={sending} onClick={() => void send()}>
        {sending ? 'Sending…' : 'Send feedback'}
      </button>
    </div>
  );
}
