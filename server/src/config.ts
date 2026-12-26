/**
 * All settings come from environment variables, read from a .env file in
 * the project folder if present. Real environment variables always win.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { z } from 'zod';

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())));

const int = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) => {
      const n = Number.parseInt(v ?? '', 10);
      return Number.isFinite(n) ? n : fallback;
    });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: int(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required, e.g. postgres://helpdesk:password@localhost:5432/helpdesk'),
  SESSION_SECRET: z.string().default(''),
  COOKIE_SECURE: bool(false), // true once the app is served over HTTPS
  TRUST_PROXY: bool(false), // true when behind nginx / a load balancer
  APP_TIMEZONE: z.string().default('Asia/Kolkata'),
  VAPID_PUBLIC_KEY: z.string().default(''), // phone notifications: npm run vapid
  VAPID_PRIVATE_KEY: z.string().default(''),
  VAPID_SUBJECT: z.string().default('mailto:service@dreamzcraft.net'),
  UPLOAD_DIR: z.string().default('uploads'), // attachments are kept here on the server
  MAX_UPLOAD_MB: int(25),

  ERPNEXT_URL: z.string().default('https://dreamzcraft.m.frappe.cloud'),
  ERPNEXT_API_KEY: z.string().default(''),
  ERPNEXT_API_SECRET: z.string().default(''),
  ERPNEXT_TIMEOUT_SECONDS: int(30),
  ERPNEXT_PAGE_SIZE: int(200),
  ERPNEXT_SYNC_OVERLAP_MINUTES: int(5),
  ERPNEXT_SYNC_CONTACTS: bool(true), // false = contacts kept only in HelpDesk Pro (spec Phase 1, Q7)
  ERPNEXT_SYNC_SITES: bool(true), // ERPNext Addresses linked to a Customer -> sites
  ERPNEXT_HOLIDAY_LISTS: z.string().default(''), // ERPNext Holiday List names, comma separated

  // Maps: road distance from an OSRM server (free). The public demo server is for light use;
  // for heavy use run your own OSRM or set another OSRM-compatible URL.
  ROUTING_URL: z.string().default('https://router.project-osrm.org'),
  // Map pictures (tiles). Default: OpenStreetMap's free servers (light use only). For heavy or commercial
  // use set a provider's URL with your key, e.g. https://api.maptiler.com/maps/streets-v2/256/{z}/{x}/{y}.png?key=YOUR_KEY
  MAP_TILE_URL: z.string().default('https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
  MAP_TILE_ATTRIBUTION: z.string().default('&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'),
  MAP_TILE_MAX_ZOOM: int(19),
  ROUTING_TIMEOUT_SECONDS: int(8),
  ROAD_FACTOR: z.string().default('1.3'), // straight line × this when the road service is down
  PUBLIC_URL: z.string().default(''), // e.g. https://service.dreamzcraft.com (links sent to customers)
  LOCATION_API_KEY: z.string().default(''), // Lystloc → HelpDesk Pro location push (blank = off)
  // Lystloc's own API (site-visit check-ins); key from Lystloc, server only
  LYSTLOC_API_BASE: z.string().default('https://api.lystloc.com'),
  LYSTLOC_API_KEY: z.string().default(''),
  // If Lystloc gives a separate key for these APIs (blank = use LYSTLOC_API_KEY)
  LYSTLOC_LIVE_API_KEY: z.string().default(''),
  LYSTLOC_CUSTOMER_API_KEY: z.string().default(''),
  RUNO_ENABLED: bool(false),
  RUNO_API_BASE: z.string().default('https://api.runo.in/v1'),
  RUNO_API_KEY: z.string().default(''),
  RUNO_TIMEOUT_SECONDS: int(15),
  RUNO_ACCOUNT_KEY: z.string().default(''),
  RUNO_DAILY_REQUEST_BUDGET: int(0),
  RUNO_QUOTA_HEADROOM: int(0),
  RUNO_BURST_REQUEST_BUDGET: int(8),
  RUNO_HISTORY_START_DATE: z.string().default(''),
  RUNO_SYNC_OVERLAP_DAYS: int(2),
  RUNO_AUTO_SYNC: bool(false),
  LOCATION_KEEP_DAYS: int(90),

  // Email from the customer page.
  // Microsoft 365 (recommended): app registration with Mail.Send → MS_TENANT_ID / MS_CLIENT_ID / MS_CLIENT_SECRET
  MS_TENANT_ID: z.string().default(''),
  MS_CLIENT_ID: z.string().default(''),
  MS_CLIENT_SECRET: z.string().default(''),
  // Or any SMTP server (Gmail: smtp.gmail.com, 587, an App Password)
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: int(587),
  SMTP_SECURE: bool(false), // true for port 465
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  MAIL_FROM: z.string().default(''), // e.g. Dreamzcraft IT Helpdesk <it.helpdesk@dreamzcraft.net>; blank = SMTP_USER
  MAIL_FROM_EXTRA: z.string().default(''), // other "From" addresses the mail server allows, comma separated
});

export type ErpnextSettings = {
  url: string;
  apiKey: string;
  apiSecret: string;
  timeoutSeconds: number;
  pageSize: number;
  overlapMinutes: number;
  syncContacts: boolean;
  syncSites: boolean;
  holidayLists: string[];
  timezone: string; // ERPNext stores 'modified' in this local time
};

export type Config = {
  env: 'development' | 'production' | 'test';
  port: number;
  databaseUrl: string;
  sessionSecret: string;
  cookieSecure: boolean;
  uploadDir: string;
  vapid: { publicKey: string; privateKey: string; subject: string };
  maxUploadBytes: number;
  trustProxy: boolean;
  timezone: string;
  erpnext: ErpnextSettings;
  mail: { host: string; port: number; secure: boolean; user: string; pass: string; from: string[]; graph: { tenantId: string; clientId: string; clientSecret: string } | null };
  tiles: { url: string; attribution: string; maxZoom: number };
  lystloc: { base: string; apiKey: string; timezone: string; liveApiKey: string; customerApiKey: string };
  runo: { enabled: boolean; base: string; apiKey: string; timeoutSeconds: number; accountKey: string; dailyBudget: number; quotaHeadroom: number; burstBudget: number; historyStartDate: string; overlapDays: number; autoSync: boolean };
  maps: { routingUrl: string; timeoutSeconds: number; roadFactor: number; publicUrl: string; locationApiKey: string; keepDays: number };
};

function readDotEnv(path = '.env'): void {
  if (!existsSync(path)) return;
  const values = parseEnv(readFileSync(path, 'utf8'));
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] === undefined && value !== undefined) process.env[key] = value;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid settings in .env:\n${problems}`);
  }
  const e = parsed.data;

  return {
    env: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    sessionSecret: e.SESSION_SECRET || (e.NODE_ENV === 'test' ? 'test-only-session-secret-not-for-real-use' : ''),
    cookieSecure: e.COOKIE_SECURE,
    uploadDir: e.UPLOAD_DIR,
    vapid: { publicKey: e.VAPID_PUBLIC_KEY, privateKey: e.VAPID_PRIVATE_KEY, subject: e.VAPID_SUBJECT },
    maxUploadBytes: Math.max(1, Math.min(e.MAX_UPLOAD_MB, 200)) * 1024 * 1024,
    trustProxy: e.TRUST_PROXY,
    timezone: e.APP_TIMEZONE,
    mail: {
      host: e.SMTP_HOST.trim(),
      port: e.SMTP_PORT,
      secure: e.SMTP_SECURE,
      user: e.SMTP_USER.trim(),
      pass: e.SMTP_PASS,
      graph: e.MS_TENANT_ID.trim() && e.MS_CLIENT_ID.trim() && e.MS_CLIENT_SECRET ? { tenantId: e.MS_TENANT_ID.trim(), clientId: e.MS_CLIENT_ID.trim(), clientSecret: e.MS_CLIENT_SECRET } : null,
      from: [e.MAIL_FROM.trim() || e.SMTP_USER.trim(), ...e.MAIL_FROM_EXTRA.split(',').map((x) => x.trim())].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i),
    },
    tiles: { url: e.MAP_TILE_URL.trim(), attribution: e.MAP_TILE_ATTRIBUTION, maxZoom: e.MAP_TILE_MAX_ZOOM },
    lystloc: { base: e.LYSTLOC_API_BASE.trim(), apiKey: e.LYSTLOC_API_KEY.trim(), timezone: e.APP_TIMEZONE, liveApiKey: e.LYSTLOC_LIVE_API_KEY.trim() || e.LYSTLOC_API_KEY.trim(), customerApiKey: e.LYSTLOC_CUSTOMER_API_KEY.trim() || e.LYSTLOC_API_KEY.trim() },
    runo: { enabled: e.RUNO_ENABLED, base: e.RUNO_API_BASE.replace(/\/+$/, ''), apiKey: e.RUNO_API_KEY, timeoutSeconds: Math.max(1, Math.min(e.RUNO_TIMEOUT_SECONDS, 120)), accountKey: e.RUNO_ACCOUNT_KEY.trim(), dailyBudget: Math.max(0, Math.min(e.RUNO_DAILY_REQUEST_BUDGET, 5000)), quotaHeadroom: Math.max(0, Math.min(e.RUNO_QUOTA_HEADROOM, 5000)), burstBudget: Math.max(1, Math.min(e.RUNO_BURST_REQUEST_BUDGET, 10)), historyStartDate: e.RUNO_HISTORY_START_DATE, overlapDays: Math.max(0, Math.min(e.RUNO_SYNC_OVERLAP_DAYS, 30)), autoSync: e.RUNO_AUTO_SYNC },
    maps: {
      routingUrl: e.ROUTING_URL.replace(/\/+$/, ''),
      timeoutSeconds: Math.max(2, e.ROUTING_TIMEOUT_SECONDS),
      roadFactor: Math.min(3, Math.max(1, Number(e.ROAD_FACTOR) || 1.3)),
      publicUrl: e.PUBLIC_URL.replace(/\/+$/, ''),
      locationApiKey: e.LOCATION_API_KEY,
      keepDays: Math.max(7, e.LOCATION_KEEP_DAYS),
    },
    erpnext: {
      url: e.ERPNEXT_URL.replace(/\/+$/, ''),
      apiKey: e.ERPNEXT_API_KEY,
      apiSecret: e.ERPNEXT_API_SECRET,
      timeoutSeconds: Math.max(5, e.ERPNEXT_TIMEOUT_SECONDS),
      pageSize: Math.max(1, e.ERPNEXT_PAGE_SIZE),
      overlapMinutes: Math.max(0, e.ERPNEXT_SYNC_OVERLAP_MINUTES),
      syncContacts: e.ERPNEXT_SYNC_CONTACTS,
      syncSites: e.ERPNEXT_SYNC_SITES,
      holidayLists: e.ERPNEXT_HOLIDAY_LISTS.split(',').map((n) => n.trim()).filter(Boolean),
      timezone: e.APP_TIMEZONE,
    },
  };
}

/** The web server needs a strong secret to sign login cookies. */
export function assertSessionSecret(config: Config): void {
  if (config.env !== 'test' && config.sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET in .env must be at least 32 characters. Generate one with: npm run secret');
  }
}

readDotEnv();
