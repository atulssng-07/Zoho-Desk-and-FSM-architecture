/**
 * Live tracking.
 *  - The engineer's phone sends GPS points while a trip is on (On the way → Reached).
 *  - Lystloc (or any tracker) can push points with an API key.
 *  - The coordinator's live map shows every engineer's last position and today's trail.
 *  - The customer's link shows the engineer only while on the way to them.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { todayIn } from '../assets/assets.service.js';
import type { Db } from '../db/client.js';
import { callActivities, callEngineers, contacts, customers, engineerLocations, engineers, lystlocAttendance, serviceCalls, sites, zones, type ServiceCall } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { notify } from '../notifications/notifications.service.js';
import { directionsLink, metresBetween, round6, type Point } from './geo.js';
import { roadDistance, routeLine } from './routing.js';
import { baseOf, distanceToSite, ensureClaim, getTravelSettings, type MapsDeps } from './travel.service.js';

type Ctx = { userId: number };
const MAX_ACCURACY_FOR_LAST = 500; // a worse fix is kept in the trail but does not move the marker
export const LIVE_MINUTES = 5;
export const TRACK_LIVE_MINUTES = 10;
const AVG_KMH = 30;

export const newTrackToken = () => randomBytes(24).toString('base64url');

async function myEngineer(db: Db, userId: number) {
  const [e] = await db.select().from(engineers).where(and(eq(engineers.userId, userId), isNull(engineers.deletedAt))).limit(1);
  if (!e) throw new HttpError(403, 'Your login is not linked to an engineer. Ask the office to link it (Users → Linked Engineer).');
  return e;
}

// ---- Saving points -------------------------------------------------------------------

const pointSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyM: z.number().nonnegative().max(100_000).nullable().optional(),
  speedKmh: z.number().min(0).max(400).nullable().optional(),
  heading: z.number().min(0).max(360).nullable().optional(),
  recordedAt: z.string().datetime({ offset: true }),
});
type InPoint = z.infer<typeof pointSchema>;

/** Keep points from the last 24 hours, not from the future (2 min clock slack). */
function usable(p: InPoint, now: number) {
  const t = Date.parse(p.recordedAt);
  return t <= now + 120_000 && t >= now - 86_400_000;
}

export async function savePoints(db: Db, engineerId: number, points: InPoint[], source: 'App' | 'Lystloc', callId: number | null) {
  const now = Date.now();
  const ok = points.filter((p) => usable(p, now)).sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
  if (!ok.length) return 0;
  await db.insert(engineerLocations).values(
    ok.map((p) => ({
      engineerId,
      latitude: round6(p.latitude),
      longitude: round6(p.longitude),
      accuracyM: p.accuracyM == null ? null : Math.round(p.accuracyM),
      speedKmh: p.speedKmh == null ? null : Math.round(p.speedKmh * 10) / 10,
      heading: p.heading == null ? null : Math.round(p.heading),
      recordedAt: new Date(p.recordedAt),
      source,
      callId,
    })),
  );
  const best = [...ok].reverse().find((p) => p.accuracyM == null || p.accuracyM <= MAX_ACCURACY_FOR_LAST);
  if (best) {
    const at = new Date(best.recordedAt);
    // Only move forward in time (a late Lystloc batch must not undo a newer app point)
    await db
      .update(engineers)
      .set({
        lastLatitude: round6(best.latitude),
        lastLongitude: round6(best.longitude),
        lastAccuracyM: best.accuracyM == null ? null : Math.round(best.accuracyM),
        lastSpeedKmh: best.speedKmh == null ? null : Math.round(best.speedKmh * 10) / 10,
        lastSeenAt: at,
        lastSource: source,
      })
      .where(and(eq(engineers.id, engineerId), sql`(${engineers.lastSeenAt} is null or ${engineers.lastSeenAt} < ${at})`));
  }
  return ok.length;
}

const appSchema = z.object({ points: z.array(pointSchema).min(1).max(500), callId: z.number().int().positive().nullable().optional() });

