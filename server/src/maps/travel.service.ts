/**
 * Travel allowance: road distance from the engineer's base to the site and back,
 * × the rate per km (Travel Settings). One claim per engineer per visit.
 *  - made when the engineer presses "Reached site", and for the whole team when
 *    the call is Completed (so nobody is missed if the app was not used)
 *  - Pending claims can be corrected (km + reason) and follow rate changes
 *  - Pending → Approved / Rejected → Paid (Approved only)
 */
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Access } from '../auth/permissions.js';
import { level } from '../auth/permissions.js';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { appSettings, callEngineers, customers, engineers, serviceCalls, sites, travelClaims, users, type TravelClaim } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { todayIn } from '../assets/assets.service.js';
import { IN_INDIA, round6, toPoint, type Point } from './geo.js';
import { roadDistance, type RoutingFetch } from './routing.js';

export type MapsDeps = { db: Db; config: Config; routingFetch?: RoutingFetch };
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const r2 = (n: number) => Math.round(n * 100) / 100;

// ---- Settings ----------------------------------------------------------------------

const KEYS = ['office_label', 'office_latitude', 'office_longitude', 'travel_rate_per_km', 'office_phone'] as const;

export async function getTravelSettings(db: Db | Tx) {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, [...KEYS]));
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Partial<Record<(typeof KEYS)[number], string>>;
  const office = toPoint(v.office_latitude ?? '', v.office_longitude ?? '');
  return {
    officeLabel: v.office_label || 'Head office',
    office: office && IN_INDIA(office) ? office : null,
    ratePerKm: Number(v.travel_rate_per_km) || 0,
    officePhone: v.office_phone ?? '',
  };
}
export type TravelSettings = Awaited<ReturnType<typeof getTravelSettings>>;

const settingsSchema = z.object({
  officeLabel: z.string().default(''),
  officeLatitude: z.union([z.number(), z.string()]).nullable().optional(),
  officeLongitude: z.union([z.number(), z.string()]).nullable().optional(),
  ratePerKm: z.union([z.number(), z.string()]),
  officePhone: z.string().default(''),
});

export async function saveTravelSettings(db: Db, raw: unknown) {
  const parsed = settingsSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  const label = i.officeLabel.trim();
  if (!label || label.length > 140) f.officeLabel = 'Name the office (at most 140 characters).';
  const office = toPoint(i.officeLatitude ?? '', i.officeLongitude ?? '');
  if (!office || !IN_INDIA(office)) f.officeLatitude = 'Place the office pin on the map (inside India).';
  const rate = Number(i.ratePerKm);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1000) f.ratePerKm = 'Enter the rate per km in ₹ (0 to 1000).';
  const phone = i.officePhone.trim();
  if (phone && !/^[+\d][\d\s-]{7,18}$/.test(phone)) f.officePhone = 'Enter a phone number, e.g. +91 90450 94400.';
  if (Object.keys(f).length) throw invalid(f);

  const values: Record<(typeof KEYS)[number], string> = {
    office_label: label,
    office_latitude: String(round6(office!.lat)),
    office_longitude: String(round6(office!.lng)),
    travel_rate_per_km: String(r2(rate)),
    office_phone: phone,
  };
  return db.transaction(async (tx) => {
    for (const [key, value] of Object.entries(values)) {
      await tx.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
    }
    // Pending claims follow the new rate
    const updated = await tx
      .update(travelClaims)
      .set({ ratePerKm: r2(rate), amount: sql`round(${travelClaims.roundTripKm} * ${r2(rate)}, 2)`, updatedAt: new Date() })
      .where(eq(travelClaims.status, 'Pending'))
      .returning({ id: travelClaims.id });
    return { ...(await getTravelSettings(tx)), pendingUpdated: updated.length };
  });
}

// ---- Base and distance ---------------------------------------------------------------

/** Where the engineer starts: own base, else the office. */
export function baseOf(e: { baseLabel: string; baseLatitude: number | null; baseLongitude: number | null }, settings: TravelSettings): { label: string; point: Point } | null {
  if (e.baseLatitude !== null && e.baseLongitude !== null) return { label: e.baseLabel || 'Engineer base', point: { lat: e.baseLatitude, lng: e.baseLongitude } };
  if (settings.office) return { label: settings.officeLabel, point: settings.office };
  return null;
}

