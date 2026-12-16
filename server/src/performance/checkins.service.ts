/**
 * Lystloc check-ins → visit verification.
 *
 * Where check-ins come from (Settings → Engineer Performance → source):
 *  - push:    POST /api/integrations/lystloc/events with X-Api-Key (our documented format; n8n or a script maps Lystloc into it)
 *  - erpnext: ERPNext "Employee Checkin" (Lystloc is already synced there), read through the ERPNext API
 *  - Lystloc's own API: not wired — its API contract is not available (see lystloc-adapter.ts)
 *
 * Matching (one check-in → at most one visit):
 *  engineer identity → visits of that engineer on that day (scheduled date, a "left pending" day, or a visit in progress)
 *  → inside the time window around the slot → distance to the site pin.
 *  One candidate: matched. Several: matched only if exactly one site is inside its geofence, else NEEDS_REVIEW.
 *
 * Verification per engineer per visit: VERIFIED (check-in within the geofence), FLAGGED (outside),
 * UNVERIFIED (no GPS on the check-in or no pin on the site), NEEDS_REVIEW (could not tell visits apart).
 * An admin's review wins over the automatic status and is written on the visit's timeline.
 * A verified check-in may fill a missing "Reached" (kept separately as recovered, never over the engineer's own time).
 * Check-ins never stand in for "work started" or "work completed".
 */
import { and, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import {
  callActivities,
  callEngineers,
  callVisitDays,
  engineers,
  lystlocEvents,
  serviceCalls,
  sites,
  users,
  visitVerifications,
  type VerificationStatus,
} from '../db/schema.js';
import { level, type Access } from '../auth/permissions.js';
import { ErpnextClient, ErpnextError, type FetchFn } from '../erpnext/client.js';
import type { ErpnextSettings } from '../config.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { metresBetween } from '../maps/geo.js';
import { getPerfSettings, type PerfSettings } from './settings.js';
import { fetchLystlocDay, LystlocError, type LystlocRaw, type LystlocSettings } from './lystloc-adapter.js';

type Viewer = { userId: number; access: Access };
const RANK: Record<VerificationStatus, number> = { VERIFIED: 4, FLAGGED: 3, UNVERIFIED: 2, NEEDS_REVIEW: 1 };

// ---- Time helpers (the app's timezone, e.g. Asia/Kolkata) --------------------------------

export const dayIn = (tz: string, at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
/** Minutes the zone is ahead of UTC at that moment. */
function offsetMin(tz: string, at: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - at.getTime()) / 60_000);
}
/** "2026-12-16" + "10:30" in the zone → a Date. */
export function zoned(tz: string, day: string, hhmm: string) {
  const guess = new Date(`${day}T${hhmm.length === 5 ? `${hhmm}:00` : hhmm}Z`);
  return new Date(guess.getTime() - offsetMin(tz, guess) * 60_000);
}

// ---- Ingest -------------------------------------------------------------------------------

type InEvent = { externalId: string; employeeRef: string; type: 'check_in' | 'check_out'; at: Date; latitude: number | null; longitude: number | null; accuracyM: number | null; raw: Record<string, unknown> };

export async function engineerMap(db: Db, refs: string[]) {
  const ids = [...new Set(refs.map((r) => r.trim().toLowerCase()).filter(Boolean))];
  if (!ids.length) return new Map<string, number>();
  const rows = await db
    .select({ id: engineers.id, lystloc: engineers.lystlocEmployeeId, erp: engineers.erpnextEmployeeId })
    .from(engineers)
    .where(and(isNull(engineers.deletedAt), sql`(lower(${engineers.lystlocEmployeeId}) in ${ids} or lower(${engineers.erpnextEmployeeId}) in ${ids})`));
  const m = new Map<string, number>();
  for (const r of rows) {
    if (r.erp) m.set(r.erp.toLowerCase(), r.id);
    if (r.lystloc) m.set(r.lystloc.toLowerCase(), r.id); // the Lystloc ID wins
  }
  return m;
}

