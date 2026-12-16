/**
 * Engineer performance figures — worked out on the server from the visits as recorded.
 *
 * Definitions (per engineer per visit):
 *  - Travel time   = Reached − On the way (the engineer's latest trip on the visit). Valid 1 min – 12 h.
 *  - Response time = Reached − first assigned to the visit. Valid 1 min – 30 days. (A visit planned days ahead counts its wait.)
 *  - Time on site  = work time of the visit: each "left pending" day (Reached → Left) + the last day (start → Completed).
 *                    The last day starts at the team's "Reached" after the last left-pending day, or at "Started"
 *                    when the visit had no left-pending days. Any session without its times → the visit is left out.
 *  - Reached may be RECOVERED from a VERIFIED Lystloc check-in when the engineer forgot to tap it (setting).
 *    Work start / completion are never taken from Lystloc.
 *  - First-time fix: a completed visit with no "left pending" day, no reschedule asked by the engineer,
 *    and no follow-up visit (a visit made from it, or a later visit on the same ticket).
 *    Customer / office reschedules before work are not counted against the engineer.
 *  - Km = the travel-allowance claims (one per engineer per visit day; never the raw GPS points).
 *  - Jobs per working day = completed visits ÷ working days: Business Hours working weekdays minus holidays,
 *    up to today (or, by setting, the days the engineer actually worked a visit). HelpDesk Pro has no leave
 *    records, so an engineer's leave is not taken out — read the figure with that in mind.
 *  - Medians, never averages. Every figure carries its sample size; under the minimum → "Insufficient data".
 */
import { and, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { callEngineers, callReschedules, callVisitDays, engineers, serviceCalls, sites, ticketCategories, tickets, travelClaims, visitVerifications, type VerificationStatus } from '../db/schema.js';
import { level, type Access } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { loadCalendar } from '../sla/sla.service.js';
import { dayIn } from './checkins.service.js';
import { getPerfSettings, type PerfSettings } from './settings.js';

type Viewer = { userId: number; access: Access };
export type PerfFilters = { from: string; to: string; engineerId?: number; categoryId?: number; callType?: string; status?: string; verification?: string };
const DAY = 86_400_000;
const validDay = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY) + 1;
const mins = (a: Date | null | undefined, b: Date | null | undefined) => (a && b ? (b.getTime() - a.getTime()) / 60_000 : null);

export function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Who may see what: all engineers, or only the viewer's own engineer. */
async function scope(db: Db, v: Viewer) {
  const lv = v.access.isAdmin ? 'all' : level(v.access, 'Engineer Performance', 'read');
  if (!lv) throw new HttpError(403, `Not permitted: Engineer Performance. Your roles: ${v.access.roles.join(', ') || 'no role'}. Ask an Admin to allow it in Role Permissions.`);
  if (lv === 'all') return { all: true as const, engineerId: null };
  const [e] = await db.select({ id: engineers.id }).from(engineers).where(and(eq(engineers.userId, v.userId), isNull(engineers.deletedAt))).limit(1);
  if (!e) throw new HttpError(403, 'Your login is not linked to an engineer, so there is no performance to show.');
  return { all: false as const, engineerId: e.id };
}

export function parseFilters(q: Record<string, unknown>, tz: string, s: PerfSettings): PerfFilters {
  const today = dayIn(tz, new Date());
  let from = validDay(q.from) ? q.from : '';
  let to = validDay(q.to) ? q.to : '';
  if (!from || !to) {
    if (typeof q.month === 'string' && /^\d{4}-\d{2}$/.test(q.month)) {
      from = `${q.month}-01`;
      const [y, m] = q.month.split('-').map(Number);
      to = new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
    } else if (s.defaultPeriod === 'last-30-days') {
      to = today;
      from = addDays(today, -29);
    } else if (s.defaultPeriod === 'last-month') {
      const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
      to = addDays(d.toISOString().slice(0, 10), -1);
      from = `${to.slice(0, 7)}-01`;
    } else {
      from = `${today.slice(0, 7)}-01`;
      to = today;
    }
  }
  if (from > to) throw invalid({ from: 'The start date is after the end date.' });
  if (daysBetween(from, to) > 400) throw invalid({ from: 'Choose at most 400 days.' });
  const num = (x: unknown) => (typeof x === 'string' && /^\d+$/.test(x) ? Number(x) : undefined);
  const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 40) : undefined);
  return { from, to, engineerId: num(q.engineerId), categoryId: num(q.categoryId), callType: str(q.callType), status: str(q.status), verification: str(q.verification) };
}