/** Engineer's phone: one or many points (the app sends a batch after being offline). */
export async function recordMyLocations(db: Db, raw: unknown, ctx: Ctx) {
  const parsed = appSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'Location data is not valid.' });
  const e = await myEngineer(db, ctx.userId);
  let callId = parsed.data.callId ?? null;
  if (callId) {
    const [on] = await db.select({ id: callEngineers.callId }).from(callEngineers).where(and(eq(callEngineers.callId, callId), eq(callEngineers.engineerId, e.id))).limit(1);
    if (!on) callId = null;
  }
  return { saved: await savePoints(db, e.id, parsed.data.points, 'App', callId) };
}

const pushSchema = z.object({
  points: z
    .array(
      z.object({
        employeeId: z.string().min(1).max(140),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        accuracyM: z.number().nonnegative().max(100_000).nullable().optional(),
        speedKmh: z.number().min(0).max(400).nullable().optional(),
        recordedAt: z.string().datetime({ offset: true }),
      }),
    )
    .min(1)
    .max(5000),
});

export function apiKeyMatches(given: string | undefined, expected: string) {
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Lystloc (or another tracker) pushes points. employeeId = Lystloc ID or ERPNext Employee ID. */
export async function ingestPushedLocations(db: Db, raw: unknown) {
  const parsed = pushSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: `Expected { points: [{ employeeId, latitude, longitude, recordedAt }] }. ${parsed.error.issues[0]?.message ?? ''}`.trim() });
  const ids = [...new Set(parsed.data.points.map((p) => p.employeeId.trim().toLowerCase()))];
  const rows = await db
    .select({ id: engineers.id, lystloc: engineers.lystlocEmployeeId, erp: engineers.erpnextEmployeeId })
    .from(engineers)
    .where(and(isNull(engineers.deletedAt), sql`(lower(${engineers.lystlocEmployeeId}) in ${ids} or lower(${engineers.erpnextEmployeeId}) in ${ids})`));
  const byId = new Map<string, number>();
  for (const r of rows) {
    if (r.erp) byId.set(r.erp.toLowerCase(), r.id);
    if (r.lystloc) byId.set(r.lystloc.toLowerCase(), r.id); // Lystloc ID wins
  }
  const groups = new Map<number, InPoint[]>();
  const unknown = new Set<string>();
  for (const p of parsed.data.points) {
    const engineerId = byId.get(p.employeeId.trim().toLowerCase());
    if (!engineerId) {
      unknown.add(p.employeeId);
      continue;
    }
    const list = groups.get(engineerId) ?? [];
    list.push({ latitude: p.latitude, longitude: p.longitude, accuracyM: p.accuracyM, speedKmh: p.speedKmh, recordedAt: p.recordedAt });
    groups.set(engineerId, list);
  }
  let saved = 0;
  for (const [engineerId, pts] of groups) saved += await savePoints(db, engineerId, pts, 'Lystloc', null);
  return { saved, unknownEmployeeIds: [...unknown] };
}

export async function deleteOldLocations(db: Db, keepDays: number) {
  const r = await db.delete(engineerLocations).where(lt(engineerLocations.recordedAt, new Date(Date.now() - keepDays * 86_400_000)));
  return r.rowCount ?? 0;
}

// ---- Trip: On the way → Reached --------------------------------------------------------

const tripSchema = z.object({
  action: z.enum(['start', 'reached', 'cancel']),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  accuracyM: z.number().nonnegative().max(100_000).nullable().optional(),
  confirm: z.boolean().optional(),
});

async function coordinatorOf(c: ServiceCall) {
  return [c.coordinatorId, c.createdBy].filter((v): v is number => !!v);
}