/** Saves new events (duplicates by source + event id are skipped), then matches them. */
async function saveEvents(db: Db, source: 'push' | 'erpnext' | 'lystloc', list: InEvent[], tz: string) {
  const s = await getPerfSettings(db);
  const map = await engineerMap(db, list.map((e) => e.employeeRef));
  let added = 0;
  const newIds: number[] = [];
  const unknown = new Set<string>();
  for (const e of list) {
    const engineerId = map.get(e.employeeRef.trim().toLowerCase()) ?? null;
    if (!engineerId) unknown.add(e.employeeRef);
    const [row] = await db
      .insert(lystlocEvents)
      .values({
        source,
        externalId: e.externalId,
        employeeRef: e.employeeRef.slice(0, 140),
        engineerId,
        eventType: e.type,
        eventAt: e.at,
        latitude: e.latitude,
        longitude: e.longitude,
        accuracyM: e.accuracyM,
        raw: e.raw,
        matchStatus: engineerId ? 'PENDING' : 'UNKNOWN_ENGINEER',
      })
      .onConflictDoNothing({ target: [lystlocEvents.source, lystlocEvents.externalId] })
      .returning({ id: lystlocEvents.id });
    if (row) {
      added++;
      newIds.push(row.id);
    }
  }
  // Check-ins first, so a check-out can follow its check-in
  const fresh = newIds.length ? await db.select().from(lystlocEvents).where(inArray(lystlocEvents.id, newIds)) : [];
  fresh.sort((a, b) => (a.eventType === b.eventType ? a.eventAt.getTime() - b.eventAt.getTime() : a.eventType === 'check_in' ? -1 : 1));
  for (const ev of fresh) if (ev.engineerId) await matchEvent(db, ev.id, s, tz);
  return { received: list.length, added, duplicates: list.length - added, unknownEmployeeIds: [...unknown] };
}

const pushSchema = z.object({
  events: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]).transform(String),
        employeeId: z.string().min(1).max(140),
        type: z.enum(['check_in', 'check_out', 'IN', 'OUT', 'in', 'out']),
        time: z.string().datetime({ offset: true }),
        latitude: z.number().min(-90).max(90).nullable().optional(),
        longitude: z.number().min(-180).max(180).nullable().optional(),
        accuracyM: z.number().nonnegative().max(100_000).nullable().optional(),
      }),
    )
    .min(1)
    .max(2000),
});

/** POST /api/integrations/lystloc/events — our documented format (any mapper can send it). */
export async function ingestPushedCheckins(db: Db, raw: unknown, tz: string) {
  const s = await getPerfSettings(db);
  if (!s.lystlocEnabled) throw new HttpError(409, 'Lystloc integration is turned off (Settings → Engineer Performance).');
  if (s.checkinSource !== 'push' && s.checkinSource !== 'both') throw new HttpError(409, `Check-ins are set to come from ${s.checkinSource === 'erpnext' ? 'ERPNext' : 'the Lystloc API'}. Change the source to "push" or "both" to send them here.`);
  const p = pushSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: `Expected { events: [{ id, employeeId, type: "check_in"|"check_out", time (ISO with offset), latitude?, longitude?, accuracyM? }] }. ${p.error.issues[0]?.path.join('.') ?? ''} ${p.error.issues[0]?.message ?? ''}`.trim() });
  const now = Date.now();
  const list: InEvent[] = [];
  let skipped = 0;
  for (const e of p.data.events) {
    const at = new Date(e.time);
    if (at.getTime() > now + 5 * 60_000) {
      skipped++; // from the future: clock is wrong
      continue;
    }
    const hasGps = e.latitude != null && e.longitude != null;
    list.push({
      externalId: e.id.slice(0, 140),
      employeeRef: e.employeeId,
      type: /^(check_in|in)$/i.test(e.type) ? 'check_in' : 'check_out',
      at,
      latitude: hasGps ? e.latitude! : null,
      longitude: hasGps ? e.longitude! : null,
      accuracyM: e.accuracyM ?? null,
      raw: e as unknown as Record<string, unknown>,
    });
  }
  return { ...(await saveEvents(db, 'push', list, tz)), skippedFuture: skipped };
}