/** Road km base → site for an engineer (for the job screen and claims). */
export async function distanceToSite(deps: MapsDeps, engineerId: number, siteId: number) {
  const settings = await getTravelSettings(deps.db);
  const [e] = await deps.db.select().from(engineers).where(eq(engineers.id, engineerId)).limit(1);
  const [s] = await deps.db.select({ lat: sites.latitude, lng: sites.longitude }).from(sites).where(eq(sites.id, siteId)).limit(1);
  if (!e || !s) throw notFound('Engineer or site');
  const base = baseOf(e, settings);
  if (!base) return { fromLabel: '', oneWayKm: 0, minutes: 0, method: 'manual' as const, problem: 'No base: set the office location in Travel Settings, or the engineer\'s base.' };
  if (s.lat === null || s.lng === null) return { fromLabel: base.label, oneWayKm: 0, minutes: 0, method: 'manual' as const, problem: 'The site has no location yet.' };
  const d = await roadDistance(deps.db, deps.config.maps, base.point, { lat: s.lat, lng: s.lng }, deps.routingFetch);
  return { fromLabel: base.label, oneWayKm: d.km, minutes: d.minutes, method: d.method, problem: d.method === 'estimated' ? `Road service not reachable: straight line × ${deps.config.maps.roadFactor}.` : '' };
}

/**
 * Make (or refresh) the claim of one engineer for one call. A decided claim
 * (Approved / Rejected / Paid) is never changed here.
 */
export async function ensureClaim(deps: MapsDeps, callId: number, engineerId: number, reached?: { at: Date; distanceM: number | null }) {
  const { db } = deps;
  const [c] = await db.select().from(serviceCalls).where(eq(serviceCalls.id, callId)).limit(1);
  if (!c) throw notFound('Service call');
  // One claim per engineer per visit day (a job can take several days)
  const visitDate = c.scheduledDate ?? todayIn(deps.config.timezone);
  const [existing] = await db.select().from(travelClaims).where(and(eq(travelClaims.callId, callId), eq(travelClaims.engineerId, engineerId), eq(travelClaims.visitDate, visitDate))).limit(1);
  if (existing && existing.status !== 'Pending') return existing;
  if (existing) {
    if (!reached || existing.reachedAt) return existing;
    const [row] = await db.update(travelClaims).set({ reachedAt: reached.at, reachedDistanceM: reached.distanceM, updatedAt: new Date() }).where(eq(travelClaims.id, existing.id)).returning();
    return row!;
  }
  const settings = await getTravelSettings(db);
  const d = await distanceToSite(deps, engineerId, c.siteId);
  const roundTrip = r2(d.oneWayKm * 2);
  const [row] = await db
    .insert(travelClaims)
    .values({
      callId,
      engineerId,
      siteId: c.siteId,
      visitDate,
      fromLabel: d.fromLabel,
      oneWayKm: d.oneWayKm,
      roundTripKm: roundTrip,
      method: d.method,
      ratePerKm: settings.ratePerKm,
      amount: r2(roundTrip * settings.ratePerKm),
      reachedAt: reached?.at ?? null,
      reachedDistanceM: reached?.distanceM ?? null,
      adjustReason: d.problem && d.method === 'manual' ? `Needs km: ${d.problem}` : '',
    })
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  const [again] = await db.select().from(travelClaims).where(and(eq(travelClaims.callId, callId), eq(travelClaims.engineerId, engineerId), eq(travelClaims.visitDate, visitDate))).limit(1);
  return again!;
}

/** On Completed, or when work is left for another day: a claim for every engineer on that visit day. Never stops the status change. */
export async function claimsForCompletedCall(deps: MapsDeps, callId: number) {
  const team = await deps.db.select({ engineerId: callEngineers.engineerId, reachedAt: callEngineers.reachedAt, reachedDistanceM: callEngineers.reachedDistanceM }).from(callEngineers).where(eq(callEngineers.callId, callId));
  for (const t of team) {
    try {
      await ensureClaim(deps, callId, t.engineerId, t.reachedAt ? { at: t.reachedAt, distanceM: t.reachedDistanceM } : undefined);
    } catch (err) {
      console.error(`Travel claim for call ${callId}, engineer ${t.engineerId} failed:`, err);
    }
  }
}