export async function tripAction(deps: MapsDeps, callId: number, raw: unknown, ctx: Ctx) {
  const { db } = deps;
  const parsed = tripSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'Trip data is not valid.' });
  const i = parsed.data;
  const e = await myEngineer(db, ctx.userId);
  const [c] = await db.select().from(serviceCalls).where(and(eq(serviceCalls.id, callId), isNull(serviceCalls.deletedAt))).limit(1);
  if (!c) throw notFound('Service call');
  const [me] = await db.select().from(callEngineers).where(and(eq(callEngineers.callId, callId), eq(callEngineers.engineerId, e.id))).limit(1);
  if (!me) throw new HttpError(403, 'You are not assigned to this call.');
  if (['Cancelled', 'Pending Assignment'].includes(c.status)) throw new HttpError(409, `This call is ${c.status}.`);
  if (c.status === 'Reschedule Required') throw new HttpError(409, 'This visit is waiting for a new date from the office.');
  const [site] = await db.select().from(sites).where(eq(sites.id, c.siteId)).limit(1);
  const now = new Date();
  const here: Point | null = i.latitude != null && i.longitude != null ? { lat: i.latitude, lng: i.longitude } : null;
  if (here) {
    await savePoints(db, e.id, [{ latitude: here.lat, longitude: here.lng, accuracyM: i.accuracyM, recordedAt: now.toISOString() }], 'App', callId);
  }
  const team = await coordinatorOf(c);
  const where = and(eq(callEngineers.callId, callId), eq(callEngineers.engineerId, e.id));
  const logIt = (message: string) => db.insert(callActivities).values({ callId, activityType: 'System', message, userId: ctx.userId });

  if (i.action === 'start') {
    if (c.status === 'Completed') throw new HttpError(409, 'This call is Completed.');
    if (me.reachedAt) throw new HttpError(409, 'You already reached this site.');
    await db.update(callEngineers).set({ onTheWayAt: now }).where(where);
    await logIt(`${e.engineerName} is on the way.`);
    await notify(db, team, { kind: 'trip.started', title: `${e.engineerName} on the way: ${c.callNo}`, body: `${site?.siteName ?? 'Site'}${site?.city ? `, ${site.city}` : ''}.`, link: `/calls/${callId}`, refModule: 'Call', refId: callId }, ctx.userId);
    return { onTheWayAt: now, reachedAt: null };
  }

  if (i.action === 'cancel') {
    if (me.reachedAt) throw new HttpError(409, 'You already reached this site.');
    await db.update(callEngineers).set({ onTheWayAt: null }).where(where);
    await logIt(`${e.engineerName} stopped the trip (pressed by mistake or plan changed).`);
    return { onTheWayAt: null, reachedAt: null };
  }

  // Reached
  if (me.reachedAt) return { onTheWayAt: me.onTheWayAt, reachedAt: me.reachedAt, reachedDistanceM: me.reachedDistanceM };
  let distanceM: number | null = null;
  if (site?.latitude != null && site.longitude != null) {
    if (!here) throw invalid({ form: 'Turn on location so the app can check you are at the site.' });
    distanceM = Math.round(metresBetween(here, { lat: site.latitude, lng: site.longitude }));
    if (distanceM > site.geofenceM && !i.confirm) {
      throw new HttpError(409, `You are ${distanceM >= 1000 ? `${(distanceM / 1000).toFixed(1)} km` : `${distanceM} m`} from the site pin (allowed ${site.geofenceM} m). Reached anyway?`, undefined, { needsConfirm: true, distanceM });
    }
  }
  await db.update(callEngineers).set({ onTheWayAt: me.onTheWayAt ?? now, reachedAt: now, reachedDistanceM: distanceM }).where(where);
  const far = distanceM !== null && site && distanceM > site.geofenceM;
  await logIt(
    `${e.engineerName} reached the site${distanceM === null ? ' (site has no location yet)' : ` (${distanceM >= 1000 ? `${(distanceM / 1000).toFixed(1)} km` : `${distanceM} m`} from the pin${far ? ', outside the geo-fence: confirmed by engineer' : ''})`}.`,
  );
  await notify(db, team, {
    kind: 'trip.reached',
    title: `${e.engineerName} reached: ${c.callNo}`,
    body: `${site?.siteName ?? 'Site'}${far ? ` — ${distanceM} m from the pin (outside geo-fence)` : ''}.`,
    link: `/calls/${callId}`,
    refModule: 'Call',
    refId: callId,
  }, ctx.userId);
  try {
    await ensureClaim(deps, callId, e.id, { at: now, distanceM });
  } catch (err) {
    console.error('Travel claim on Reached failed:', err);
  }
  return { onTheWayAt: me.onTheWayAt ?? now, reachedAt: now, reachedDistanceM: distanceM, siteHasLocation: site?.latitude != null };
}

