/** Engineer Performance settings (Admin only to change). Stored in app_settings as perf_* keys. */
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { appSettings, CALL_STATUSES } from '../db/schema.js';
import { invalid } from '../lib/errors.js';

export type PerfSettings = {
  lystlocEnabled: boolean;
  checkinSource: 'push' | 'erpnext' | 'lystloc' | 'both';
  erpnextDeviceFilter: string; // ERPNext Employee Checkin device_id must contain this (blank = all with GPS)
  geofenceM: number; // used when "each site's own radius" is off, or a site has none
  useSiteGeofence: boolean;
  matchWindowH: number; // check-in counts for a visit from this many hours before the slot to after it
  recoverArrival: boolean; // fill a missing "Reached" from a VERIFIED check-in (kept separately)
  workingDays: 'business-hours' | 'active-days';
  assignedStatuses: string[];
  categoryLevel: 'category' | 'subcategory';
  minSample: number;
  defaultPeriod: 'this-month' | 'last-30-days' | 'last-month';
  livePollMin: number; // Lystloc live tracking: every N minutes (0 = off)
  keepDays: number; // Lystloc events older than this are deleted (the visit's verification stays)
};

const DEFAULTS: PerfSettings = {
  lystlocEnabled: true,
  checkinSource: 'push',
  erpnextDeviceFilter: '',
  geofenceM: 200,
  useSiteGeofence: true,
  matchWindowH: 3,
  recoverArrival: true,
  workingDays: 'business-hours',
  assignedStatuses: CALL_STATUSES.filter((s) => s !== 'Cancelled'),
  categoryLevel: 'category',
  minSample: 5,
  defaultPeriod: 'this-month',
  keepDays: 400,
  livePollMin: 2,
};

const KEY: Record<keyof PerfSettings, string> = {
  lystlocEnabled: 'perf_lystloc_enabled',
  checkinSource: 'perf_checkin_source',
  erpnextDeviceFilter: 'perf_erpnext_device_filter',
  geofenceM: 'perf_geofence_m',
  useSiteGeofence: 'perf_use_site_geofence',
  matchWindowH: 'perf_match_window_h',
  recoverArrival: 'perf_recover_arrival',
  workingDays: 'perf_working_days',
  assignedStatuses: 'perf_assigned_statuses',
  categoryLevel: 'perf_category_level',
  minSample: 'perf_min_sample',
  defaultPeriod: 'perf_default_period',
  keepDays: 'perf_keep_days',
  livePollMin: 'perf_live_poll_min',
};

export async function getPerfSettings(db: Db): Promise<PerfSettings> {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, Object.values(KEY)));
  const v = new Map(rows.map((r) => [r.key, r.value]));
  const get = (k: keyof PerfSettings) => v.get(KEY[k]);
  const num = (k: keyof PerfSettings, d: number, lo: number, hi: number) => {
    const n = Number(get(k));
    return Number.isFinite(n) && n >= lo && n <= hi ? n : d;
  };
  const statuses = (get('assignedStatuses') ?? '').split(',').map((s) => s.trim()).filter((s) => (CALL_STATUSES as readonly string[]).includes(s));
  return {
    lystlocEnabled: (get('lystlocEnabled') ?? 'true') === 'true',
    checkinSource: (['push', 'erpnext', 'lystloc', 'both'] as const).find((x) => x === get('checkinSource')) ?? DEFAULTS.checkinSource,
    erpnextDeviceFilter: get('erpnextDeviceFilter') ?? '',
    geofenceM: num('geofenceM', 200, 50, 2000),
    useSiteGeofence: (get('useSiteGeofence') ?? 'true') === 'true',
    matchWindowH: num('matchWindowH', 3, 0, 12),
    recoverArrival: (get('recoverArrival') ?? 'true') === 'true',
    workingDays: get('workingDays') === 'active-days' ? 'active-days' : 'business-hours',
    assignedStatuses: statuses.length ? statuses : DEFAULTS.assignedStatuses,
    categoryLevel: get('categoryLevel') === 'subcategory' ? 'subcategory' : 'category',
    minSample: num('minSample', 5, 1, 100),
    defaultPeriod: (['this-month', 'last-30-days', 'last-month'] as const).find((x) => x === get('defaultPeriod')) ?? 'this-month',
    keepDays: num('keepDays', 400, 30, 3650),
    livePollMin: num('livePollMin', 2, 0, 60),
  };
}

const schema = z.object({
  lystlocEnabled: z.boolean(),
  checkinSource: z.enum(['push', 'erpnext', 'lystloc', 'both']),
  erpnextDeviceFilter: z.string().max(60).default(''),
  geofenceM: z.number().int(),
  useSiteGeofence: z.boolean(),
  matchWindowH: z.number(),
  recoverArrival: z.boolean(),
  workingDays: z.enum(['business-hours', 'active-days']),
  assignedStatuses: z.array(z.string()),
  categoryLevel: z.enum(['category', 'subcategory']),
  minSample: z.number().int(),
  defaultPeriod: z.enum(['this-month', 'last-30-days', 'last-month']),
  keepDays: z.number().int(),
  livePollMin: z.number().int().optional().default(2),
});

export async function savePerfSettings(db: Db, raw: unknown) {
  const p = schema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: `Settings are not valid: ${p.error.issues[0]?.path.join('.') ?? ''} ${p.error.issues[0]?.message ?? ''}`.trim() });
  const i = p.data;
  const f: Record<string, string> = {};
  if (i.geofenceM < 50 || i.geofenceM > 2000) f.geofenceM = 'Between 50 and 2000 m.';
  if (i.matchWindowH < 0 || i.matchWindowH > 12) f.matchWindowH = 'Between 0 and 12 hours.';
  if (i.minSample < 1 || i.minSample > 100) f.minSample = 'Between 1 and 100 visits.';
  if (i.livePollMin < 0 || i.livePollMin > 60) f.livePollMin = 'Between 0 (off) and 60 minutes.';
  if (i.keepDays < 30 || i.keepDays > 3650) f.keepDays = 'Between 30 and 3650 days.';
  const statuses = i.assignedStatuses.filter((s) => (CALL_STATUSES as readonly string[]).includes(s) && s !== 'Cancelled');
  if (!statuses.length) f.assignedStatuses = 'Choose at least one status.';
  if (/[<>]/.test(i.erpnextDeviceFilter)) f.erpnextDeviceFilter = 'Do not use < or >.';
  if (Object.keys(f).length) throw invalid(f);
  const values: Record<string, string> = {
    [KEY.lystlocEnabled]: String(i.lystlocEnabled),
    [KEY.checkinSource]: i.checkinSource,
    [KEY.erpnextDeviceFilter]: i.erpnextDeviceFilter.trim(),
    [KEY.geofenceM]: String(i.geofenceM),
    [KEY.useSiteGeofence]: String(i.useSiteGeofence),
    [KEY.matchWindowH]: String(i.matchWindowH),
    [KEY.recoverArrival]: String(i.recoverArrival),
    [KEY.workingDays]: i.workingDays,
    [KEY.assignedStatuses]: statuses.join(','),
    [KEY.categoryLevel]: i.categoryLevel,
    [KEY.minSample]: String(i.minSample),
    [KEY.defaultPeriod]: i.defaultPeriod,
    [KEY.keepDays]: String(i.keepDays),
    [KEY.livePollMin]: String(i.livePollMin),
  };
  await db.transaction(async (tx) => {
    for (const [key, value] of Object.entries(values)) {
      await tx.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
    }
  });
  return getPerfSettings(db);
}