/** Reads ERPNext Employee Checkin (where Lystloc check-ins are synced) since the last run. */
export async function syncErpnextCheckins(db: Db, erp: ErpnextSettings, fetchFn: FetchFn | undefined, sleep: ((ms: number) => Promise<void>) | undefined, tz: string, sinceDay?: string) {
  const s = await getPerfSettings(db);
  if (!s.lystlocEnabled) throw new HttpError(409, 'Lystloc integration is turned off (Settings → Engineer Performance).');
  if (s.checkinSource !== 'erpnext' && s.checkinSource !== 'both') throw new HttpError(409, 'Check-ins are not set to come from ERPNext. Change the source to "erpnext" or "both" to read ERPNext.');
  const client = new ErpnextClient(erp, fetchFn, sleep);
  if (!client.isConfigured()) throw new HttpError(400, 'ERPNext is not configured. Add ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET to .env.');
  const [last] = await db.select({ at: sql<Date | null>`max(${lystlocEvents.eventAt})` }).from(lystlocEvents).where(eq(lystlocEvents.source, 'erpnext'));
  const from = sinceDay ?? dayIn(tz, new Date((last?.at ? new Date(last.at).getTime() : Date.now() - 6 * 86_400_000) - 86_400_000));
  const filters: unknown[] = [['time', '>=', `${from} 00:00:00`]];
  if (s.erpnextDeviceFilter) filters.push(['device_id', 'like', `%${s.erpnextDeviceFilter}%`]);
  const base = ['name', 'employee', 'time', 'log_type', 'device_id'];
  const rows: Record<string, unknown>[] = [];
  let gpsFields = true;
  try {
    for await (const r of client.list('Employee Checkin', [...base, 'latitude', 'longitude'], filters, 'time asc')) rows.push(r);
  } catch (err) {
    // Older HRMS has no latitude/longitude on Employee Checkin: read without them (those check-ins stay UNVERIFIED)
    if (err instanceof ErpnextError && /latitude|longitude|Field not permitted|Unknown column/i.test(err.message)) {
      gpsFields = false;
      rows.length = 0;
      for await (const r of client.list('Employee Checkin', base, filters, 'time asc')) rows.push(r);
    } else if (err instanceof ErpnextError) throw new HttpError(502, `ERPNext: ${err.message}`);
    else throw err;
  }
  const list: InEvent[] = [];
  let skipped = 0;
  for (const r of rows) {
    const logType = String(r.log_type ?? '').toUpperCase();
    const time = String(r.time ?? '');
    const m = time.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/);
    if (!m || (logType !== 'IN' && logType !== 'OUT') || !r.employee || !r.name) {
      skipped++; // no IN/OUT or no time: cannot be used (never guessed)
      continue;
    }
    const lat = r.latitude == null || r.latitude === '' ? null : Number(r.latitude);
    const lng = r.longitude == null || r.longitude === '' ? null : Number(r.longitude);
    const gps = lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    list.push({
      externalId: String(r.name).slice(0, 140),
      employeeRef: String(r.employee),
      type: logType === 'IN' ? 'check_in' : 'check_out',
      at: zoned(tz, m[1]!, m[2]!),
      latitude: gps ? lat : null,
      longitude: gps ? lng : null,
      accuracyM: null,
      raw: r,
    });
  }
  const result = await saveEvents(db, 'erpnext', list, tz);
  await rematch(db, tz, { days: 3 });
  return { ...result, from, skippedNoInOut: skipped, gpsFields };
}

/** Site-visit check-ins straight from Lystloc's API, day by day (at most 7 days a run). */
export async function syncLystlocCheckins(
  db: Db,
  ls: LystlocSettings,
  fetchFn: Parameters<typeof fetchLystlocDay>[2] | undefined,
  tz: string,
  range: { from?: string; to?: string } = {},
  onDay?: (list: LystlocRaw[], day: string) => Promise<unknown>, // also keep the attendance day
) {
  const s = await getPerfSettings(db);
  if (!s.lystlocEnabled) throw new HttpError(409, 'Lystloc integration is turned off (Settings → Engineer Performance).');
  if (s.checkinSource !== 'lystloc') throw new HttpError(409, 'Check-ins are not set to come from the Lystloc API. Change the source to "lystloc".');
  if (!ls.apiKey) throw new HttpError(400, 'Lystloc API key is not set. Add LYSTLOC_API_KEY to .env and restart.');
  const today = dayIn(tz, new Date());
  const to = range.to && range.to <= today ? range.to : today;
  const from = range.from ?? dayIn(tz, new Date(Date.now() - 86_400_000)); // yesterday + today: late check-outs
  if (from > to) throw invalid({ from: 'The start date is after the end date.' });
  const days: string[] = [];
  for (let d = from; d <= to && days.length < 7; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) days.push(d);
  if (days.at(-1) !== to) throw invalid({ from: 'At most 7 days at a time.' });
  const list: InEvent[] = [];
  let employees = 0;
  let format = '';
  for (const day of days) {
    let got: Awaited<ReturnType<typeof fetchLystlocDay>>;
    try {
      got = await fetchLystlocDay(ls, day, fetchFn);
    } catch (err) {
      if (err instanceof LystlocError) throw new HttpError(502, err.message);
      throw err;
    }
    if (onDay) await onDay(got.list, day);
    employees = Math.max(employees, got.employees);
    format = got.format;
    for (const r of got.rows) {
      list.push({ externalId: r.externalId, employeeRef: r.employeeId, type: r.type, at: zoned(tz, r.day, r.time), latitude: r.latitude, longitude: r.longitude, accuracyM: null, raw: r.raw });
    }
  }
  const result = await saveEvents(db, 'lystloc', list, tz);
  await rematch(db, tz, { days: 3 });
  return { ...result, from, to, days: days.length, employees, format };
}