// ---- Engineer job map ----------------------------------------------------------------

/** For the engineer's job screen: site pin, own trip, allowance distance. */
export async function jobMap(deps: MapsDeps, callId: number, ctx: Ctx) {
  const { db } = deps;
  const e = await myEngineer(db, ctx.userId);
  const [me] = await db.select().from(callEngineers).where(and(eq(callEngineers.callId, callId), eq(callEngineers.engineerId, e.id))).limit(1);
  if (!me) throw new HttpError(403, 'You are not assigned to this call.');
  const [c] = await db.select().from(serviceCalls).where(eq(serviceCalls.id, callId)).limit(1);
  const [site] = await db.select().from(sites).where(eq(sites.id, c!.siteId)).limit(1);
  const settings = await getTravelSettings(db);
  const base = baseOf(e, settings);
  const pin = site?.latitude != null && site.longitude != null ? { lat: site.latitude, lng: site.longitude } : null;
  const allowance = await distanceToSite(deps, e.id, c!.siteId);
  return {
    engineerId: e.id,
    site: site ? { id: site.id, name: site.siteName, address: [site.address, site.city].filter(Boolean).join(', '), point: pin, geofenceM: site.geofenceM, locationSource: site.locationSource, accessNotes: site.accessNotes } : null,
    base: base ? { label: base.label, point: base.point } : null,
    allowance: { oneWayKm: allowance.oneWayKm, roundTripKm: Math.round(allowance.oneWayKm * 200) / 100, minutes: allowance.minutes, method: allowance.method, problem: allowance.problem, ratePerKm: settings.ratePerKm },
    trip: { onTheWayAt: me.onTheWayAt, reachedAt: me.reachedAt, reachedDistanceM: me.reachedDistanceM },
    navigateUrl: pin ? directionsLink(pin) : null,
    callStatus: c!.status,
  };
}

const routeSchema = z.object({ fromLat: z.coerce.number(), fromLng: z.coerce.number(), toLat: z.coerce.number(), toLng: z.coerce.number() });
export async function routeBetween(deps: MapsDeps, raw: unknown) {
  const parsed = routeSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'Give fromLat, fromLng, toLat, toLng.' });
  const q = parsed.data;
  return routeLine(deps.config.maps, { lat: q.fromLat, lng: q.fromLng }, { lat: q.toLat, lng: q.toLng }, deps.routingFetch);
}

// ---- Coordinator live map -------------------------------------------------------------