// ---- Screen -------------------------------------------------------------------------

type Viewer = { userId: number; access: Access };

const listSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  engineerId: z.coerce.number().int().positive().optional(),
  status: z.enum(['Pending', 'Approved', 'Rejected', 'Paid']).optional(),
});

export async function listClaims(db: Db, raw: unknown, viewer: Viewer) {
  const parsed = listSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'Check the filters.' });
  const q = parsed.data;
  const own = level(viewer.access, 'Travel Allowance', 'read') === 'own';
  const where = and(
    q.from ? gte(travelClaims.visitDate, q.from) : undefined,
    q.to ? lte(travelClaims.visitDate, q.to) : undefined,
    q.engineerId ? eq(travelClaims.engineerId, q.engineerId) : undefined,
    q.status ? eq(travelClaims.status, q.status) : undefined,
    own ? eq(engineers.userId, viewer.userId) : undefined,
  );
  const rows = await db
    .select({
      claim: travelClaims,
      engineerName: engineers.engineerName,
      callNo: serviceCalls.callNo,
      siteName: sites.siteName,
      city: sites.city,
      customerName: customers.customerName,
      decidedByName: users.fullName,
    })
    .from(travelClaims)
    .innerJoin(engineers, eq(engineers.id, travelClaims.engineerId))
    .innerJoin(serviceCalls, eq(serviceCalls.id, travelClaims.callId))
    .innerJoin(sites, eq(sites.id, travelClaims.siteId))
    .innerJoin(customers, eq(customers.id, sites.customerId))
    .leftJoin(users, eq(users.id, travelClaims.decidedBy))
    .where(where)
    .orderBy(desc(travelClaims.visitDate), asc(engineers.engineerName), desc(travelClaims.id))
    .limit(2000);
  const items = rows.map((r) => ({ ...r.claim, engineerName: r.engineerName, callNo: r.callNo, siteName: r.siteName, city: r.city, customerName: r.customerName, decidedByName: r.decidedByName }));
  const totals = { claims: items.length, km: r2(items.reduce((s, c) => s + c.roundTripKm, 0)), amount: r2(items.reduce((s, c) => s + (c.status === 'Rejected' ? 0 : c.amount), 0)) };
  const byEngineer = new Map<number, { engineerId: number; engineerName: string; visits: number; km: number; amount: number }>();
  for (const c of items) {
    if (c.status === 'Rejected') continue;
    const e = byEngineer.get(c.engineerId) ?? { engineerId: c.engineerId, engineerName: c.engineerName, visits: 0, km: 0, amount: 0 };
    e.visits++;
    e.km = r2(e.km + c.roundTripKm);
    e.amount = r2(e.amount + c.amount);
    byEngineer.set(c.engineerId, e);
  }
  return { items, totals, byEngineer: [...byEngineer.values()].sort((a, b) => a.engineerName.localeCompare(b.engineerName)) };
}

export function claimsCsv(list: Awaited<ReturnType<typeof listClaims>>) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    // Spreadsheet formula guard
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const head = ['Visit date', 'Engineer', 'Call', 'Customer', 'Site', 'City', 'From', 'One way km', 'Round trip km', 'Distance', 'Rate per km', 'Amount', 'Reached site', 'Status', 'Correction reason'];
  const lines = list.items.map((c) => [c.visitDate, c.engineerName, c.callNo, c.customerName, c.siteName, c.city, c.fromLabel, c.oneWayKm, c.roundTripKm, c.method, c.ratePerKm, c.amount, c.reachedAt ? c.reachedAt.toISOString() : 'No', c.status, c.adjustReason].map(esc).join(','));
  return `﻿${[head.join(','), ...lines].join('\r\n')}\r\n`;
}