// ---- One row per engineer per visit, with everything worked out -------------------------------

export type VisitRec = {
  callId: number;
  callNo: string;
  engineerId: number;
  engineerName: string;
  isLead: boolean;
  status: string;
  callType: string;
  categoryId: number;
  categoryName: string;
  siteName: string;
  scheduledDate: string | null;
  completedAt: Date | null;
  day: string; // the visit's day for periods: completed day, else planned day, else assigned day
  completedDay: string | null;
  assignedAt: Date;
  onTheWayAt: Date | null;
  reachedAt: Date | null; // as tapped
  recoveredReachedAt: Date | null;
  reachedSource: 'engineer' | 'lystloc' | null;
  travelMin: number | null;
  responseMin: number | null;
  onSiteMin: number | null;
  sessions: number;
  ftf: boolean | null; // null = not a completed visit
  ftfReason: string;
  km: number;
  claimDays: number;
  verification: VerificationStatus;
  verificationReviewed: boolean;
  distanceM: number | null;
  excluded: string[]; // why a figure is left out
  activeDays: string[];
};

async function loadVisits(db: Db, from: string, to: string, tz: string, s: PerfSettings, onlyEngineer: number | null): Promise<VisitRec[]> {
  const dayOf = (col: unknown) => sql`(${col} at time zone ${tz})::date`;
  const conds = [
    isNull(serviceCalls.deletedAt),
    or(
      and(sql`${serviceCalls.completedAt} is not null`, gte(dayOf(serviceCalls.completedAt), from), lte(dayOf(serviceCalls.completedAt), to)),
      and(gte(serviceCalls.scheduledDate, from), lte(serviceCalls.scheduledDate, to)),
      and(isNull(serviceCalls.scheduledDate), gte(dayOf(callEngineers.assignedAt), from), lte(dayOf(callEngineers.assignedAt), to)),
    ),
  ];
  if (onlyEngineer) conds.push(eq(callEngineers.engineerId, onlyEngineer));
  const sub = sql`coalesce(${tickets.subcategoryId}, ${serviceCalls.categoryId})`;
  const rows = await db
    .select({
      callId: serviceCalls.id,
      callNo: serviceCalls.callNo,
      status: serviceCalls.status,
      callType: serviceCalls.callType,
      ticketId: serviceCalls.ticketId,
      parentCallId: serviceCalls.parentCallId,
      categoryId: s.categoryLevel === 'subcategory' ? sql<number>`${sub}` : serviceCalls.categoryId,
      scheduledDate: serviceCalls.scheduledDate,
      startedAt: serviceCalls.startedAt,
      completedAt: serviceCalls.completedAt,
      siteName: sites.siteName,
      engineerId: callEngineers.engineerId,
      engineerName: engineers.engineerName,
      isLead: callEngineers.isLead,
      assignedAt: callEngineers.assignedAt,
      onTheWayAt: callEngineers.onTheWayAt,
      reachedAt: callEngineers.reachedAt,
      vStatus: visitVerifications.status,
      vReviewed: sql<boolean>`${visitVerifications.reviewedBy} is not null`,
      vRecovered: visitVerifications.recoveredReachedAt,
      vDistance: visitVerifications.distanceM,
    })
    .from(callEngineers)
    .innerJoin(serviceCalls, eq(serviceCalls.id, callEngineers.callId))
    .innerJoin(engineers, eq(engineers.id, callEngineers.engineerId))
    .innerJoin(sites, eq(sites.id, serviceCalls.siteId))
    .leftJoin(tickets, eq(tickets.id, serviceCalls.ticketId))
    .leftJoin(visitVerifications, and(eq(visitVerifications.callId, callEngineers.callId), eq(visitVerifications.engineerId, callEngineers.engineerId)))
    .where(and(...conds));
  if (!rows.length) return [];

  const callIds = [...new Set(rows.map((r) => r.callId))];
  const catIds = [...new Set(rows.map((r) => Number(r.categoryId)))];
  const [cats, days, resch, team, claims] = await Promise.all([
    db.select({ id: ticketCategories.id, name: ticketCategories.categoryName }).from(ticketCategories).where(inArray(ticketCategories.id, catIds)),
    db.select().from(callVisitDays).where(inArray(callVisitDays.callId, callIds)),
    db.select({ callId: callReschedules.callId, requestedBy: callReschedules.requestedBy }).from(callReschedules).where(inArray(callReschedules.callId, callIds)),
    db.select({ callId: callEngineers.callId, reachedAt: callEngineers.reachedAt }).from(callEngineers).where(inArray(callEngineers.callId, callIds)),
    db
      .select({ callId: travelClaims.callId, engineerId: travelClaims.engineerId, visitDate: travelClaims.visitDate, km: travelClaims.roundTripKm })
      .from(travelClaims)
      .where(and(inArray(travelClaims.callId, callIds), ne(travelClaims.status, 'Rejected'), gte(travelClaims.visitDate, from), lte(travelClaims.visitDate, to))),
  ]);
  // Follow-ups: visits made from these, or later visits on the same tickets
  const ticketIds = [...new Set(rows.map((r) => r.ticketId).filter((x): x is number => !!x))];
  const follow = await db
    .select({ id: serviceCalls.id, parentCallId: serviceCalls.parentCallId, ticketId: serviceCalls.ticketId, createdAt: serviceCalls.createdAt })
    .from(serviceCalls)
    .where(and(isNull(serviceCalls.deletedAt), ne(serviceCalls.status, 'Cancelled'), or(inArray(serviceCalls.parentCallId, callIds), ticketIds.length ? inArray(serviceCalls.ticketId, ticketIds) : sql`false`)));

  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const daysBy = new Map<number, typeof days>();
  for (const d of days) daysBy.set(d.callId, [...(daysBy.get(d.callId) ?? []), d]);
  const engResch = new Set(resch.filter((r) => r.requestedBy === 'Engineer').map((r) => r.callId));
  const teamReach = new Map<number, Date[]>();
  for (const t of team) if (t.reachedAt) teamReach.set(t.callId, [...(teamReach.get(t.callId) ?? []), t.reachedAt]);

  // Time on site per visit (team work time), worked out once per call
  const onSite = new Map<number, { min: number | null; sessions: number; why: string }>();
  const onSiteOf = (r: (typeof rows)[number]) => {
    const cached = onSite.get(r.callId);
    if (cached) return cached;
    let out: { min: number | null; sessions: number; why: string };
    if (r.status !== 'Completed' || !r.completedAt) out = { min: null, sessions: 0, why: '' };
    else {
      const ds = [...(daysBy.get(r.callId) ?? [])].sort((a, b) => a.leftAt.getTime() - b.leftAt.getTime());
      let total = 0;
      let why = '';
      for (const d of ds) {
        const m = mins(d.reachedAt, d.leftAt);
        if (m === null) why = `A left-pending day (${d.visitDate}) has no arrival time`;
        else if (m <= 0 || m > 24 * 60) why = `A left-pending day (${d.visitDate}) has impossible times`;
        else total += m;
      }
      const lastLeft = ds.at(-1)?.leftAt ?? null;
      let start: Date | null = null;
      if (!ds.length) start = r.startedAt;
      else {
        const after = (teamReach.get(r.callId) ?? []).filter((t) => t.getTime() >= lastLeft!.getTime()).sort((a, b) => a.getTime() - b.getTime());
        start = after[0] ?? (r.startedAt && r.startedAt.getTime() >= lastLeft!.getTime() ? r.startedAt : null);
      }
      const last = mins(start, r.completedAt);
      if (!why && last === null) why = ds.length ? 'No arrival or start time on the last day' : '"Started" was not recorded';
      else if (!why && (last! <= 0 || last! > 24 * 60)) why = 'Start and completion times are impossible';
      out = why ? { min: null, sessions: ds.length + 1, why } : { min: total + last!, sessions: ds.length + 1, why: '' };
    }
    onSite.set(r.callId, out);
    return out;
  };

  return rows.map((r) => {
    const excluded: string[] = [];
    const completedDay = r.completedAt ? dayIn(tz, r.completedAt) : null;
    const day = completedDay ?? r.scheduledDate ?? dayIn(tz, r.assignedAt);
    const recovered = s.recoverArrival ? r.vRecovered : null;
    const reached = r.reachedAt ?? recovered ?? null;
    const reachedSource = r.reachedAt ? 'engineer' : recovered ? 'lystloc' : null;
    const live = r.status !== 'Cancelled';
    // Travel
    let travel = mins(r.onTheWayAt, reached);
    if (live && travel === null) excluded.push(!r.onTheWayAt ? 'Travel: "On the way" not tapped' : 'Travel: no arrival time');
    else if (travel !== null && (travel < 1 || travel > 12 * 60)) {
      excluded.push(`Travel: impossible duration (${Math.round(travel)} min)`);
      travel = null;
    }
    // Response
    let response = mins(r.assignedAt, reached);
    if (live && response === null) excluded.push('Response: no arrival time');
    else if (response !== null && (response < 1 || response > 30 * 24 * 60)) {
      excluded.push('Response: impossible duration');
      response = null;
    }
    // On site + first-time fix (completed visits only)
    const os = onSiteOf(r);
    if (os.why) excluded.push(`Time on site: ${os.why}`);
    let ftf: boolean | null = null;
    let ftfReason = '';
    if (r.status === 'Completed' && r.completedAt) {
      const leftDays = (daysBy.get(r.callId) ?? []).length;
      const followUp = follow.find((f) => f.id !== r.callId && (f.parentCallId === r.callId || (r.ticketId && f.ticketId === r.ticketId && f.createdAt.getTime() > r.completedAt!.getTime())));
      if (leftDays) ftfReason = `Left pending ${leftDays} day${leftDays > 1 ? 's' : ''}`;
      else if (engResch.has(r.callId)) ftfReason = 'Rescheduled at the engineer’s request';
      else if (followUp) ftfReason = 'Needed a follow-up visit';
      ftf = !ftfReason;
    }
    const myClaims = claims.filter((c) => c.callId === r.callId && c.engineerId === r.engineerId);
    const active = new Set<string>(myClaims.map((c) => c.visitDate));
    if (completedDay) active.add(completedDay);
    for (const d of daysBy.get(r.callId) ?? []) active.add(d.visitDate);
    return {
      callId: r.callId,
      callNo: r.callNo,
      engineerId: r.engineerId,
      engineerName: r.engineerName,
      isLead: r.isLead,
      status: r.status,
      callType: r.callType,
      categoryId: Number(r.categoryId),
      categoryName: catName.get(Number(r.categoryId)) ?? '—',
      siteName: r.siteName,
      scheduledDate: r.scheduledDate,
      completedAt: r.completedAt,
      day,
      completedDay,
      assignedAt: r.assignedAt,
      onTheWayAt: r.onTheWayAt,
      reachedAt: r.reachedAt,
      recoveredReachedAt: recovered,
      reachedSource,
      travelMin: travel,
      responseMin: response,
      onSiteMin: os.min,
      sessions: os.sessions,
      ftf,
      ftfReason,
      km: myClaims.reduce((n, c) => n + Number(c.km), 0),
      claimDays: myClaims.length,
      verification: (r.vStatus ?? 'UNVERIFIED') as VerificationStatus,
      verificationReviewed: !!r.vReviewed,
      distanceM: r.vDistance,
      excluded,
      activeDays: [...active],
    };
  });
}