export async function liveBoard(db: Db, timezone: string, zoneId?: number) {
  const today = todayIn(timezone);
  const list = await db
    .select({
      id: engineers.id,
      name: engineers.engineerName,
      mobile: engineers.mobile,
      status: engineers.status,
      zone: zones.name,
      lat: engineers.lastLatitude,
      lng: engineers.lastLongitude,
      accuracyM: engineers.lastAccuracyM,
      speedKmh: engineers.lastSpeedKmh,
      seenAt: engineers.lastSeenAt,
      source: engineers.lastSource,
      address: engineers.lastAddress,
    })
    .from(engineers)
    .innerJoin(zones, eq(zones.id, engineers.baseZoneId))
    .where(and(isNull(engineers.deletedAt), ne(engineers.status, 'Left'), zoneId ? eq(engineers.baseZoneId, zoneId) : undefined))
    .orderBy(asc(engineers.engineerName));

  const jobs = await db
    .select({
      callId: serviceCalls.id,
      callNo: serviceCalls.callNo,
      status: serviceCalls.status,
      slotStart: serviceCalls.slotStart,
      slotEnd: serviceCalls.slotEnd,
      priority: serviceCalls.priority,
      engineerId: callEngineers.engineerId,
      isLead: callEngineers.isLead,
      onTheWayAt: callEngineers.onTheWayAt,
      reachedAt: callEngineers.reachedAt,
      siteId: sites.id,
      siteName: sites.siteName,
      city: sites.city,
      siteLat: sites.latitude,
      siteLng: sites.longitude,
      customerName: customers.customerName,
    })
    .from(serviceCalls)
    .innerJoin(callEngineers, eq(callEngineers.callId, serviceCalls.id))
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .innerJoin(customers, eq(customers.id, serviceCalls.customerId))
    .where(and(eq(serviceCalls.scheduledDate, today), isNull(serviceCalls.deletedAt), ne(serviceCalls.status, 'Cancelled')))
    .orderBy(asc(serviceCalls.slotStart));

  // Lystloc day check-in: Present (green) / Checked out (red)
  const att = await db
    .select({ engineerId: lystlocAttendance.engineerId, status: lystlocAttendance.status, firstIn: lystlocAttendance.firstIn, lastOut: lystlocAttendance.lastOut })
    .from(lystlocAttendance)
    .where(and(eq(lystlocAttendance.day, today), isNotNull(lystlocAttendance.engineerId)));
  const attBy = new Map(att.map((a) => [a.engineerId!, a]));
  const now = Date.now();
  const engineersOut = list.map((e) => {
    const mine = jobs.filter((j) => j.engineerId === e.id);
    const current = mine.find((j) => j.onTheWayAt && !j.reachedAt) ?? mine.find((j) => j.reachedAt && j.status !== 'Completed') ?? null;
    const ageMin = e.seenAt ? Math.round((now - e.seenAt.getTime()) / 60_000) : null;
    let state: 'on the way' | 'at site' | 'live' | 'recent' | 'no signal' = 'no signal';
    if (current?.onTheWayAt && !current.reachedAt) state = 'on the way';
    else if (current?.reachedAt) state = 'at site';
    else if (ageMin !== null && ageMin <= LIVE_MINUTES) state = 'live';
    else if (ageMin !== null && ageMin <= 120) state = 'recent';
    const pos = e.lat !== null && e.lng !== null ? { lat: e.lat, lng: e.lng } : null;
    const target = current && current.siteLat !== null && current.siteLng !== null ? { lat: current.siteLat, lng: current.siteLng } : null;
    const a = attBy.get(e.id);
    return {
      ...e,
      attendance: a ? { status: a.status, firstIn: a.firstIn, lastOut: a.lastOut } : null,
      position: pos,
      ageMinutes: ageMin,
      state,
      current: current ? { callId: current.callId, callNo: current.callNo, siteName: current.siteName, city: current.city, straightKmToSite: pos && target ? Math.round(metresBetween(pos, target) / 100) / 10 : null } : null,
      jobsToday: mine.map((j) => ({ callId: j.callId, callNo: j.callNo, status: j.status, slot: j.slotStart ? `${j.slotStart}–${j.slotEnd}` : '', siteName: j.siteName, onTheWayAt: j.onTheWayAt, reachedAt: j.reachedAt })),
    };
  });
  const siteMap = new Map<number, { id: number; name: string; city: string; customerName: string; lat: number; lng: number; calls: string[] }>();
  for (const j of jobs) {
    if (j.siteLat === null || j.siteLng === null) continue;
    const s = siteMap.get(j.siteId) ?? { id: j.siteId, name: j.siteName, city: j.city, customerName: j.customerName, lat: j.siteLat, lng: j.siteLng, calls: [] };
    if (!s.calls.includes(j.callNo)) s.calls.push(j.callNo);
    siteMap.set(j.siteId, s);
  }
  return { today, engineers: engineersOut, sites: [...siteMap.values()], noLocationJobs: jobs.filter((j) => j.siteLat === null).map((j) => j.callNo) };
}

