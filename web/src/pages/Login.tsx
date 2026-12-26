/**
 * Sign-in pages: Login, Forgot password, Reset password — one small chunk, loaded without the
 * app frame. Only what the server supports is shown (GET /auth/options): there is no public
 * sign-up (accounts come from an administrator) and no Google / Microsoft login today.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff, Info, KeyRound, Lock, Mail, MapPinned, ShieldCheck, User as UserIcon, Wrench } from 'lucide-react';
import { api, ApiError, type User } from '../api';
import { homeFor, useAuth } from '../App';
import { Logo, useBranding } from '../branding';

type Options = { passwordReset: boolean; signup: boolean; providers: string[] };
let optionsCache: Promise<Options> | null = null;
const loadOptions = () => (optionsCache ??= api<Options>('GET', '/auth/options').catch(() => ({ passwordReset: false, signup: false, providers: [] })));
const useOptions = () => {
  const [o, setO] = useState<Options | null>(null);
  useEffect(() => {
    let live = true;
    void loadOptions().then((x) => live && setO(x));
    return () => {
      live = false;
    };
  }, []);
  return o;
};

const REMEMBER_KEY = 'hdp.login.name';
const store = {
  get: () => {
    try {
      return localStorage.getItem(REMEMBER_KEY) ?? '';
    } catch {
      return '';
    }
  },
  set: (v: string) => {
    try {
      if (v) localStorage.setItem(REMEMBER_KEY, v);
      else localStorage.removeItem(REMEMBER_KEY);
    } catch {
      /* storage blocked */
    }
  },
};
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
const netError = (e: unknown) => (e instanceof ApiError ? e.message : 'Could not reach the server. Check your connection and try again.');

// ---------------------------------------------------------------- layout