// ---- Matching -------------------------------------------------------------------------------

type Candidate = { callId: number; callNo: string; siteLat: number | null; siteLng: number | null; geofenceM: number };

async function candidatesFor(db: Db, engineerId: number, at: Date, tz: string, windowH: number): Promise<Candidate[]> {
  const day = dayIn(tz, at);
  const rows = await db
    .select({
      callId: serviceCalls.id,
      callNo: serviceCalls.callNo,
      scheduledDate: serviceCalls.scheduledDate,
      slotStart: serviceCalls.slotStart,
      slotEnd: serviceCalls.slotEnd,
      completedAt: serviceCalls.completedAt,
      siteLat: sites.latitude,
      siteLng: sites.longitude,
      geofenceM: sites.geofenceM,
    })
    .from(callEngineers)
    .innerJoin(serviceCalls, eq(serviceCalls.id, callEngineers.callId))
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .where(
      and(
        eq(callEngineers.engineerId, engineerId),
        isNull(serviceCalls.deletedAt),
        ne(serviceCalls.status, 'Cancelled'),
        or(
          eq(serviceCalls.scheduledDate, day),
          sql`exists (select 1 from ${callVisitDays} v where v.call_id = ${serviceCalls.id} and v.visit_date = ${day})`,
          sql`(${serviceCalls.startedAt} is not null and (${serviceCalls.startedAt} at time zone ${tz})::date <= ${day}::date and (${serviceCalls.completedAt} is null or (${serviceCalls.completedAt} at time zone ${tz})::date >= ${day}::date))`,
        ),
      ),
    );
  return rows
    .filter((r) => {
      if (r.completedAt && at.getTime() > r.completedAt.getTime() + 30 * 60_000) return false; // after the job was finished
      if (r.scheduledDate === day && r.slotStart && r.slotEnd) {
        const from = zoned(tz, day, r.slotStart).getTime() - windowH * 3_600_000;
        const to = zoned(tz, day, r.slotEnd).getTime() + windowH * 3_600_000;
        if (at.getTime() < from || at.getTime() > to) return false;
      }
      return true;
    })
    .map((r) => ({ callId: r.callId, callNo: r.callNo, siteLat: r.siteLat, siteLng: r.siteLng, geofenceM: r.geofenceM }));
}

const distanceOf = (ev: { latitude: number | null; longitude: number | null }, c: { siteLat: number | null; siteLng: number | null }) =>
  ev.latitude != null && ev.longitude != null && c.siteLat != null && c.siteLng != null ? Math.round(metresBetween({ lat: ev.latitude, lng: ev.longitude }, { lat: c.siteLat, lng: c.siteLng })) : null;
const fenceOf = (s: PerfSettings, c: { geofenceM: number }) => (s.useSiteGeofence ? c.geofenceM : s.geofenceM);