/** GPS trail of one engineer for one day (local date). */
export async function trail(db: Db, engineerId: number, date: string, timezone: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw invalid({ date: 'Choose a date.' });
  const rows = await db
    .select({ lat: engineerLocations.latitude, lng: engineerLocations.longitude, at: engineerLocations.recordedAt, accuracyM: engineerLocations.accuracyM, source: engineerLocations.source, speedKmh: engineerLocations.speedKmh })
    .from(engineerLocations)
    .where(
      and(
        eq(engineerLocations.engineerId, engineerId),
        sql`(${engineerLocations.recordedAt} at time zone ${timezone})::date = ${date}::date`,
        sql`(${engineerLocations.accuracyM} is null or ${engineerLocations.accuracyM} <= ${MAX_ACCURACY_FOR_LAST})`,
      ),
    )
    .orderBy(asc(engineerLocations.recordedAt))
    .limit(5000);
  let km = 0;
  for (let n = 1; n < rows.length; n++) km += metresBetween(rows[n - 1]!, rows[n]!) / 1000;
  return { points: rows, gpsKm: Math.round(km * 10) / 10 };
}

// ---- Customer tracking link ------------------------------------------------------------

export async function ensureTrackToken(db: Db, callId: number) {
  const [c] = await db.select({ token: serviceCalls.trackToken }).from(serviceCalls).where(eq(serviceCalls.id, callId)).limit(1);
  if (!c) throw notFound('Service call');
  if (c.token) return c.token;
  const token = newTrackToken();
  await db.update(serviceCalls).set({ trackToken: token }).where(and(eq(serviceCalls.id, callId), isNull(serviceCalls.trackToken)));
  const [again] = await db.select({ token: serviceCalls.trackToken }).from(serviceCalls).where(eq(serviceCalls.id, callId)).limit(1);
  return again!.token!;
}

export async function resetTrackToken(db: Db, callId: number) {
  const token = newTrackToken();
  await db.update(serviceCalls).set({ trackToken: token }).where(eq(serviceCalls.id, callId));
  return token;
}

/** What the link shows; the coordinator copies it or sends it on WhatsApp. */
export async function trackShare(db: Db, callId: number, baseUrl: string) {
  const token = await ensureTrackToken(db, callId);
  const [row] = await db
    .select({ callNo: serviceCalls.callNo, siteName: sites.siteName, contactName: contacts.contactName, mobile: contacts.mobile, date: serviceCalls.scheduledDate, slotStart: serviceCalls.slotStart })
    .from(serviceCalls)
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .leftJoin(contacts, eq(contacts.id, serviceCalls.contactId))
    .where(eq(serviceCalls.id, callId))
    .limit(1);
  const url = `${baseUrl}/t/${token}`;
  const message = `Namaste${row?.contactName ? ` ${row.contactName}` : ''}, your Dreamzcraft service visit ${row?.callNo} for ${row?.siteName} is booked${row?.date ? ` for ${row.date}${row.slotStart ? ` at ${row.slotStart}` : ''}` : ''}. Track the engineer live here: ${url}`;
  const digits = (row?.mobile ?? '').replace(/\D/g, '');
  const wa = digits.length === 10 ? `91${digits}` : digits.length === 12 && digits.startsWith('91') ? digits : '';
  return { url, message, whatsappUrl: `https://wa.me/${wa}?text=${encodeURIComponent(message)}`, contactName: row?.contactName ?? null, contactMobile: row?.mobile ?? null };
}

