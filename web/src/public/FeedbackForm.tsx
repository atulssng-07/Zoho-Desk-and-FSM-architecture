/**
 * Customer Feedback Portal (/feedback/<token>; old /f/<token> links too). No login.
 * Four questions, then a thank-you page with the Google Review button — shown whatever the rating.
 */
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { api, ApiError } from '../api';
import { useBranding } from '../branding';

type Info = {
  state: 'open' | 'done' | 'expired' | 'replaced' | 'not-ready';
  company: string;
  ticketNo: string;
  customerName: string;
  contactName: string;
  engineerName: string;
  completedOn: string | null;
  submittedAt: string | null;
  googleReviewUrl: string;
};

const STAR_WORDS = ['Poor', 'Below Expectations', 'Average', 'Good', 'Excellent'];
const BEHAVIOUR = ['Excellent', 'Good', 'Average', 'Poor'];
const RESOLUTION: [string, string][] = [
  ['Yes', 'Yes, completely resolved'],
  ['Partial', 'Partially resolved'],
  ['No', 'No, still pending'],
];
const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

function Header({ company }: { company: string }) {
  const { branding } = useBranding();
  return (
    <header className="fbp-head">
      {branding.logo ? <img src={branding.logo} alt={company} className="fbp-logo" /> : null}
      <div className="fbp-company">{(company || branding.companyName).toUpperCase()}</div>
    </header>
  );
}

function GoogleReview({ url }: { url: string }) {
  return (
    <section className="fbp-google">
      <h2>Help Others Discover Dreamzcraft!</h2>
      <p>If you had a good experience with our service, we would appreciate it if you could share your experience on Google.</p>
      <a href={url} target="_blank" rel="noopener noreferrer" className="fbp-google-btn">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z" />
          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
          <path fill="#FBBC05" d="M5.84 14.1A6.6 6.6 0 0 1 5.5 12c0-.73.13-1.43.34-2.1V7.06H2.18A11 11 0 0 0 1 12c0 1.77.43 3.45 1.18 4.94l3.66-2.84z" />
          <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z" />
        </svg>
        Write a Google Review
      </a>
    </section>
  );
}

function ThankYou({ info, ticketNo }: { info: Info; ticketNo: string }) {
  return (
    <>
      <section className="fbp-card fbp-thanks">
        <div className="fbp-tick" aria-hidden>
          <svg viewBox="0 0 52 52" width="64" height="64">
            <circle cx="26" cy="26" r="25" fill="#e7f6ee" />
            <path d="M15 27l7 7 15-16" fill="none" stroke="#1f8f55" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h1>Thank You for Your Valuable Feedback!</h1>
        <p>Thank you for taking the time to share your experience with {info.company.replace(/\.+$/, '')}.</p>
        <p>Your feedback is important to us. It helps our team improve service quality and deliver a better customer experience.</p>
        <div className="fbp-ref">
          Feedback received for Work Order <b className="fbp-nowrap">{ticketNo}</b>
        </div>
      </section>
      <GoogleReview url={info.googleReviewUrl} />
    </>
  );
}