/** Matches one event to a visit and refreshes the affected verifications. */
export async function matchEvent(db: Db, eventId: number, s: PerfSettings, tz: string) {
  const [ev] = await db.select().from(lystlocEvents).where(eq(lystlocEvents.id, eventId)).limit(1);
  if (!ev || !ev.engineerId || ev.matchedBy) return; // linked by hand: left alone
  const before = new Set<number>([...(ev.callId ? [ev.callId] : []), ...ev.candidates]);
  let set: Partial<typeof lystlocEvents.$inferInsert>;

  // A check-out follows the same engineer's last matched check-in that day
  let followed: Candidate | null = null;
  if (ev.eventType === 'check_out') {
    const day = dayIn(tz, ev.eventAt);
    const [prev] = await db
      .select({ callId: lystlocEvents.callId })
      .from(lystlocEvents)
      .where(and(eq(lystlocEvents.engineerId, ev.engineerId), eq(lystlocEvents.eventType, 'check_in'), eq(lystlocEvents.matchStatus, 'MATCHED'), lte(lystlocEvents.eventAt, ev.eventAt), gte(lystlocEvents.eventAt, zoned(tz, day, '00:00'))))
      .orderBy(desc(lystlocEvents.eventAt))
      .limit(1);
    if (prev?.callId) {
      const [c] = await db.select({ callId: serviceCalls.id, callNo: serviceCalls.callNo, siteLat: sites.latitude, siteLng: sites.longitude, geofenceM: sites.geofenceM }).from(serviceCalls).innerJoin(sites, eq(sites.id, serviceCalls.siteId)).where(eq(serviceCalls.id, prev.callId)).limit(1);
      followed = c ?? null;
    }
  }
  const cands = followed ? [followed] : await candidatesFor(db, ev.engineerId, ev.eventAt, tz, s.matchWindowH);
  if (!cands.length) {
    set = { matchStatus: 'NO_VISIT', callId: null, distanceM: null, candidates: [], matchNote: 'No visit of this engineer on that day and time.' };
  } else if (cands.length === 1) {
    const c = cands[0]!;
    set = { matchStatus: 'MATCHED', callId: c.callId, distanceM: distanceOf(ev, c), candidates: [], matchNote: followed ? `Follows the check-in for ${c.callNo}.` : `Only visit that day: ${c.callNo}.` };
  } else {
    const inside = cands.filter((c) => {
      const d = distanceOf(ev, c);
      return d !== null && d <= fenceOf(s, c);
    });
    if (inside.length === 1) {
      const c = inside[0]!;
      set = { matchStatus: 'MATCHED', callId: c.callId, distanceM: distanceOf(ev, c), candidates: [], matchNote: `${cands.length} visits that day; only ${c.callNo} is within its geofence.` };
    } else {
      set = { matchStatus: 'NEEDS_REVIEW', callId: null, distanceM: null, candidates: cands.map((c) => c.callId), matchNote: `${cands.length} visits that day (${cands.map((c) => c.callNo).join(', ')}) — cannot tell which one.` };
    }
  }
  await db.update(lystlocEvents).set(set).where(eq(lystlocEvents.id, ev.id));
  const affected = new Set<number>([...before, ...(set.callId ? [set.callId] : []), ...(set.candidates ?? [])]);
  for (const callId of affected) await recomputeVerification(db, callId, ev.engineerId, s);
}