async function getClaim(db: Db, id: number) {
  const [row] = await db.select().from(travelClaims).where(eq(travelClaims.id, id)).limit(1);
  if (!row) throw notFound('Travel claim');
  return row;
}

const adjustSchema = z.object({ oneWayKm: z.union([z.number(), z.string()]), reason: z.string().default('') });

/** Correct the km of a Pending claim (e.g. road closed, detour). */
export async function adjustClaim(db: Db, id: number, raw: unknown) {
  const parsed = adjustSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const c = await getClaim(db, id);
  if (c.status !== 'Pending') throw new HttpError(409, `This claim is ${c.status}. Only Pending claims can be corrected.`);
  const km = Number(parsed.data.oneWayKm);
  const reason = parsed.data.reason.trim();
  const f: Record<string, string> = {};
  if (!Number.isFinite(km) || km < 0 || km > 2000) f.oneWayKm = 'Enter one-way km from 0 to 2000.';
  if (reason.length < 5) f.reason = 'Write why the km is corrected.';
  if (Object.keys(f).length) throw invalid(f);
  const roundTrip = r2(r2(km) * 2);
  const [row] = await db
    .update(travelClaims)
    .set({ oneWayKm: r2(km), roundTripKm: roundTrip, method: 'manual', amount: r2(roundTrip * c.ratePerKm), adjustReason: reason, updatedAt: new Date() })
    .where(eq(travelClaims.id, id))
    .returning();
  return row!;
}

/** Look up the road distance again (e.g. after the site location was fixed). */
export async function recalculateClaim(deps: MapsDeps, id: number) {
  const c = await getClaim(deps.db, id);
  if (c.status !== 'Pending') throw new HttpError(409, `This claim is ${c.status}. Only Pending claims can be recalculated.`);
  const d = await distanceToSite(deps, c.engineerId, c.siteId);
  if (d.method === 'manual') throw new HttpError(409, d.problem);
  const settings = await getTravelSettings(deps.db);
  const roundTrip = r2(d.oneWayKm * 2);
  const [row] = await deps.db
    .update(travelClaims)
    .set({ fromLabel: d.fromLabel, oneWayKm: d.oneWayKm, roundTripKm: roundTrip, method: d.method, ratePerKm: settings.ratePerKm, amount: r2(roundTrip * settings.ratePerKm), adjustReason: '', updatedAt: new Date() })
    .where(eq(travelClaims.id, id))
    .returning();
  return row!;
}

const decideSchema = z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), status: z.enum(['Pending', 'Approved', 'Rejected', 'Paid']), note: z.string().default('') });
const MOVES: Record<string, TravelClaim['status'][]> = { Pending: ['Approved', 'Rejected'], Approved: ['Paid', 'Pending'], Rejected: ['Pending'], Paid: [] };

/** Approve / reject / mark paid, one or many. All or nothing. */
export async function decideClaims(db: Db, raw: unknown, userId: number) {
  const parsed = decideSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'Choose claims and an action.' });
  const { ids, status } = parsed.data;
  const note = parsed.data.note.trim();
  if (status === 'Rejected' && note.length < 5) throw invalid({ note: 'Write why the claim is rejected.' });
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(travelClaims).where(inArray(travelClaims.id, ids)).for('update');
    if (rows.length !== new Set(ids).size) throw notFound('Travel claim');
    const bad = rows.filter((r) => !MOVES[r.status]!.includes(status));
    if (bad.length) throw new HttpError(409, `${bad.length} of the chosen claims cannot move to ${status} (they are ${[...new Set(bad.map((b) => b.status))].join(', ')}).`);
    if (status === 'Approved' && rows.some((r) => r.method === 'manual' && r.oneWayKm === 0)) {
      throw new HttpError(409, 'A claim has 0 km because the site or base has no location. Correct its km first.');
    }
    await tx
      .update(travelClaims)
      .set({ status, decidedBy: status === 'Pending' ? null : userId, decidedAt: status === 'Pending' ? null : new Date(), decisionNote: note, updatedAt: new Date() })
      .where(inArray(travelClaims.id, ids));
    return { updated: rows.length };
  });
}
