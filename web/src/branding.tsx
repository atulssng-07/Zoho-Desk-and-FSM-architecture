/** Company name, colour and logo for every screen (Settings → Company & Branding). */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

export type Branding = { appName: string; companyName: string; shortName: string; primaryColor: string; logo: string | null; logoDark: string | null };

const FALLBACK: Branding = { appName: 'HelpDesk Pro', companyName: 'Dreamzcraft Infomatics Pvt. Ltd.', shortName: 'Dreamzcraft', primaryColor: '#1d5fbf', logo: null, logoDark: null };
const Ctx = createContext<{ branding: Branding; reload: () => void }>({ branding: FALLBACK, reload: () => undefined });
export const useBranding = () => useContext(Ctx);

/** Mix a hex colour with white (amount > 0) or black (amount < 0). */
function mix(hex: string, amount: number) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(amount >= 0 ? c + (255 - c) * amount : c * (1 + amount)));
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

export function applyColour(hex: string) {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
  const root = document.documentElement.style;
  root.setProperty('--teal', hex);
  root.setProperty('--teal-dark', mix(hex, -0.22));
  root.setProperty('--teal-light', mix(hex, 0.9));
  root.setProperty('--brand-soft', mix(hex, 0.8));
}

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState<Branding>(FALLBACK);
  const reload = useCallback(() => {
    fetch('/api/public/branding', { credentials: 'same-origin' })
      .then((r) => (r.ok ? (r.json() as Promise<Branding>) : null))
      .then((b) => {
        if (!b) return;
        setBranding(b);
        applyColour(b.primaryColor);
        document.title = b.appName;
      })
      .catch(() => undefined);
  }, []);
  useEffect(reload, [reload]);
  return <Ctx.Provider value={{ branding, reload }}>{children}</Ctx.Provider>;
}

/**
 * Logo (or a letter mark + app name when none is set). Never stretched: height fixed, width auto.
 * compact = just a square mark (collapsed menu).
 */
export function Logo({ dark = false, height = 32, showName = true, compact = false }: { dark?: boolean; height?: number; showName?: boolean; compact?: boolean }) {
  const { branding } = useBranding();
  const src = dark ? branding.logoDark : branding.logo;
  const mark = (
    <span className="logo-mark" style={{ width: height, height }} aria-hidden="true">
      {(branding.shortName || branding.appName).slice(0, 1).toUpperCase()}
    </span>
  );
  if (compact) return <span className="logo" title={branding.appName}>{mark}</span>;
  if (src)
    return (
      <span className={`logo${showName ? ' logo-stacked' : ''}`}>
        <img src={src} alt={branding.companyName} style={{ height, maxWidth: height * 6 }} />
        {showName && <small className="logo-caption">{branding.appName}</small>}
      </span>
    );
  return (
    <span className="logo">
      {mark}
      {showName && (
        <span className="logo-text">
          <b>{branding.appName}</b>
          {branding.shortName && <small>{branding.shortName}</small>}
        </span>
      )}
    </span>
  );
}