/** Verification of one engineer on one visit from its matched check-ins. An admin review wins. */
export async function recomputeVerification(db: Db, callId: number, engineerId: number, s?: PerfSettings) {
  const settings = s ?? (await getPerfSettings(db));
  const [site] = await db.select({ lat: sites.latitude, lng: sites.longitude, geofenceM: sites.geofenceM }).from(serviceCalls).innerJoin(sites, eq(sites.id, serviceCalls.siteId)).where(eq(serviceCalls.id, callId)).limit(1);
  if (!site) return;
  const fence = settings.useSiteGeofence ? site.geofenceM : settings.geofenceM;
  const matched = await db.select().from(lystlocEvents).where(and(eq(lystlocEvents.callId, callId), eq(lystlocEvents.engineerId, engineerId), eq(lystlocEvents.matchStatus, 'MATCHED'))).orderBy(lystlocEvents.eventAt);
  const review = await db
    .select({ id: lystlocEvents.id })
    .from(lystlocEvents)
    .where(and(eq(lystlocEvents.engineerId, engineerId), eq(lystlocEvents.matchStatus, 'NEEDS_REVIEW'), sql`${lystlocEvents.candidates} @> ${JSON.stringify([callId])}::jsonb`))
    .limit(1);
  const ins = matched.filter((e) => e.eventType === 'check_in');
  const outs = matched.filter((e) => e.eventType === 'check_out');
  const judge = (e: (typeof ins)[number]): { status: VerificationStatus; d: number | null } => {
    const d = distanceOf(e, { siteLat: site.lat, siteLng: site.lng });
    if (d === null) return { status: 'UNVERIFIED', d };
    return { status: d <= fence ? 'VERIFIED' : 'FLAGGED', d };
  };
  let auto: VerificationStatus | null = null;
  let chosen: (typeof ins)[number] | null = null;
  let dist: number | null = null;
  for (const e of ins) {
    const j = judge(e);
    if (!auto || RANK[j.status] > RANK[auto]) {
      auto = j.status;
      chosen = e;
      dist = j.d;
    }
  }
  if (!auto && review.length) auto = 'NEEDS_REVIEW';
  const [existing] = await db.select().from(visitVerifications).where(and(eq(visitVerifications.callId, callId), eq(visitVerifications.engineerId, engineerId))).limit(1);
  if (!auto) {
    // Nothing points at this visit any more: drop an automatic row, keep a reviewed one
    if (existing && !existing.reviewedBy) await db.delete(visitVerifications).where(eq(visitVerifications.id, existing.id));
    else if (existing) await db.update(visitVerifications).set({ autoStatus: 'UNVERIFIED', checkInEventId: null, checkOutEventId: null, distanceM: null, recoveredReachedAt: null, recoveredLeftAt: null, recoveryReason: '', updatedAt: new Date() }).where(eq(visitVerifications.id, existing.id));
    return;
  }
  const [ce] = await db.select({ reachedAt: callEngineers.reachedAt }).from(callEngineers).where(and(eq(callEngineers.callId, callId), eq(callEngineers.engineerId, engineerId))).limit(1);
  const recover = settings.recoverArrival && auto === 'VERIFIED' && chosen && ce && !ce.reachedAt;
  const lastOut = outs.at(-1) ?? null;
  const values = {
    autoStatus: auto,
    status: existing?.reviewedBy ? existing.status : auto,
    checkInEventId: chosen?.id ?? null,
    checkOutEventId: lastOut?.id ?? null,
    distanceM: dist,
    geofenceM: fence,
    recoveredReachedAt: recover ? chosen!.eventAt : null,
    recoveredLeftAt: lastOut?.eventAt ?? null,
    recoveryReason: recover ? `"Reached" was not tapped; arrival taken from the Lystloc check-in ${dist} m from the site pin (within ${fence} m).` : '',
    updatedAt: new Date(),
  };
  if (existing) await db.update(visitVerifications).set(values).where(eq(visitVerifications.id, existing.id));
  else await db.insert(visitVerifications).values({ callId, engineerId, ...values });
}

/** Re-runs matching for recent events that are not linked by hand (after visits were planned or moved). */
export async function rematch(db: Db, tz: string, opts: { days?: number; from?: string; to?: string } = {}) {
  const s = await getPerfSettings(db);
  const from = opts.from ? zoned(tz, opts.from, '00:00') : new Date(Date.now() - (opts.days ?? 3) * 86_400_000);
  const to = opts.to ? new Date(zoned(tz, opts.to, '00:00').getTime() + 86_400_000) : new Date(Date.now() + 86_400_000);
  // Unknown engineers may have been linked since
  const unknown = await db.select().from(lystlocEvents).where(and(eq(lystlocEvents.matchStatus, 'UNKNOWN_ENGINEER'), gte(lystlocEvents.eventAt, from), lte(lystlocEvents.eventAt, to)));
  if (unknown.length) {
    const map = await engineerMap(db, unknown.map((u) => u.employeeRef));
    for (const u of unknown) {
      const engineerId = map.get(u.employeeRef.toLowerCase());
      if (engineerId) await db.update(lystlocEvents).set({ engineerId, matchStatus: 'PENDING' }).where(eq(lystlocEvents.id, u.id));
    }
  }
  const list = await db
    .select({ id: lystlocEvents.id, type: lystlocEvents.eventType, at: lystlocEvents.eventAt })
    .from(lystlocEvents)
    .where(and(isNull(lystlocEvents.matchedBy), sql`${lystlocEvents.engineerId} is not null`, gte(lystlocEvents.eventAt, from), lte(lystlocEvents.eventAt, to)));
  list.sort((a, b) => (a.type === b.type ? a.at.getTime() - b.at.getTime() : a.type === 'check_in' ? -1 : 1));
  for (const e of list) await matchEvent(db, e.id, s, tz);
  return { rematched: list.length };
}

// ---- Review (Engineer Performance → Write) -------------------------------------------------