// ---- Aggregation ----------------------------------------------------------------------------

type Stat = { value: number | null; n: number; insufficient: boolean };
const stat = (xs: number[], min: number): Stat => ({ value: xs.length >= min ? median(xs) : null, n: xs.length, insufficient: xs.length < min });

function inPeriod(r: VisitRec, f: PerfFilters) {
  return r.day >= f.from && r.day <= f.to;
}
function matches(r: VisitRec, f: PerfFilters) {
  if (f.engineerId && r.engineerId !== f.engineerId) return false;
  if (f.categoryId && r.categoryId !== f.categoryId) return false;
  if (f.callType && r.callType !== f.callType) return false;
  if (f.status && r.status !== f.status) return false;
  if (f.verification && r.verification !== f.verification) return false;
  return true;
}

function summarise(list: VisitRec[], f: PerfFilters, s: PerfSettings, workingDays: (engineerIds: number[], recs: VisitRec[]) => number) {
  const live = list.filter((r) => r.status !== 'Cancelled');
  const completed = live.filter((r) => r.status === 'Completed' && r.completedDay && r.completedDay >= f.from && r.completedDay <= f.to);
  const assigned = list.filter((r) => s.assignedStatuses.includes(r.status));
  const ftfEligible = completed.filter((r) => r.ftf !== null);
  const ftfFixed = ftfEligible.filter((r) => r.ftf);
  const engineerIds = [...new Set(assigned.concat(completed).map((r) => r.engineerId))];
  const wd = workingDays(engineerIds, list);
  const km = list.reduce((n, r) => n + r.km, 0);
  const kmVisits = list.filter((r) => r.claimDays > 0).length;
  const count = (st: VerificationStatus) => live.filter((r) => r.verification === st).length;
  return {
    assigned: assigned.length,
    completed: completed.length,
    cancelled: list.length - live.length,
    workingDays: wd,
    jobsPerDay: wd > 0 ? Math.round((completed.length / wd) * 100) / 100 : null,
    travel: stat(live.map((r) => r.travelMin).filter((x): x is number => x !== null), s.minSample),
    response: stat(live.map((r) => r.responseMin).filter((x): x is number => x !== null), s.minSample),
    onSite: stat(completed.map((r) => r.onSiteMin).filter((x): x is number => x !== null), s.minSample),
    ftf: { value: ftfEligible.length >= s.minSample ? Math.round((ftfFixed.length / ftfEligible.length) * 1000) / 10 : null, n: ftfEligible.length, fixed: ftfFixed.length, insufficient: ftfEligible.length < s.minSample },
    km: Math.round(km * 10) / 10,
    kmPerVisit: kmVisits ? Math.round((km / kmVisits) * 10) / 10 : null,
    kmVisits,
    verified: count('VERIFIED'),
    flagged: count('FLAGGED'),
    unverified: count('UNVERIFIED'),
    needsReview: count('NEEDS_REVIEW'),
    visits: live.length,
  };
}