/** Public: customer's tracking page. Engineer position only while on the way to this site. */
export async function publicTrack(deps: MapsDeps, token: string) {
  const { db } = deps;
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw notFound('Link');
  const [c] = await db.select().from(serviceCalls).where(and(eq(serviceCalls.trackToken, token), isNull(serviceCalls.deletedAt))).limit(1);
  if (!c) throw notFound('Link');
  // Link stops 24 hours after the visit is finished
  const doneAt = c.status === 'Completed' ? c.completedAt : c.status === 'Cancelled' ? c.updatedAt : null;
  if (doneAt && Date.now() - doneAt.getTime() > 86_400_000) throw new HttpError(410, 'This tracking link has expired. The visit is finished.');

  const [site] = await db.select().from(sites).where(eq(sites.id, c.siteId)).limit(1);
  const [customer] = await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, c.customerId)).limit(1);
  const team = await db
    .select({ id: engineers.id, name: engineers.engineerName, designation: engineers.designation, isLead: callEngineers.isLead, onTheWayAt: callEngineers.onTheWayAt, reachedAt: callEngineers.reachedAt, lat: engineers.lastLatitude, lng: engineers.lastLongitude, seenAt: engineers.lastSeenAt })
    .from(callEngineers)
    .innerJoin(engineers, eq(engineers.id, callEngineers.engineerId))
    .where(eq(callEngineers.callId, c.id))
    .orderBy(desc(callEngineers.isLead));
  const lead = team[0] ?? null;
  const settings = await getTravelSettings(db);
  const sitePoint = site?.latitude != null && site.longitude != null ? { lat: site.latitude, lng: site.longitude } : null;

  const anyReached = team.some((t) => t.reachedAt);
  const moving = team.find((t) => t.onTheWayAt && !t.reachedAt) ?? null;
  let stage: 'Booked' | 'Scheduled' | 'On the way' | 'Reached' | 'Work in progress' | 'Rescheduling' | 'Completed' | 'Cancelled' = c.scheduledDate ? 'Scheduled' : 'Booked';
  if (c.status === 'Cancelled') stage = 'Cancelled';
  else if (c.status === 'Reschedule Required') stage = 'Rescheduling';
  else if (c.status === 'Completed') stage = 'Completed';
  else if (['In Progress', 'Awaiting Material', 'Awaiting Approval'].includes(c.status) && c.startedAt) stage = 'Work in progress';
  else if (anyReached) stage = 'Reached';
  else if (moving) stage = 'On the way';

  let live: { lat: number; lng: number; updatedAt: Date; km: number | null; etaMinutes: number | null } | null = null;
  if (stage === 'On the way' && moving?.lat != null && moving.lng != null && moving.seenAt && Date.now() - moving.seenAt.getTime() <= TRACK_LIVE_MINUTES * 60_000) {
    let km: number | null = null;
    let eta: number | null = null;
    if (sitePoint) {
      const pos = { lat: moving.lat, lng: moving.lng };
      // Rounded position: the cache serves repeat refreshes while the engineer waits at a signal
      const d = await roadDistance(db, deps.config.maps, { lat: Math.round(pos.lat * 1000) / 1000, lng: Math.round(pos.lng * 1000) / 1000 }, sitePoint, deps.routingFetch).catch(() => null);
      km = d ? d.km : Math.round((metresBetween(pos, sitePoint) / 1000) * deps.config.maps.roadFactor * 10) / 10;
      eta = d ? Math.max(1, d.minutes) : Math.max(1, Math.round((km / AVG_KMH) * 60));
    }
    live = { lat: moving.lat, lng: moving.lng, updatedAt: moving.seenAt, km, etaMinutes: eta };
  }

  return {
    callNo: c.callNo,
    customerName: customer?.name ?? '',
    site: site ? { name: site.siteName, address: [site.address, site.city].filter(Boolean).join(', '), point: sitePoint } : null,
    scheduledDate: c.scheduledDate,
    slot: c.slotStart ? `${c.slotStart}–${c.slotEnd}` : null,
    stage,
    engineer: lead ? { name: lead.name, designation: lead.designation, helpers: team.length - 1 } : null,
    onTheWayAt: moving?.onTheWayAt ?? team.find((t) => t.onTheWayAt)?.onTheWayAt ?? null,
    reachedAt: team.find((t) => t.reachedAt)?.reachedAt ?? null,
    startedAt: c.startedAt,
    completedAt: c.completedAt,
    live,
    officePhone: settings.officePhone,
  };
}