const mayReview = (v: Viewer) => v.access.isAdmin || level(v.access, 'Engineer Performance', 'write') === 'all';
const refuse = (v: Viewer) => new HttpError(403, `Not permitted: review visit checks. Your roles: ${v.access.roles.join(', ') || 'no role'}. Ask an Admin to allow Engineer Performance → Write.`);
async function nameOf(db: Db, userId: number) {
  const [u] = await db.select({ n: sql<string>`coalesce(nullif(${users.fullName}, ''), ${users.username})` }).from(users).where(eq(users.id, userId)).limit(1);
  return u?.n ?? 'Someone';
}

/** An admin marks a visit VERIFIED or FLAGGED (with a note), or puts it back to automatic. */
export async function reviewVisit(db: Db, callId: number, engineerId: number, raw: unknown, v: Viewer) {
  if (!mayReview(v)) throw refuse(v);
  const p = z.object({ status: z.enum(['VERIFIED', 'FLAGGED', 'AUTO']), note: z.string().default('') }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ status: 'Choose Verified, Flagged or Automatic.' });
  const note = p.data.note.trim().slice(0, 1000);
  if (p.data.status !== 'AUTO' && note.length < 5) throw invalid({ note: 'Write why (at least 5 characters) — it is kept for audit.' });
  const [team] = await db.select().from(callEngineers).where(and(eq(callEngineers.callId, callId), eq(callEngineers.engineerId, engineerId))).limit(1);
  if (!team) throw notFound('Engineer on this visit');
  const [eng] = await db.select({ name: engineers.engineerName }).from(engineers).where(eq(engineers.id, engineerId)).limit(1);
  const [existing] = await db.select().from(visitVerifications).where(and(eq(visitVerifications.callId, callId), eq(visitVerifications.engineerId, engineerId))).limit(1);
  const who = await nameOf(db, v.userId);
  if (p.data.status === 'AUTO') {
    if (existing) await db.update(visitVerifications).set({ status: existing.autoStatus, reviewedBy: null, reviewedAt: null, reviewNote: '', updatedAt: new Date() }).where(eq(visitVerifications.id, existing.id));
    await recomputeVerification(db, callId, engineerId);
    await db.insert(callActivities).values({ callId, activityType: 'System', message: `Visit check for ${eng?.name}: back to automatic (by ${who}).`, userId: v.userId });
  } else {
    const values = { status: p.data.status as VerificationStatus, reviewedBy: v.userId, reviewedAt: new Date(), reviewNote: note, updatedAt: new Date() };
    if (existing) await db.update(visitVerifications).set(values).where(eq(visitVerifications.id, existing.id));
    else await db.insert(visitVerifications).values({ callId, engineerId, autoStatus: 'UNVERIFIED', ...values });
    await db.insert(callActivities).values({ callId, activityType: 'System', message: `Visit check for ${eng?.name}: ${p.data.status} by ${who}${existing ? ` (automatic: ${existing.autoStatus})` : ''} — ${note}`, userId: v.userId });
  }
  const [row] = await db.select().from(visitVerifications).where(and(eq(visitVerifications.callId, callId), eq(visitVerifications.engineerId, engineerId))).limit(1);
  return row ?? null;
}

/** An admin links a check-in that could not be matched to one of that engineer's visits. */
export async function linkEvent(db: Db, eventId: number, raw: unknown, v: Viewer) {
  if (!mayReview(v)) throw refuse(v);
  const p = z.object({ callId: z.number().int().positive().nullable(), note: z.string().default('') }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ callId: 'Choose the visit.' });
  const note = p.data.note.trim().slice(0, 500);
  if (note.length < 5) throw invalid({ note: 'Write why (at least 5 characters) — it is kept for audit.' });
  const [ev] = await db.select().from(lystlocEvents).where(eq(lystlocEvents.id, eventId)).limit(1);
  if (!ev) throw notFound('Check-in');
  if (!ev.engineerId) throw new HttpError(409, `No engineer has the ID "${ev.employeeRef}". Add it as the engineer's Lystloc ID first.`);
  const old = new Set<number>([...(ev.callId ? [ev.callId] : []), ...ev.candidates]);
  const who = await nameOf(db, v.userId);
  if (p.data.callId === null) {
    await db.update(lystlocEvents).set({ matchStatus: 'NO_VISIT', callId: null, candidates: [], distanceM: null, matchedBy: v.userId, matchNote: `Not a visit (by ${who}): ${note}` }).where(eq(lystlocEvents.id, eventId));
  } else {
    const [team] = await db.select().from(callEngineers).where(and(eq(callEngineers.callId, p.data.callId), eq(callEngineers.engineerId, ev.engineerId))).limit(1);
    if (!team) throw invalid({ callId: 'That engineer is not on this visit.' });
    const [c] = await db.select({ callNo: serviceCalls.callNo, siteLat: sites.latitude, siteLng: sites.longitude }).from(serviceCalls).innerJoin(sites, eq(sites.id, serviceCalls.siteId)).where(eq(serviceCalls.id, p.data.callId)).limit(1);
    await db.update(lystlocEvents).set({ matchStatus: 'MATCHED', callId: p.data.callId, candidates: [], distanceM: c ? distanceOf(ev, c) : null, matchedBy: v.userId, matchNote: `Linked by ${who}: ${note}` }).where(eq(lystlocEvents.id, eventId));
    await db.insert(callActivities).values({ callId: p.data.callId, activityType: 'System', message: `Lystloc ${ev.eventType === 'check_in' ? 'check-in' : 'check-out'} linked to this visit by ${who} — ${note}`, userId: v.userId });
    old.add(p.data.callId);
  }
  for (const callId of old) await recomputeVerification(db, callId, ev.engineerId);
  const [row] = await db.select().from(lystlocEvents).where(eq(lystlocEvents.id, eventId)).limit(1);
  return row!;
}