async function workingDaysFn(db: Db, tz: string, s: PerfSettings, f: PerfFilters) {
  const today = dayIn(tz, new Date());
  const end = f.to < today ? f.to : today;
  let business = 0;
  if (s.workingDays === 'business-hours' && f.from <= end) {
    const cal = await loadCalendar(db, tz);
    for (let d = f.from; d <= end; d = addDays(d, 1)) {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      if (!cal.holidays.has(d) && cal.days.find((x) => x.dayOfWeek === dow)?.isWorking) business++;
    }
  }
  return (engineerIds: number[], recs: VisitRec[]) => {
    if (s.workingDays === 'business-hours') return business * Math.max(engineerIds.length, 1) * (engineerIds.length ? 1 : 0);
    // Active days: days each engineer worked a visit
    let n = 0;
    for (const id of engineerIds) {
      const days = new Set<string>();
      for (const r of recs) if (r.engineerId === id) for (const d of r.activeDays) if (d >= f.from && d <= f.to) days.add(d);
      n += days.size;
    }
    return n;
  };
}

/** The Engineer Performance dashboard: cards (with the previous period), the table, the filter lists. */
export async function performance(db: Db, q: Record<string, unknown>, v: Viewer, tz: string) {
  const s = await getPerfSettings(db);
  const sc = await scope(db, v);
  const f = parseFilters(q, tz, s);
  if (!sc.all) f.engineerId = sc.engineerId!;
  const len = daysBetween(f.from, f.to);
  const prev: PerfFilters = { ...f, from: addDays(f.from, -len), to: addDays(f.from, -1) };
  const all = await loadVisits(db, prev.from, f.to, tz, s, sc.all ? null : sc.engineerId);
  const cur = all.filter((r) => inPeriod(r, f) && matches(r, f));
  const before = all.filter((r) => inPeriod(r, prev) && matches(r, prev));
  const wdCur = await workingDaysFn(db, tz, s, f);
  const wdPrev = await workingDaysFn(db, tz, s, prev);

  // Table: engineer × category
  const groups = new Map<string, VisitRec[]>();
  for (const r of cur) {
    const k = `${r.engineerId}|${r.categoryId}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const table = [...groups.values()]
    .map((list) => {
      const x = summarise(list, f, s, wdCur);
      return { engineerId: list[0]!.engineerId, engineerName: list[0]!.engineerName, categoryId: list[0]!.categoryId, categoryName: list[0]!.categoryName, ...x };
    })
    .sort((a, b) => a.engineerName.localeCompare(b.engineerName) || a.categoryName.localeCompare(b.categoryName));

  // Filter lists
  const allInPeriod = all.filter((r) => inPeriod(r, f));
  const uniq = <T,>(xs: T[], key: (x: T) => string) => [...new Map(xs.map((x) => [key(x), x])).values()];
  const engineerList = sc.all
    ? await db.select({ id: engineers.id, name: engineers.engineerName }).from(engineers).where(isNull(engineers.deletedAt)).orderBy(engineers.engineerName)
    : uniq(all, (r) => String(r.engineerId)).map((r) => ({ id: r.engineerId, name: r.engineerName }));
  return {
    period: { from: f.from, to: f.to, days: len },
    previous: { from: prev.from, to: prev.to },
    filters: f,
    settings: { minSample: s.minSample, workingDays: s.workingDays, categoryLevel: s.categoryLevel, recoverArrival: s.recoverArrival },
    scope: sc.all ? 'all' : 'own',
    mixedCategories: !f.categoryId && new Set(cur.map((r) => r.categoryId)).size > 1,
    cards: summarise(cur, f, s, wdCur),
    previousCards: summarise(before, prev, s, wdPrev),
    table,
    lists: {
      engineers: engineerList,
      categories: uniq(allInPeriod, (r) => String(r.categoryId)).map((r) => ({ id: r.categoryId, name: r.categoryName })).sort((a, b) => a.name.localeCompare(b.name)),
      callTypes: [...new Set(allInPeriod.map((r) => r.callType))].sort(),
      statuses: [...new Set(allInPeriod.map((r) => r.status))].sort(),
    },
  };
}

/** Visits behind the figures (drill-down), paged. */
export async function performanceVisits(db: Db, q: Record<string, unknown>, v: Viewer, tz: string) {
  const s = await getPerfSettings(db);
  const sc = await scope(db, v);
  const f = parseFilters(q, tz, s);
  if (!sc.all) f.engineerId = sc.engineerId!;
  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = Math.min(100, Math.max(5, Number(q.pageSize) || 25));
  const all = (await loadVisits(db, f.from, f.to, tz, s, f.engineerId ?? null)).filter((r) => inPeriod(r, f) && matches(r, f)).sort((a, b) => b.day.localeCompare(a.day) || b.callId - a.callId);
  const r1 = (x: number | null) => (x === null ? null : Math.round(x));
  return {
    total: all.length,
    page,
    pageSize,
    items: all.slice((page - 1) * pageSize, page * pageSize).map((r) => ({
      callId: r.callId,
      callNo: r.callNo,
      engineerId: r.engineerId,
      engineerName: r.engineerName,
      role: r.isLead ? 'Lead' : 'Helper',
      day: r.day,
      status: r.status,
      callType: r.callType,
      categoryName: r.categoryName,
      siteName: r.siteName,
      assignedAt: r.assignedAt,
      onTheWayAt: r.onTheWayAt,
      reachedAt: r.reachedAt,
      recoveredReachedAt: r.recoveredReachedAt,
      reachedSource: r.reachedSource,
      completedAt: r.completedAt,
      travelMin: r1(r.travelMin),
      responseMin: r1(r.responseMin),
      onSiteMin: r1(r.onSiteMin),
      sessions: r.sessions,
      ftf: r.ftf,
      ftfReason: r.ftfReason,
      km: Math.round(r.km * 10) / 10,
      verification: r.verification,
      verificationReviewed: r.verificationReviewed,
      distanceM: r.distanceM,
      excluded: r.excluded,
    })),
  };
}

/** One engineer: the last six months, month by month, and the chosen period by category. */
export async function engineerAnalytics(db: Db, engineerId: number, q: Record<string, unknown>, v: Viewer, tz: string) {
  const s = await getPerfSettings(db);
  const sc = await scope(db, v);
  if (!sc.all && sc.engineerId !== engineerId) throw notFound('Engineer');
  const [eng] = await db.select({ id: engineers.id, name: engineers.engineerName, designation: engineers.designation, status: engineers.status }).from(engineers).where(eq(engineers.id, engineerId)).limit(1);
  if (!eng) throw notFound('Engineer');
  const today = dayIn(tz, new Date());
  const month = typeof q.month === 'string' && /^\d{4}-\d{2}$/.test(q.month) ? q.month : today.slice(0, 7);
  const months: { month: string; from: string; to: string }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 - i, 1));
    const from = d.toISOString().slice(0, 10);
    const to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    months.push({ month: from.slice(0, 7), from, to });
  }
  const categoryId = typeof q.categoryId === 'string' && /^\d+$/.test(q.categoryId) ? Number(q.categoryId) : undefined;
  const all = await loadVisits(db, months[0]!.from, months.at(-1)!.to, tz, s, engineerId);
  const trend = [];
  for (const m of months) {
    const f: PerfFilters = { from: m.from, to: m.to, engineerId, categoryId };
    const wd = await workingDaysFn(db, tz, s, f);
    const x = summarise(all.filter((r) => inPeriod(r, f) && matches(r, f)), f, s, wd);
    trend.push({ month: m.month, completed: x.completed, travel: x.travel, response: x.response, onSite: x.onSite, ftf: x.ftf, km: x.km, verified: x.verified, flagged: x.flagged });
  }
  const cur: PerfFilters = { from: months.at(-1)!.from, to: months.at(-1)!.to, engineerId };
  const wd = await workingDaysFn(db, tz, s, cur);
  const inMonth = all.filter((r) => inPeriod(r, cur) && matches(r, cur));
  const byCat = new Map<number, VisitRec[]>();
  for (const r of inMonth) byCat.set(r.categoryId, [...(byCat.get(r.categoryId) ?? []), r]);
  return {
    engineer: eng,
    month,
    settings: { minSample: s.minSample, workingDays: s.workingDays },
    summary: summarise(inMonth.filter((r) => !categoryId || r.categoryId === categoryId), { ...cur, categoryId }, s, wd),
    trend,
    categories: [...byCat.values()].map((list) => ({ categoryId: list[0]!.categoryId, categoryName: list[0]!.categoryName, ...summarise(list, cur, s, wd) })).sort((a, b) => b.completed - a.completed),
    categoryList: [...new Map(all.map((r) => [r.categoryId, { id: r.categoryId, name: r.categoryName }])).values()],
  };
}

/** CSV of the table (same figures as on screen). */
export async function performanceCsv(db: Db, q: Record<string, unknown>, v: Viewer, tz: string) {
  const p = await performance(db, q, v, tz);
  const cell = (x: unknown) => {
    const t = x === null || x === undefined ? '' : String(x);
    const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; // no formulas in Excel
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const st = (x: { value: number | null; n: number; insufficient: boolean }) => (x.insufficient ? 'Insufficient data' : Math.round(x.value!));
  const head = ['Engineer', 'Category', 'Completed visits', 'Jobs per working day', 'Median travel (min)', 'Travel sample', 'Median response (min)', 'Response sample', 'Median on site (min)', 'On-site sample', 'First-time fix %', 'FTF sample', 'Km travelled', 'Verified visits', 'Flagged', 'Unverified', 'Needs review'];
  const lines = [head.join(',')];
  for (const r of p.table) {
    lines.push(
      [r.engineerName, r.categoryName, r.completed, r.jobsPerDay ?? '', st(r.travel), r.travel.n, st(r.response), r.response.n, st(r.onSite), r.onSite.n, r.ftf.insufficient ? 'Insufficient data' : r.ftf.value, r.ftf.n, r.km, r.verified, r.flagged, r.unverified, r.needsReview].map(cell).join(','),
    );
  }
  return { filename: `engineer-performance-${p.period.from}-to-${p.period.to}.csv`, body: `﻿${lines.join('\r\n')}\r\n` };
}
