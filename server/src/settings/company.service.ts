/**
 * Company & branding settings (Settings → Company & Branding). Stored in app_settings.
 * Logos are kept as small images in the database and served from /api/public/branding/logo,
 * so an Admin can change them without touching the code.
 */
import { createHash } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { appSettings } from '../db/schema.js';
import { invalid } from '../lib/errors.js';

export type Company = {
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
};

const DEFAULTS: Company = {
  companyName: 'Dreamzcraft Infomatics Pvt. Ltd.',
  appName: 'HelpDesk Pro',
  shortName: 'Dreamzcraft',
  primaryColor: '#1d5fbf',
  address: '',
  phone: '',
  email: '',
  website: '',
  gstin: '',
  cin: '',
  description: '',
};
const KEY = (k: keyof Company) => `company_${k}`;
const LOGO_KEYS = { light: 'company_logo', dark: 'company_logo_dark' } as const;
export type LogoKind = keyof typeof LOGO_KEYS;

const HEX = /^#[0-9a-fA-F]{6}$/;
const schema = z.object({
  companyName: z.string().trim().min(2).max(160),
  appName: z.string().trim().min(2).max(60),
  shortName: z.string().trim().max(40).default(''),
  primaryColor: z.string().trim().regex(HEX),
  address: z.string().trim().max(500).default(''),
  phone: z.string().trim().max(40).default(''),
  email: z.string().trim().max(160).default(''),
  website: z.string().trim().max(200).default(''),
  gstin: z.string().trim().max(15).default(''),
  cin: z.string().trim().max(21).default(''),
  description: z.string().trim().max(1000).default(''),
});

async function read(db: Db, keys: string[]) {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, keys));
  return new Map(rows.map((r) => [r.key, r.value]));
}

export async function getCompany(db: Db): Promise<Company & { logoVersion: string; logoDarkVersion: string }> {
  const keys = Object.keys(DEFAULTS).map((k) => KEY(k as keyof Company));
  const m = await read(db, [...keys, LOGO_KEYS.light, LOGO_KEYS.dark]);
  const c = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS) as (keyof Company)[]) {
    const v = m.get(KEY(k));
    if (v !== undefined) c[k] = v;
  }
  if (!HEX.test(c.primaryColor)) c.primaryColor = DEFAULTS.primaryColor;
  const ver = (v?: string) => (v ? createHash('sha1').update(v).digest('hex').slice(0, 10) : '');
  return { ...c, logoVersion: ver(m.get(LOGO_KEYS.light)), logoDarkVersion: ver(m.get(LOGO_KEYS.dark)) };
}

/** What every screen (and the login page) needs. No company details beyond the name. */
export async function getBranding(db: Db) {
  const c = await getCompany(db);
  const url = (kind: LogoKind, v: string) => (v ? `/api/public/branding/logo/${kind}?v=${v}` : null);
  return {
    appName: c.appName,
    companyName: c.companyName,
    shortName: c.shortName,
    primaryColor: c.primaryColor,
    logo: url('light', c.logoVersion),
    // On the dark sidebar: the dark-background logo, else the normal one
    logoDark: url('dark', c.logoDarkVersion) ?? url('light', c.logoVersion),
  };
}

export async function saveCompany(db: Db, raw: unknown) {
  const p = schema.safeParse(raw ?? {});
  if (!p.success) {
    const f: Record<string, string> = {};
    for (const i of p.error.issues) {
      const k = String(i.path[0] ?? 'form');
      f[k] ??= k === 'primaryColor' ? 'Use a colour like #1d5fbf.' : k === 'gstin' ? 'GSTIN has 15 characters.' : k === 'cin' ? 'CIN has 21 characters.' : i.message;
    }
    throw invalid(f);
  }
  const v = p.data;
  const f: Record<string, string> = {};
  if (v.gstin && !/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/i.test(v.gstin)) f.gstin = 'GSTIN has 15 characters, like 05AAACD1234E1Z5.';
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) f.email = 'Not an email address.';
  if (v.website && !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(v.website)) f.website = 'Not a website address.';
  if (Object.keys(f).length) throw invalid(f);
  const values = (Object.keys(DEFAULTS) as (keyof Company)[]).map((k) => ({ key: KEY(k), value: k === 'gstin' ? v.gstin.toUpperCase() : String(v[k]) }));
  for (const row of values) {
    await db.insert(appSettings).values(row).onConflictDoUpdate({ target: appSettings.key, set: { value: row.value, updatedAt: new Date() } });
  }
  return getCompany(db);
}

const LOGO_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
const MAX_LOGO = 400 * 1024;

/** Save (data URL) or remove (null) a logo. PNG, JPG, WebP or SVG, up to 400 KB. */
export async function saveLogo(db: Db, kind: string, raw: unknown) {
  if (kind !== 'light' && kind !== 'dark') throw invalid({ kind: 'Logo is light or dark.' });
  const dataUrl = (raw as { dataUrl?: unknown } | null)?.dataUrl;
  const key = LOGO_KEYS[kind];
  if (dataUrl === null) {
    await db.delete(appSettings).where(inArray(appSettings.key, [key]));
    return getBranding(db);
  }
  const m = typeof dataUrl === 'string' ? dataUrl.match(/^data:([a-z+/]+);base64,([A-Za-z0-9+/=]+)$/) : null;
  if (!m || !LOGO_TYPES[m[1]!]) throw invalid({ logo: 'Choose a PNG, JPG, WebP or SVG image.' });
  const bytes = Buffer.from(m[2]!, 'base64');
  if (bytes.length > MAX_LOGO) throw invalid({ logo: 'The logo must be under 400 KB.' });
  if (m[1] === 'image/svg+xml' && /<script|on\w+\s*=|javascript:|<foreignObject/i.test(bytes.toString('utf8'))) throw invalid({ logo: 'This SVG has scripts in it. Use a PNG or a clean SVG.' });
  await db.insert(appSettings).values({ key, value: dataUrl as string }).onConflictDoUpdate({ target: appSettings.key, set: { value: dataUrl as string, updatedAt: new Date() } });
  return getBranding(db);
}

export async function logoImage(db: Db, kind: string) {
  if (kind !== 'light' && kind !== 'dark') return null;
  const m = await read(db, [LOGO_KEYS[kind]]);
  const v = m.get(LOGO_KEYS[kind]);
  const parts = v?.match(/^data:([a-z+/]+);base64,(.+)$/);
  return parts ? { type: parts[1]!, bytes: Buffer.from(parts[2]!, 'base64') } : null;
}