/** What needs a look: flagged / needs-review visits and check-ins that matched no visit. */
export async function reviewQueue(db: Db, v: Viewer, tz: string, days = 30) {
  if (!mayReview(v)) throw refuse(v);
  const since = new Date(Date.now() - days * 86_400_000);
  const visits = await db
    .select({
      callId: visitVerifications.callId,
      engineerId: visitVerifications.engineerId,
      engineerName: engineers.engineerName,
      callNo: serviceCalls.callNo,
      siteName: sites.siteName,
      scheduledDate: serviceCalls.scheduledDate,
      status: visitVerifications.status,
      autoStatus: visitVerifications.autoStatus,
      distanceM: visitVerifications.distanceM,
      geofenceM: visitVerifications.geofenceM,
      reviewNote: visitVerifications.reviewNote,
    })
    .from(visitVerifications)
    .innerJoin(engineers, eq(engineers.id, visitVerifications.engineerId))
    .innerJoin(serviceCalls, eq(serviceCalls.id, visitVerifications.callId))
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .where(and(inArray(visitVerifications.status, ['FLAGGED', 'NEEDS_REVIEW']), gte(visitVerifications.updatedAt, since)))
    .orderBy(desc(visitVerifications.updatedAt))
    .limit(200);
  const events = await db
    .select({
      id: lystlocEvents.id,
      eventType: lystlocEvents.eventType,
      eventAt: lystlocEvents.eventAt,
      employeeRef: lystlocEvents.employeeRef,
      engineerId: lystlocEvents.engineerId,
      engineerName: engineers.engineerName,
      matchStatus: lystlocEvents.matchStatus,
      matchNote: lystlocEvents.matchNote,
      candidates: lystlocEvents.candidates,
      hasGps: sql<boolean>`${lystlocEvents.latitude} is not null`,
    })
    .from(lystlocEvents)
    .leftJoin(engineers, eq(engineers.id, lystlocEvents.engineerId))
    .where(and(inArray(lystlocEvents.matchStatus, ['NEEDS_REVIEW', 'NO_VISIT', 'UNKNOWN_ENGINEER']), isNull(lystlocEvents.matchedBy), gte(lystlocEvents.eventAt, since)))
    .orderBy(desc(lystlocEvents.eventAt))
    .limit(200);
  // Visits the admin can pick for each event (that engineer's visits that day)
  const options = new Map<number, { callId: number; callNo: string }[]>();
  for (const e of events) {
    if (!e.engineerId) continue;
    const c = await candidatesFor(db, e.engineerId, e.eventAt, tz, 24);
    options.set(e.id, c.map((x) => ({ callId: x.callId, callNo: x.callNo })));
  }
  return { visits, events: events.map((e) => ({ ...e, options: options.get(e.id) ?? [] })) };
}

/** Deletes old check-ins (the visits keep their verification status). */
export async function deleteOldCheckins(db: Db) {
  const s = await getPerfSettings(db);
  const r = await db.delete(lystlocEvents).where(lte(lystlocEvents.eventAt, new Date(Date.now() - s.keepDays * 86_400_000)));
  return r.rowCount ?? 0;
}
