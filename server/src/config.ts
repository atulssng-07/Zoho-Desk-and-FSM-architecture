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
  ERPNEXT_HOLIDAY_LISTS: z.string().default(''), // ERPNext Holiday List names, comma separated
});

export type ErpnextSettings = {
  url: string;
  apiKey: string;
  apiSecret: string;
  timeoutSeconds: number;
  pageSize: number;
  overlapMinutes: number;
  syncContacts: boolean;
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
    erpnext: {
      url: e.ERPNEXT_URL.replace(/\/+$/, ''),
      apiKey: e.ERPNEXT_API_KEY,
      apiSecret: e.ERPNEXT_API_SECRET,
      timeoutSeconds: Math.max(5, e.ERPNEXT_TIMEOUT_SECONDS),
      pageSize: Math.max(1, e.ERPNEXT_PAGE_SIZE),
      overlapMinutes: Math.max(0, e.ERPNEXT_SYNC_OVERLAP_MINUTES),
      syncContacts: e.ERPNEXT_SYNC_CONTACTS,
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
