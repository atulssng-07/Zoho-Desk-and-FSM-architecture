/** Settings centre (hub) and Company & Branding. */
import { ChevronRight } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { api, ApiError } from '../../api';
import { useAuth } from '../../App';
import { applyColour, Logo, useBranding } from '../../branding';
import { SETTINGS_SECTIONS } from './sections';
import { canSeeSettingsLink } from '../../components/Shell';

export function SettingsHub() {
  const { user } = useAuth();
  if (!user) return null;
  const sections = SETTINGS_SECTIONS.map((s) => ({ ...s, links: s.links.filter((l) => canSeeSettingsLink(user, l)) })).filter((s) => s.links.length);
  if (!sections.length) return <Navigate to="/" replace />;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">Company, service configuration, engineers, users and integrations.</p>
        </div>
      </div>
      <div className="settings-grid">
        {sections.map((s) => (
          <section key={s.title} className="card settings-section">
            <h2 className="section-title">{s.title}</h2>
            {s.links.map((l) => (
              <Link key={l.to} to={l.to} className="settings-link">
                <span>
                  <b>{l.label}</b>
                  <small>{l.hint}</small>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </Link>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

type Company = {
  companyName: string;
  appName: string;
  shortName: string;
  primaryColor: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  gstin: string;
  cin: string;
  description: string;
  logoVersion: string;
  logoDarkVersion: string;
};

export function CompanySettings() {
  const { user } = useAuth();
  const { branding, reload } = useBranding();
  const [form, setForm] = useState<Company | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user?.isAdmin) return;
    api<Company>('GET', '/settings/company')
      .then(setForm)
      .catch((err) => setMsg({ ok: false, text: err instanceof ApiError ? err.message : 'Could not load.' }));
  }, [user?.isAdmin]);
  // Undo a colour preview when leaving without saving
  useEffect(() => () => applyColour(branding.primaryColor), [branding.primaryColor]);

  if (!user?.isAdmin) return <p className="alert alert-error">Only an Admin can change company settings.</p>;
  if (!form) return <p className="loading">{msg?.text ?? 'Loading…'}</p>;
  const set = <K extends keyof Company>(k: K, v: Company[K]) => setForm({ ...form, [k]: v });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setMsg(null);
    try {
      setForm(await api<Company>('PUT', '/settings/company', form));
      reload();
      setMsg({ ok: true, text: 'Saved. Every screen now uses these details.' });
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setMsg({ ok: false, text: Object.keys(err.fields).length ? 'Please fix the marked fields.' : err.message });
      } else setMsg({ ok: false, text: 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };
  const f = (k: keyof Company, label: string, opts: { type?: string; required?: boolean; placeholder?: string; hint?: string; max?: number } = {}) => (
    <div className="field">
      <label htmlFor={`co-${k}`}>
        {label}
        {opts.required && <span className="req"> *</span>}
      </label>
      <input id={`co-${k}`} type={opts.type ?? 'text'} value={String(form[k])} maxLength={opts.max} placeholder={opts.placeholder} required={opts.required} onChange={(e) => set(k, e.target.value as never)} className={fields[k] ? 'invalid' : undefined} aria-invalid={!!fields[k]} />
      {fields[k] ? <p className="error">{fields[k]}</p> : opts.hint ? <p className="hint small">{opts.hint}</p> : null}
    </div>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Company & Branding</h1>
          <p className="muted">Shown on every screen, the login page and customer pages. Only Admins can change it.</p>
        </div>
      </div>
      {msg && <div className={`alert ${msg.ok ? 'alert-success' : 'alert-error'}`}>{msg.text}</div>}
      <div className="settings-two">
        <form className="card form-grid" onSubmit={(e) => void save(e)}>
          <h2 className="section-title span-2">Company</h2>
          {f('companyName', 'Company name', { required: true, max: 160 })}
          {f('shortName', 'Short name', { max: 40, hint: 'Under the app name in the menu, e.g. Dreamzcraft' })}
          {f('appName', 'App name', { required: true, max: 60, hint: 'Browser tab and menu, e.g. HelpDesk Pro' })}
          {f('gstin', 'GSTIN', { max: 15, placeholder: '05AAACD1234E1Z5' })}
          {f('cin', 'CIN', { max: 21 })}
          {f('phone', 'Phone', { type: 'tel', max: 40 })}
          {f('email', 'Email', { type: 'email', max: 160 })}
          {f('website', 'Website', { max: 200, placeholder: 'www.dreamzcraft.com' })}
          <div className="field span-2">
            <label htmlFor="co-address">Address</label>
            <textarea id="co-address" rows={2} value={form.address} maxLength={500} onChange={(e) => set('address', e.target.value)} />
          </div>
          <h2 className="section-title span-2">Appearance</h2>
          <div className="field">
            <label htmlFor="co-color">Brand colour</label>
            <span className="inline">
              <input id="co-color" type="color" value={form.primaryColor} onChange={(e) => (set('primaryColor', e.target.value), applyColour(e.target.value))} />
              <input type="text" value={form.primaryColor} maxLength={7} aria-label="Brand colour code" onChange={(e) => (set('primaryColor', e.target.value), applyColour(e.target.value))} className={fields.primaryColor ? 'invalid' : undefined} style={{ width: 110 }} />
              <button type="button" className="link-btn small" onClick={() => (set('primaryColor', '#1d5fbf'), applyColour('#1d5fbf'))}>
                Default
              </button>
            </span>
            {fields.primaryColor ? <p className="error">{fields.primaryColor}</p> : <p className="hint small">Buttons, links and highlights. You see it live; Save keeps it.</p>}
          </div>
          <div className="form-actions span-2">
            <button type="submit" className="btn" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
        <div>
          <LogoCard kind="light" title="Logo (light background)" hint="Login page, customer pages, documents." hasLogo={!!form.logoVersion} onDone={() => (reload(), api<Company>('GET', '/settings/company').then(setForm))} />
          <LogoCard kind="dark" title="Logo for the dark menu" hint="Optional. A white / light version for the navy sidebar. Without it the normal logo is used." hasLogo={!!form.logoDarkVersion} onDone={() => (reload(), api<Company>('GET', '/settings/company').then(setForm))} />
          <div className="card">
            <h2 className="section-title">Preview</h2>
            <div className="brand-preview dark">
              <Logo dark height={30} />
            </div>
            <div className="brand-preview">
              <Logo height={36} />
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function LogoCard({ kind, title, hint, hasLogo, onDone }: { kind: 'light' | 'dark'; title: string; hint: string; hasLogo: boolean; onDone: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const upload = (file: File | undefined) => {
    if (!file) return;
    setError('');
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) return setError('Choose a PNG, JPG, WebP or SVG image.');
    if (file.size > 400 * 1024) return setError('The logo must be under 400 KB.');
    const r = new FileReader();
    r.onload = async () => {
      setBusy(true);
      try {
        await api('PUT', `/settings/company/logo/${kind}`, { dataUrl: r.result });
        onDone();
      } catch (err) {
        setError(err instanceof ApiError ? (Object.values(err.fields)[0] ?? err.message) : 'Could not upload.');
      } finally {
        setBusy(false);
      }
    };
    r.readAsDataURL(file);
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api('PUT', `/settings/company/logo/${kind}`, { dataUrl: null });
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h2 className="section-title">{title}</h2>
      <p className="hint small">{hint} PNG, JPG, WebP or SVG, under 400 KB. Wide logos work best (about 4:1).</p>
      <span className="inline">
        <label className="btn btn-secondary btn-small">
          {busy ? 'Uploading…' : hasLogo ? 'Replace logo' : 'Upload logo'}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden disabled={busy} onChange={(e) => (upload(e.target.files?.[0]), (e.target.value = ''))} />
        </label>
        {hasLogo && (
          <button type="button" className="link-btn small" disabled={busy} onClick={() => void remove()}>
            Remove
          </button>
        )}
      </span>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