export function AuthLayout({ children }: { children: ReactNode }) {
  const { branding } = useBranding();
  return (
    <div className="auth">
      <aside className="auth-brand" aria-label={`${branding.appName} by ${branding.companyName}`}>
        <svg className="auth-art" viewBox="0 0 400 400" aria-hidden="true">
          <defs>
            <pattern id="auth-grid" width="28" height="28" patternUnits="userSpaceOnUse">
              <path d="M28 0H0V28" fill="none" stroke="currentColor" strokeWidth="0.6" />
            </pattern>
          </defs>
          <rect width="400" height="400" fill="url(#auth-grid)" />
          <g fill="none" stroke="currentColor" strokeWidth="1.4">
            <circle cx="300" cy="96" r="58" />
            <circle cx="300" cy="96" r="96" opacity=".5" />
            <path d="M40 330 H150 L190 290 H300" />
            <path d="M70 360 H200 L240 320 H360" opacity=".6" />
          </g>
          <g fill="currentColor">
            <circle cx="190" cy="290" r="4" />
            <circle cx="300" cy="290" r="4" />
            <circle cx="240" cy="320" r="3" />
          </g>
        </svg>
        <div className="auth-brand-top">
          <Logo dark height={44} showName={false} />
          <div>
            <b>{branding.appName}</b>
            <small>{branding.companyName}</small>
          </div>
        </div>
        <div className="auth-brand-body">
          <h2>Smart Service Management. Simplified.</h2>
          <p>Work orders, field engineers, service reports and customer feedback in one place — connected to ERPNext.</p>
          <ul>
            <li>
              <Wrench size={16} aria-hidden="true" /> Work orders with SLA tracking
            </li>
            <li>
              <MapPinned size={16} aria-hidden="true" /> Engineers, visits and reports from the field
            </li>
            <li>
              <ShieldCheck size={16} aria-hidden="true" /> Role-based access for every team
            </li>
          </ul>
        </div>
        <small className="auth-brand-foot">
          © {new Date().getFullYear()} {branding.companyName}
        </small>
      </aside>
      <main className="auth-main">
        <div className="auth-mobile-brand">
          <Logo height={36} showName={false} />
          <div>
            <b>{branding.appName}</b>
            <small>{branding.companyName}</small>
          </div>
        </div>
        <div className="auth-card">{children}</div>
        <small className="auth-foot">
          © {new Date().getFullYear()} {branding.companyName.replace(/\.+$/, '')}. All rights reserved.
        </small>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------- pieces

function Spinner() {
  return <span className="auth-spin" aria-hidden="true" />;
}

function Field({ id, label, icon, error, children, aside }: { id: string; label: string; icon: ReactNode; error?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className={`auth-field${error ? ' has-error' : ''}`}>
      <div className="auth-label-row">
        <label htmlFor={id}>{label}</label>
        {aside}
      </div>
      <div className="auth-input">
        <span className="auth-input-ico" aria-hidden="true">
          {icon}
        </span>
        {children}
      </div>
      {error && (
        <p className="auth-err" id={`${id}-err`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function PasswordInput({ id, value, onChange, autoComplete, invalid, autoFocus, onCaps }: { id: string; value: string; onChange: (v: string) => void; autoComplete: string; invalid?: boolean; autoFocus?: boolean; onCaps?: (on: boolean) => void }) {
  const [show, setShow] = useState(false);
  return (
    <>
      <input
        id={id}
        type={show ? 'text' : 'password'}
        autoComplete={autoComplete}
        value={value}
        autoFocus={autoFocus}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-err` : undefined}
        onChange={(e) => onChange(e.target.value)}
        onKeyUp={(e) => onCaps?.(e.getModifierState('CapsLock'))}
        spellCheck={false}
      />
      <button type="button" className="auth-eye" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>
        {show ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </>
  );
}

function Notice({ tone, children }: { tone: 'error' | 'info' | 'success'; children: ReactNode }) {
  const Icon = tone === 'error' ? AlertCircle : tone === 'success' ? CheckCircle2 : Info;
  return (
    <div className={`auth-notice auth-notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={18} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------- login

export function Login() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state as { from?: string; expired?: boolean; username?: string; reset?: boolean } | null) ?? {};
  const options = useOptions();
  const { branding } = useBranding();
  const remembered = store.get();

  const [username, setUsername] = useState(state.username ?? remembered);
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(!!remembered);
  const [errors, setErrors] = useState<{ username?: string; password?: string }>({});
  const [error, setError] = useState<{ text: string; reason?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [caps, setCaps] = useState(false);
  const passRef = useRef<HTMLDivElement>(null);

  if (user) return <Navigate to={state.from ?? homeFor(user)} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const name = username.trim();
    const errs: typeof errors = {};
    if (!name) errs.username = 'Enter your username or email.';
    else if (name.includes('@') && !EMAIL_RE.test(name)) errs.username = 'Enter a valid email address, or your username.';
    if (!password) errs.password = 'Enter your password.';
    setErrors(errs);
    setError(null);
    if (Object.keys(errs).length) {
      document.getElementById(errs.username ? 'username' : 'password')?.focus();
      return;
    }
    setBusy(true);
    try {
      const res = await api<{ user: User }>('POST', '/auth/login', { username: name, password, remember });
      store.set(remember ? name : '');
      setUser(res.user);
      navigate(state.from ?? homeFor(res.user), { replace: true });
    } catch (err) {
      const reason = err instanceof ApiError ? String((err.data as { reason?: string } | undefined)?.reason ?? '') : '';
      setError({ text: netError(err), reason });
      setPassword('');
      (passRef.current?.querySelector('input') as HTMLInputElement | null)?.focus();
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <h1 className="auth-title">Welcome back</h1>
      <p className="auth-sub">Sign in to manage work orders, visits and reports.</p>
      {state.expired && !error && <Notice tone="info">Your session ended. Please sign in again.</Notice>}
      {state.reset && !error && <Notice tone="success">Password changed. Sign in with your new password.</Notice>}
      {error && (
        <Notice tone="error">
          {error.text}
          {error.reason === 'disabled' && <span className="auth-notice-more">Ask your administrator to turn your login back on.</span>}
        </Notice>
      )}
      <form onSubmit={submit} noValidate>
        <Field id="username" label="Email or username" icon={<UserIcon size={17} />} error={errors.username}>
          <input
            id="username"
            type="text"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus={!username}
            value={username}
            aria-invalid={!!errors.username || undefined}
            aria-describedby={errors.username ? 'username-err' : undefined}
            onChange={(e) => (setUsername(e.target.value), errors.username && setErrors({ ...errors, username: undefined }))}
            placeholder="name@dreamzcraft.net"
          />
        </Field>
        <div ref={passRef}>
          <Field
            id="password"
            label="Password"
            icon={<Lock size={17} />}
            error={errors.password}
            aside={
              options?.passwordReset ? (
                <Link to="/forgot-password" state={{ email: username.includes('@') ? username.trim() : '' }} className="auth-link small">
                  Forgot password?
                </Link>
              ) : null
            }
          >
            <PasswordInput id="password" value={password} autoFocus={!!username} autoComplete="current-password" invalid={!!errors.password} onCaps={setCaps} onChange={(v) => (setPassword(v), errors.password && setErrors({ ...errors, password: undefined }))} />
          </Field>
        </div>
        {caps && <p className="auth-hint">Caps Lock is on.</p>}
        <label className="auth-check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>
            Remember me <small>— stay signed in on this device for 30 days</small>
          </span>
        </label>
        <button type="submit" className="auth-btn" disabled={busy} aria-busy={busy}>
          {busy ? (
            <>
              <Spinner /> Signing in…
            </>
          ) : (
            'Sign in'
          )}
        </button>
      </form>
      {options && !options.passwordReset && <p className="auth-small">Forgot your password? Ask your administrator to reset it.</p>}
      <div className="auth-divider" />
      <p className="auth-small">
        New to {branding.appName}? Accounts are created by your administrator. <b>Contact your administrator to request access.</b>
      </p>
    </AuthLayout>
  );
}

// ---------------------------------------------------------------- forgot password

const COOLDOWN = 60;

export function ForgotPassword() {
  const location = useLocation();
  const options = useOptions();
  const [email, setEmail] = useState(((location.state as { email?: string } | null)?.email ?? '').trim());
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [sent, setSent] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (!wait) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || wait) return;
    const v = email.trim();
    if (!v) return setFieldError('Enter your email address.');
    if (!EMAIL_RE.test(v)) return setFieldError('Enter a valid email address.');
    setFieldError('');
    setError('');
    setBusy(true);
    try {
      const r = await api<{ message: string }>('POST', '/auth/forgot', { email: v });
      setSent(r.message);
      setWait(COOLDOWN);
    } catch (err) {
      const fields = err instanceof ApiError ? (err.fields as { email?: string } | undefined) : undefined;
      if (fields?.email) setFieldError(fields.email);
      else setError(netError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <Link to="/login" className="auth-back">
        <ArrowLeft size={16} aria-hidden="true" /> Back to sign in
      </Link>
      <h1 className="auth-title">Forgot password?</h1>
      {options && !options.passwordReset ? (
        <>
          <p className="auth-sub">Password reset by email isn't set up for this site.</p>
          <Notice tone="info">Ask your administrator to reset your password (Users → your login → Reset password).</Notice>
          <Link to="/login" className="auth-btn auth-btn-secondary">
            Back to sign in
          </Link>
        </>
      ) : sent ? (
        <>
          <p className="auth-sub">Check your inbox for <b>{email.trim()}</b>.</p>
          <Notice tone="success">
            {sent}
            <span className="auth-notice-more">Not there? Check Spam or Junk. The link works once.</span>
          </Notice>
          <button type="button" className="auth-btn auth-btn-secondary" disabled={busy || wait > 0} onClick={() => void send()}>
            {busy ? (
              <>
                <Spinner /> Sending…
              </>
            ) : wait > 0 ? (
              `Send again in ${wait}s`
            ) : (
              'Send the link again'
            )}
          </button>
          <Link to="/login" className="auth-btn">
            Back to sign in
          </Link>
        </>
      ) : (
        <>
          <p className="auth-sub">Enter the email on your login. We'll send a link to choose a new password.</p>
          {error && <Notice tone="error">{error}</Notice>}
          <form onSubmit={send} noValidate>
            <Field id="email" label="Work email" icon={<Mail size={17} />} error={fieldError}>
              <input
                id="email"
                type="email"
                autoComplete="email"
                autoFocus
                value={email}
                aria-invalid={!!fieldError || undefined}
                aria-describedby={fieldError ? 'email-err' : undefined}
                onChange={(e) => (setEmail(e.target.value), fieldError && setFieldError(''))}
                placeholder="name@dreamzcraft.net"
              />
            </Field>
            <button type="submit" className="auth-btn" disabled={busy || !options}>
              {busy ? (
                <>
                  <Spinner /> Sending…
                </>
              ) : (
                'Send reset link'
              )}
            </button>
          </form>
        </>
      )}
    </AuthLayout>
  );
}

// ---------------------------------------------------------------- reset password

export function strength(pw: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  if (!pw) return { score: 0, label: '' };
  let s = 0;
  if (pw.length >= 10) s++;
  if (pw.length >= 14) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
  if (pw.length < 10 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) s = Math.min(s, 1);
  const score = Math.max(1, s) as 1 | 2 | 3 | 4;
  return { score, label: ['', 'Weak', 'Fair', 'Good', 'Strong'][score]! };
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  // Read the token once, then take it out of the address bar
  const [token] = useState(() => params.get('token') ?? '');
  useEffect(() => {
    if (params.get('token')) window.history.replaceState(window.history.state, '', '/reset-password');
  }, [params]);
  const [check, setCheck] = useState<{ ok: boolean; username?: string; error?: string } | null>(null);
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');

  useEffect(() => {
    if (!token) {
      setCheck({ ok: false, error: 'This page needs the link from the reset email.' });
      return;
    }
    api<{ username: string }>('POST', '/auth/reset/check', { token })
      .then((r) => setCheck({ ok: true, username: r.username }))
      .catch((e) => setCheck({ ok: false, error: netError(e) }));
  }, [token]);

  const st = strength(pw);
  const rules = [
    { ok: pw.length >= 10, text: 'At least 10 characters' },
    { ok: /[A-Za-z]/.test(pw) && /\d/.test(pw), text: 'Letters and at least one digit' },
  ];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const errs: typeof errors = {};
    if (!rules.every((r) => r.ok)) errs.password = 'Use at least 10 characters with letters and a digit.';
    if (!confirm) errs.confirm = 'Type the new password again.';
    else if (confirm !== pw) errs.confirm = 'The two passwords are not the same.';
    setErrors(errs);
    setError('');
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const r = await api<{ username: string }>('POST', '/auth/reset', { token, password: pw, confirm });
      setDone(r.username);
    } catch (err) {
      const fields = err instanceof ApiError ? (err.fields as typeof errors | undefined) : undefined;
      if (fields && (fields.password || fields.confirm)) setErrors(fields);
      else if (err instanceof ApiError && err.status === 410) setCheck({ ok: false, error: err.message });
      else setError(netError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <Link to="/login" className="auth-back">
        <ArrowLeft size={16} aria-hidden="true" /> Back to sign in
      </Link>
      {!check ? (
        <div className="auth-loading" aria-busy="true">
          <Spinner /> Checking your link…
        </div>
      ) : done ? (
        <>
          <div className="auth-done" aria-hidden="true">
            <CheckCircle2 size={40} />
          </div>
          <h1 className="auth-title">Password changed</h1>
          <p className="auth-sub">You can now sign in as <b>{done}</b> with your new password. Other devices were signed out.</p>
          <button type="button" className="auth-btn" onClick={() => navigate('/login', { replace: true, state: { username: done, reset: true } })}>
            Sign in
          </button>
        </>
      ) : !check.ok ? (
        <>
          <h1 className="auth-title">Link not valid</h1>
          <Notice tone="error">{check.error}</Notice>
          <Link to="/forgot-password" className="auth-btn">
            Get a new link
          </Link>
        </>
      ) : (
        <>
          <h1 className="auth-title">Choose a new password</h1>
          <p className="auth-sub">
            For the login <b>{check.username}</b>.
          </p>
          {error && <Notice tone="error">{error}</Notice>}
          <form onSubmit={submit} noValidate>
            <Field id="new-password" label="New password" icon={<KeyRound size={17} />} error={errors.password}>
              <PasswordInput id="new-password" value={pw} autoFocus autoComplete="new-password" invalid={!!errors.password} onChange={(v) => (setPw(v), errors.password && setErrors({ ...errors, password: undefined }))} />
            </Field>
            <div className="auth-meter" aria-live="polite">
              <div className="auth-meter-bar" data-score={st.score}>
                <span />
                <span />
                <span />
                <span />
              </div>
              <span className="auth-meter-label">{st.label && `Strength: ${st.label}`}</span>
            </div>
            <ul className="auth-rules">
              {rules.map((r) => (
                <li key={r.text} className={r.ok ? 'ok' : ''}>
                  <CheckCircle2 size={14} aria-hidden="true" /> {r.text}
                </li>
              ))}
            </ul>
            <Field id="confirm-password" label="Confirm new password" icon={<KeyRound size={17} />} error={errors.confirm}>
              <PasswordInput id="confirm-password" value={confirm} autoComplete="new-password" invalid={!!errors.confirm} onChange={(v) => (setConfirm(v), errors.confirm && setErrors({ ...errors, confirm: undefined }))} />
            </Field>
            <button type="submit" className="auth-btn" disabled={busy}>
              {busy ? (
                <>
                  <Spinner /> Saving…
                </>
              ) : (
                'Set new password'
              )}
            </button>
          </form>
        </>
      )}
    </AuthLayout>
  );
}