export function FeedbackForm() {
  const { token = '' } = useParams();
  const [info, setInfo] = useState<Info | null>(null);
  const [loadError, setLoadError] = useState('');
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [behaviour, setBehaviour] = useState('');
  const [resolution, setResolution] = useState('');
  const [comment, setComment] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<{ ticketNo: string } | null>(null);

  useEffect(() => {
    document.title = 'Customer Service Feedback';
    api<Info>('GET', `/public/feedback/${token}`)
      .then(setInfo)
      .catch((err) => setLoadError(err instanceof ApiError && err.status === 404 ? 'This feedback link is not valid. Please check the link we sent you.' : 'Could not open the page. Please check your internet connection and try again.'));
  }, [token]);

  const send = async () => {
    const f: Record<string, string> = {};
    if (!rating) f.overallRating = 'Please choose a star rating.';
    if (!resolution) f.resolution = 'Please tell us whether your issue was resolved.';
    setFields(f);
    setError('');
    if (Object.keys(f).length) {
      document.getElementById(f.overallRating ? 'q-rating' : 'q-resolution')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setSending(true);
    try {
      const r = await api<{ ticketNo: string }>('POST', `/public/feedback/${token}`, { overallRating: rating, behaviour: behaviour || null, resolution, comment });
      setDone({ ticketNo: r.ticketNo });
      window.scrollTo({ top: 0 });
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) setFields(err.fields);
      else if (err instanceof ApiError && err.status === 409 && /already received/i.test(err.message)) setDone({ ticketNo: info?.ticketNo ?? '' });
      else setError(err instanceof ApiError ? err.message : 'Could not send. Please check your internet connection and try again.');
    } finally {
      setSending(false);
    }
  };

  if (loadError)
    return (
      <div className="fbp">
        <Header company="" />
        <section className="fbp-card fbp-center">
          <h1>Link not valid</h1>
          <p className="fbp-muted">{loadError}</p>
        </section>
      </div>
    );
  if (!info)
    return (
      <div className="fbp">
        <p className="fbp-loading">Loading…</p>
      </div>
    );
  if (done || info.state === 'done')
    return (
      <div className="fbp">
        <Header company={info.company} />
        <ThankYou info={info} ticketNo={done?.ticketNo || info.ticketNo} />
      </div>
    );
  if (info.state !== 'open') {
    const text = {
      expired: 'This feedback link has expired. Please contact us and we will send you a new link.',
      replaced: 'This feedback link was replaced by a newer one. Please use the latest link we sent you.',
      'not-ready': 'The work on this request is not finished yet. Please use the link once the work is done.',
    }[info.state];
    return (
      <div className="fbp">
        <Header company={info.company} />
        <section className="fbp-card fbp-center">
          <h1>Customer Service Feedback</h1>
          <p className="fbp-muted">{text}</p>
          <div className="fbp-ref">Work Order {info.ticketNo}</div>
        </section>
        <GoogleReview url={info.googleReviewUrl} />
      </div>
    );
  }

  const shown = hover || rating;
  return (
    <div className="fbp">
      <Header company={info.company} />
      <section className="fbp-intro">
        <h1>Customer Service Feedback</h1>
        <p>Thank you for choosing Dreamzcraft. Your feedback helps us improve our service quality.</p>
      </section>

      <section className="fbp-card fbp-facts" aria-label="Service details">
        <dl>
          <dt>Customer</dt>
          <dd>{info.customerName}</dd>
          {info.contactName && (
            <>
              <dt>Contact Person</dt>
              <dd>{info.contactName}</dd>
            </>
          )}
          <dt>Work Order</dt>
          <dd className="fbp-mono">{info.ticketNo}</dd>
          {info.engineerName && (
            <>
              <dt>Service Engineer</dt>
              <dd>{info.engineerName}</dd>
            </>
          )}
          <dt>Completed On</dt>
          <dd>{fmtDate(info.completedOn)}</dd>
        </dl>
      </section>

      <form
        className="fbp-card fbp-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <fieldset id="q-rating" className="fbp-q">
          <legend>
            1. How would you rate our overall service? <span className="fbp-req">*</span>
          </legend>
          <div className="fbp-stars" role="radiogroup" aria-label="Overall service rating" onMouseLeave={() => setHover(0)}>
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                type="button"
                key={n}
                role="radio"
                aria-checked={rating === n}
                aria-label={`${n} star${n > 1 ? 's' : ''} – ${STAR_WORDS[n - 1]}`}
                className={n <= shown ? 'on' : ''}
                onMouseEnter={() => setHover(n)}
                onClick={() => {
                  setRating(n);
                  setFields((f) => ({ ...f, overallRating: '' }));
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden>
                  <path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" />
                </svg>
              </button>
            ))}
          </div>
          <div className="fbp-word" aria-live="polite">
            {shown ? STAR_WORDS[shown - 1] : 'Tap a star'}
          </div>
          {fields.overallRating && <p className="fbp-error">{fields.overallRating}</p>}
        </fieldset>

        <fieldset className="fbp-q">
          <legend>2. How satisfied are you with the engineer's behaviour and professionalism?</legend>
          <div className="fbp-chips">
            {BEHAVIOUR.map((b) => (
              <label key={b} className={behaviour === b ? 'on' : ''}>
                <input type="radio" name="behaviour" value={b} checked={behaviour === b} onChange={() => setBehaviour(b)} />
                {b}
              </label>
            ))}
          </div>
          {fields.behaviour && <p className="fbp-error">{fields.behaviour}</p>}
        </fieldset>

        <fieldset id="q-resolution" className="fbp-q">
          <legend>
            3. Was your issue resolved? <span className="fbp-req">*</span>
          </legend>
          <div className="fbp-options">
            {RESOLUTION.map(([v, label]) => (
              <label key={v} className={resolution === v ? `on res-${v}` : ''}>
                <input
                  type="radio"
                  name="resolution"
                  value={v}
                  checked={resolution === v}
                  onChange={() => {
                    setResolution(v);
                    setFields((f) => ({ ...f, resolution: '' }));
                  }}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          {fields.resolution && <p className="fbp-error">{fields.resolution}</p>}
        </fieldset>

        <div className="fbp-q">
          <label htmlFor="fbp-comment" className="fbp-legend">
            4. Additional Comments <span className="fbp-optional">(Optional)</span>
          </label>
          <textarea id="fbp-comment" rows={4} maxLength={2000} placeholder="Please share any suggestions or comments about our service." value={comment} onChange={(e) => setComment(e.target.value)} />
        </div>

        {error && <p className="fbp-error fbp-error-box">{error}</p>}
        <button type="submit" className="fbp-submit" disabled={sending}>
          {sending ? 'Sending…' : 'Submit Feedback'}
        </button>
      </form>
      <footer className="fbp-foot">{info.company}</footer>
    </div>
  );
}
