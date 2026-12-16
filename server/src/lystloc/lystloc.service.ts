/**
 * Lystloc field data in HelpDesk Pro:
 *  - Attendance day (v1.1/checkins/day): Present (green) after the day check-in, Checked out (red) after
 *    check-out, Absent (grey) with neither; every site visit with its check-in / check-out time, place
 *    and working time (check-out − check-in).
 *  - Live tracking (v1.0/get/lt_record): last position + address of every employee → the Live Map.
 *  - Customers (v1.1/get/customer_details) and their contacts (v1.1/get/customer_contact_details).
 * Engineers are matched by Lystloc ID (or ERPNext Employee ID) = Lystloc emp_id.
 */
import { and, asc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { engineerLocations, engineers, lystlocAttendance, lystlocCustomerContacts, lystlocCustomers, lystlocEmployees, lystlocEvents, serviceCalls, sites, visitVerifications } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { savePoints } from '../maps/tracking.service.js';
import { dayIn, engineerMap, syncLystlocCheckins, zoned } from '../performance/checkins.service.js';
import { fetchCustomerContacts, fetchCustomers, fetchLiveTracking, fetchLystlocDayRaw, lyLocal, LystlocError, visitsOf, type LystlocFetch, type LystlocRaw, type LystlocSettings } from '../performance/lystloc-adapter.js';
import { getPerfSettings } from '../performance/settings.js';

const coord = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 && Math.abs(n) <= 180 ? n : null;
};
const str = (v: unknown, max = 300) => (v === null || v === undefined ? '' : String(v)).trim().slice(0, max);
const wrap = async <T>(p: Promise<T>) => {
  try {
    return await p;
  } catch (err) {
    if (err instanceof LystlocError) throw new HttpError(502, err.message);
    throw err;
  }
};

export type Place = { at: string | null; lat: number | null; lng: number | null; address: string };
export type Session = { in: Place; out: Place; minutes: number; open: boolean };
export type Visit = Session & { externalId: string; customerId: string; customerName: string; notes: { field: string; value: string }[] };

function place(tz: string, day: string, o: Record<string, unknown>, side: 'in' | 'out'): Place {
  const lt = lyLocal(o[`${side}_time`], day);
  const lat = coord(o[`${side}_latitude`]);
  const lng = coord(o[`${side}_longitude`]);
  const gps = lat !== null && lng !== null && Math.abs(lat) <= 90;
  return { at: lt ? zoned(tz, lt.day, lt.time).toISOString() : null, lat: gps ? lat : null, lng: gps ? lng : null, address: str(o[`${side}_location`] ?? o[`${side}_location_area`] ?? o[`${side}_address`]) };
}

/** Minutes between in and out; an open one runs until now (today) and is never negative. */
function span(p: { in: Place; out: Place }, now: number, isToday: boolean) {
  if (!p.in.at) return { minutes: 0, open: false };
  const a = Date.parse(p.in.at);
  const b = p.out.at ? Date.parse(p.out.at) : isToday ? now : null;
  return { minutes: b === null ? 0 : Math.max(0, Math.round((b - a) / 60_000)), open: !p.out.at };
}

function notesOf(v: unknown): { field: string; value: string }[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((n) => (n && typeof n === 'object' ? { field: str((n as Record<string, unknown>).field_name, 100), value: str((n as Record<string, unknown>).field_value, 500) } : null))
    .filter((n): n is { field: string; value: string } => !!n && !!n.value)
    .slice(0, 20);
}

/** One employee's day from the v1.1/checkins/day record. */
export function buildDay(emp: LystlocRaw, day: string, tz: string, customerNames: Map<string, string>, now = Date.now()) {
  const empId = str(emp.emp_id, 140);
  const isToday = day === dayIn(tz, new Date(now));
  const sessions: Session[] = [];
  const visits: Visit[] = [];
  for (const login of emp.logins ?? []) {
    const s = { in: place(tz, day, login, 'in'), out: place(tz, day, login, 'out') };
    if (s.in.at) sessions.push({ ...s, ...span(s, now, isToday) });
  }
  for (const c of visitsOf(emp)) {
    const v = { in: place(tz, day, c, 'in'), out: place(tz, day, c, 'out') };
    if (!v.in.at) continue;
    const lt = lyLocal(c.in_time, day)!;
    const customerId = c.customer_id === null || c.customer_id === undefined || c.customer_id === 0 || c.customer_id === '0' ? '' : str(c.customer_id, 60);
    visits.push({
      ...v,
      ...span(v, now, isToday),
      externalId: `site|${empId}|in|${lt.day} ${lt.time}`.slice(0, 140),
      customerId,
      customerName: customerId ? (customerNames.get(customerId) ?? '') : '',
      notes: [...notesOf(c.in_meeting_notes), ...notesOf(c.out_meeting_notes)],
    });
  }
  sessions.sort((a, b) => Date.parse(a.in.at!) - Date.parse(b.in.at!));
  visits.sort((a, b) => Date.parse(a.in.at!) - Date.parse(b.in.at!));
  const open = sessions.some((s) => s.open);
  // Present only today; an old day left open is a missed check-out, shown as such
  // Lystloc's own word for the day ("Present", "Absent", "Half Day"…) when no login time could be read
  const lystlocStatus = str(emp.attendance, 60);
  // Lystloc may send a word ("Present") or a code: P = present, HD = half day, A = absent
  const saysPresent = (/present|half|late|on ?duty|working|logged ?in/i.test(lystlocStatus) || /^(p|hd|h|pr)$/i.test(lystlocStatus)) && !/absent/i.test(lystlocStatus);
  const status: 'Present' | 'Checked out' | 'Absent' = !sessions.length ? (saysPresent || visits.length ? (isToday ? 'Present' : 'Checked out') : 'Absent') : open && isToday ? 'Present' : 'Checked out';
  const outs = sessions.map((s) => s.out.at).filter((x): x is string => !!x);
  return {
    empId,
    empName: str(emp.name, 140),
    day,
    status,
    firstIn: sessions[0]?.in.at ? new Date(sessions[0].in.at) : null,
    lastOut: !open && outs.length ? new Date(outs.sort().at(-1)!) : null,
    workedMin: sessions.reduce((n, s) => n + s.minutes, 0),
    visitCount: visits.length,
    visitMin: visits.reduce((n, v) => n + v.minutes, 0),
    sessions,
    visits,
    lystlocStatus,
    raw: emp as unknown as Record<string, unknown>,
  };
}

/** Save the day of every employee in one v1.1/checkins/day answer. */
export async function saveAttendance(db: Db, list: LystlocRaw[], day: string, tz: string) {
  const custIds = [...new Set(list.flatMap((e) => (e.logins ?? []).flatMap((l) => (l.checkins ?? []).map((c) => str(c.customer_id, 60)))).filter((x) => x && x !== '0'))];
  const names = new Map<string, string>();
  if (custIds.length) for (const c of await db.select({ id: lystlocCustomers.customerId, name: lystlocCustomers.customerName }).from(lystlocCustomers).where(inArray(lystlocCustomers.customerId, custIds))) names.set(c.id, c.name);
  const map = await engineerMap(db, list.map((e) => str(e.emp_id, 140)));
  let saved = 0;
  for (const emp of list) {
    const d = buildDay(emp, day, tz, names);
    if (!d.empId) continue;
    const row = { ...d, engineerId: map.get(d.empId.toLowerCase()) ?? null, syncedAt: new Date() };
    await db
      .insert(lystlocAttendance)
      .values(row)
      .onConflictDoUpdate({ target: [lystlocAttendance.empId, lystlocAttendance.day], set: { ...row } });
    saved++;
  }
  return saved;
}

/** Read today (or a day) from Lystloc. Site visits also go to visit verification when that source is Lystloc. */
export async function refreshAttendance(db: Db, ls: LystlocSettings, fetchFn: LystlocFetch | undefined, tz: string, day?: string) {
  if (!ls.apiKey) throw new HttpError(400, 'Lystloc API key is not set. Add LYSTLOC_API_KEY to .env and restart.');
  const today = dayIn(tz, new Date());
  const d = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : today;
  if (d > today) throw invalid({ date: 'Not a future date.' });
  const s = await getPerfSettings(db);
  let saved = 0;
  if (s.lystlocEnabled && s.checkinSource === 'lystloc') {
    const r = await syncLystlocCheckins(db, ls, fetchFn, tz, { from: d, to: d }, async (list, day2) => (saved += await saveAttendance(db, list, day2, tz)));
    return { day: d, employees: saved, checkinsAdded: r.added };
  }
  const { list } = await wrap(fetchLystlocDayRaw(ls, d, fetchFn));
  saved = await saveAttendance(db, list, d, tz);
  return { day: d, employees: saved, checkinsAdded: 0 };
}

/** Attendance board for a day: every active engineer (Absent if nothing came) + unlinked Lystloc staff. */
export async function attendanceBoard(db: Db, day: string, tz: string, showRaw = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw invalid({ date: 'Choose a date.' });
  const rows = await db.select().from(lystlocAttendance).where(eq(lystlocAttendance.day, day));
  const engs = await db
    .select({ id: engineers.id, name: engineers.engineerName, mobile: engineers.mobile, lystloc: engineers.lystlocEmployeeId, erp: engineers.erpnextEmployeeId, status: engineers.status })
    .from(engineers)
    .where(and(isNull(engineers.deletedAt), ne(engineers.status, 'Left')))
    .orderBy(asc(engineers.engineerName));
  // Which HelpDesk visit each Lystloc site visit was matched to
  const extIds = rows.flatMap((r) => (r.visits as Visit[]).map((v) => v.externalId));
  const matched = new Map<string, { callId: number; callNo: string; distanceM: number | null; verification: string | null }>();
  if (extIds.length) {
    const ev = await db
      .select({ ext: lystlocEvents.externalId, callId: lystlocEvents.callId, callNo: serviceCalls.callNo, distanceM: lystlocEvents.distanceM, verification: visitVerifications.status })
      .from(lystlocEvents)
      .innerJoin(serviceCalls, eq(serviceCalls.id, lystlocEvents.callId))
      .leftJoin(visitVerifications, and(eq(visitVerifications.callId, lystlocEvents.callId), eq(visitVerifications.engineerId, lystlocEvents.engineerId)))
      .where(and(eq(lystlocEvents.source, 'lystloc'), inArray(lystlocEvents.externalId, extIds), isNotNull(lystlocEvents.callId)));
    for (const e of ev) if (e.callId) matched.set(e.ext, { callId: e.callId, callNo: e.callNo, distanceM: e.distanceM, verification: e.verification });
  }
  const today = dayIn(tz, new Date());
  const now = Date.now();
  const shape = (r: (typeof rows)[number]) => {
    // Today's open items keep running: recompute minutes at read time
    const live = day === today;
    const fix = <T extends Session>(x: T): T => (live && x.open && x.in.at ? { ...x, minutes: Math.max(0, Math.round((now - Date.parse(x.in.at)) / 60_000)) } : x);
    const sessions = (r.sessions as Session[]).map(fix);
    const visits = (r.visits as Visit[]).map(fix).map((v) => ({ ...v, match: matched.get(v.externalId) ?? null }));
    return {
      empId: r.empId,
      empName: r.empName,
      status: r.status,
      firstIn: r.firstIn,
      lastOut: r.lastOut,
      missedCheckout: r.status === 'Checked out' && sessions.some((s) => s.open),
      workedMin: sessions.reduce((n, s) => n + s.minutes, 0),
      visitMin: visits.reduce((n, v) => n + v.minutes, 0),
      sessions,
      visits,
      lystlocStatus: r.lystlocStatus,
      raw: showRaw ? r.raw : undefined,
      syncedAt: r.syncedAt,
    };
  };
  const byEng = new Map(rows.filter((r) => r.engineerId).map((r) => [r.engineerId!, r]));
  const list = engs.map((e) => {
    const r = byEng.get(e.id);
    return { engineerId: e.id, engineerName: e.name, mobile: e.mobile, linked: !!(e.lystloc || e.erp), ...(r ? shape(r) : { empId: e.lystloc || '', empName: '', status: 'Absent' as const, firstIn: null, lastOut: null, missedCheckout: false, workedMin: 0, visitMin: 0, sessions: [], visits: [], lystlocStatus: '', raw: undefined, syncedAt: null }) };
  });
  const unlinked = rows.filter((r) => !r.engineerId).map((r) => ({ engineerId: null, engineerName: r.empName || r.empId, mobile: '', linked: false, ...shape(r) }));
  const all = [...list, ...unlinked];
  const lastSync = rows.reduce<Date | null>((m, r) => (!m || r.syncedAt > m ? r.syncedAt : m), null);
  return {
    day,
    isToday: day === today,
    lastSync,
    counts: {
      present: all.filter((x) => x.status === 'Present').length,
      checkedOut: all.filter((x) => x.status === 'Checked out').length,
      absent: all.filter((x) => x.status === 'Absent').length,
      visits: all.reduce((n, x) => n + x.visits.length, 0),
      visitMin: all.reduce((n, x) => n + x.visitMin, 0),
    },
    people: all,
  };
}

// ---- Live tracking ---------------------------------------------------------------------------

/** Pull every employee's last position. New positions go on the Live Map (and the GPS trail). */
export async function syncLiveTracking(db: Db, lsIn: LystlocSettings & { liveApiKey?: string }, fetchFn?: LystlocFetch) {
  const ls = { ...lsIn, apiKey: lsIn.liveApiKey || lsIn.apiKey };
  if (!ls.apiKey) throw new HttpError(400, 'Lystloc API key is not set. Add LYSTLOC_API_KEY to .env and restart.');
  let list: Awaited<ReturnType<typeof fetchLiveTracking>>;
  let perEmployee = false;
  try {
    list = await fetchLiveTracking(ls, fetchFn);
  } catch (err) {
    if (!(err instanceof LystlocError) || !/invalid input/i.test(err.message)) return wrap(Promise.reject(err));
    // Lystloc refuses "all employees": ask for each known employee instead
    perEmployee = true;
    list = [];
    const ids = await knownEmpIds(db);
    if (!ids.length) throw new HttpError(502, 'Lystloc needs an employee ID for live tracking. Set the Lystloc ID (or ERPNext Employee ID) on the engineers first.');
    const errors: string[] = [];
    for (const empId of ids) {
      try {
        list.push(...(await fetchLiveTracking(ls, fetchFn, empId)));
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
        if (errors.length >= 3 && !list.length) {
          throw new HttpError(502, `${(err as Error).message.replaceAll(ls.apiKey, '***')} — and for single staff: ${errors[0]!.replace(/^Lystloc refused live tracking \(v1.0\/get\/lt_record\): /, '').replaceAll(ls.apiKey, '***')}. Ask Lystloc support whether live tracking API is on for this key.`);
        }
      }
    }
  }
  const map = await engineerMap(db, list.map((x) => x.empId));
  let moved = 0;
  const unknown: string[] = [];
  for (const x of list) {
    const row = { name: x.name.slice(0, 140), latitude: x.latitude, longitude: x.longitude, lastSeenAt: x.lastSeenAt, shortAddress: x.shortAddress, longAddress: x.longAddress, syncedAt: new Date() };
    await db.insert(lystlocEmployees).values({ empId: x.empId.slice(0, 140), ...row }).onConflictDoUpdate({ target: lystlocEmployees.empId, set: row });
    const engineerId = map.get(x.empId.toLowerCase());
    if (!engineerId) {
      unknown.push(x.empId);
      continue;
    }
    if (x.latitude === null || x.longitude === null || !x.lastSeenAt) continue;
    // Same position time again = nothing new
    const [dup] = await db
      .select({ id: engineerLocations.id })
      .from(engineerLocations)
      .where(and(eq(engineerLocations.engineerId, engineerId), eq(engineerLocations.source, 'Lystloc'), eq(engineerLocations.recordedAt, x.lastSeenAt)))
      .limit(1);
    if (dup) continue;
    const n = await savePoints(db, engineerId, [{ latitude: x.latitude, longitude: x.longitude, recordedAt: x.lastSeenAt.toISOString() }], 'Lystloc', null);
    if (n) {
      moved++;
      await db
        .update(engineers)
        .set({ lastAddress: x.shortAddress || x.longAddress.slice(0, 300) })
        .where(and(eq(engineers.id, engineerId), eq(engineers.lastSource, 'Lystloc'), eq(engineers.lastSeenAt, x.lastSeenAt)));
    }
  }
  return { employees: list.length, moved, unknownEmployeeIds: unknown, ...(perEmployee ? { perEmployee: true } : {}) };
}

/** Lystloc IDs we know: engineers' Lystloc ID (else ERPNext Employee ID) + staff seen in attendance. At most 200. */
async function knownEmpIds(db: Db) {
  const engs = await db.select({ ly: engineers.lystlocEmployeeId, erp: engineers.erpnextEmployeeId }).from(engineers).where(and(isNull(engineers.deletedAt), ne(engineers.status, 'Left')));
  const att = await db.selectDistinct({ empId: lystlocAttendance.empId }).from(lystlocAttendance);
  // Real IDs Lystloc itself sent first (attendance), then engineers' Lystloc IDs, then ERPNext IDs
  const ids = new Set<string>();
  for (const a of att) ids.add(a.empId.trim());
  for (const e of engs) if (e.ly) ids.add(e.ly.trim());
  for (const e of engs) if (!e.ly && e.erp) ids.add(e.erp.trim());
  return [...ids].filter((x) => x && !/^demo-/i.test(x)).slice(0, 200);
}

// ---- Employees: link Lystloc staff to engineers ------------------------------------------------

export async function lystlocStaff(db: Db) {
  const live = await db.select().from(lystlocEmployees).orderBy(asc(lystlocEmployees.name));
  const att = await db.selectDistinctOn([lystlocAttendance.empId], { empId: lystlocAttendance.empId, name: lystlocAttendance.empName }).from(lystlocAttendance).orderBy(lystlocAttendance.empId, sql`${lystlocAttendance.day} desc`);
  const all = new Map<string, { empId: string; name: string; lastSeenAt: Date | null; address: string }>();
  for (const a of att) all.set(a.empId, { empId: a.empId, name: a.name, lastSeenAt: null, address: '' });
  for (const l of live) all.set(l.empId, { empId: l.empId, name: l.name || all.get(l.empId)?.name || '', lastSeenAt: l.lastSeenAt, address: l.shortAddress });
  const engs = await db.select({ id: engineers.id, name: engineers.engineerName, lystloc: engineers.lystlocEmployeeId, erp: engineers.erpnextEmployeeId }).from(engineers).where(and(isNull(engineers.deletedAt), ne(engineers.status, 'Left'))).orderBy(asc(engineers.engineerName));
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const staff = [...all.values()].map((x) => {
    const linked = engs.find((e) => e.lystloc.toLowerCase() === x.empId.toLowerCase()) ?? engs.find((e) => e.erp.toLowerCase() === x.empId.toLowerCase()) ?? null;
    const suggested = linked ? null : (engs.find((e) => norm(e.name) === norm(x.name) && !e.lystloc) ?? null);
    return { ...x, engineerId: linked?.id ?? null, engineerName: linked?.name ?? null, suggestedEngineerId: suggested?.id ?? null, suggestedEngineerName: suggested?.name ?? null };
  });
  return { staff, engineers: engs.map((e) => ({ id: e.id, name: e.name, lystlocId: e.lystloc })) };
}

const linkSchema = z.object({ engineerId: z.number().int().positive().nullable() });

/** Set (or clear) the engineer's Lystloc ID so check-ins, attendance and live position go to them. */
export async function linkStaff(db: Db, empIdRaw: string, raw: unknown) {
  const empId = empIdRaw.trim().slice(0, 60);
  if (!empId) throw invalid({ empId: 'Missing Lystloc employee ID.' });
  const p = linkSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ engineerId: 'Choose an engineer.' });
  return db.transaction(async (tx) => {
    const [holder] = await tx.select({ id: engineers.id, name: engineers.engineerName }).from(engineers).where(and(isNull(engineers.deletedAt), sql`lower(${engineers.lystlocEmployeeId}) = ${empId.toLowerCase()}`)).limit(1);
    if (p.data.engineerId === null) {
      if (holder) await tx.update(engineers).set({ lystlocEmployeeId: '', updatedAt: new Date() }).where(eq(engineers.id, holder.id));
      await tx.update(lystlocAttendance).set({ engineerId: null }).where(eq(lystlocAttendance.empId, empId));
      return { empId, engineerId: null };
    }
    const [eng] = await tx.select().from(engineers).where(and(eq(engineers.id, p.data.engineerId), isNull(engineers.deletedAt))).limit(1);
    if (!eng) throw notFound('Engineer');
    if (holder && holder.id !== eng.id) throw new HttpError(409, `Lystloc ID ${empId} is already set on ${holder.name}. Remove it there first.`);
    await tx.update(engineers).set({ lystlocEmployeeId: empId, updatedAt: new Date() }).where(eq(engineers.id, eng.id));
    await tx.update(lystlocAttendance).set({ engineerId: eng.id }).where(eq(lystlocAttendance.empId, empId));
    return { empId, engineerId: eng.id };
  });
}

// ---- Customers --------------------------------------------------------------------------------

export async function syncLystlocCustomers(db: Db, lsIn: LystlocSettings & { customerApiKey?: string }, fetchFn?: LystlocFetch) {
  const ls = { ...lsIn, apiKey: lsIn.customerApiKey || lsIn.apiKey };
  if (!ls.apiKey) throw new HttpError(400, 'Lystloc API key is not set. Add LYSTLOC_API_KEY to .env and restart.');
  const { customers, pages } = await wrap(fetchCustomers(ls, fetchFn));
  let added = 0;
  for (const c of customers) {
    const r = await db
      .insert(lystlocCustomers)
      .values({ ...c, syncedAt: new Date() })
      .onConflictDoUpdate({ target: lystlocCustomers.customerId, set: { ...c, syncedAt: new Date() } }) // the site link is kept
      .returning({ inserted: sql<boolean>`(xmax = 0)` });
    if (r[0]?.inserted) added++;
  }
  return { customers: customers.length, added, pages };
}

export async function listLystlocCustomers(db: Db, q: { search?: string; linked?: string; page?: number }) {
  const size = 50;
  const page = Math.max(1, q.page ?? 1);
  const s = (q.search ?? '').trim().slice(0, 100);
  const where = and(
    s ? or(ilike(lystlocCustomers.customerName, `%${s}%`), ilike(lystlocCustomers.customerCode, `%${s}%`), ilike(lystlocCustomers.address, `%${s}%`), ilike(lystlocCustomers.empName, `%${s}%`)) : undefined,
    q.linked === 'yes' ? isNotNull(lystlocCustomers.siteId) : q.linked === 'no' ? isNull(lystlocCustomers.siteId) : undefined,
  );
  const [{ total }] = (await db.select({ total: sql<number>`count(*)::int` }).from(lystlocCustomers).where(where)) as [{ total: number }];
  const items = await db
    .select({
      id: lystlocCustomers.id,
      customerId: lystlocCustomers.customerId,
      customerCode: lystlocCustomers.customerCode,
      customerName: lystlocCustomers.customerName,
      address: lystlocCustomers.address,
      latitude: lystlocCustomers.latitude,
      longitude: lystlocCustomers.longitude,
      addedOn: lystlocCustomers.addedOn,
      contactsCount: lystlocCustomers.contactsCount,
      empName: lystlocCustomers.empName,
      siteId: lystlocCustomers.siteId,
      siteName: sites.siteName,
      siteCode: sites.siteCode,
    })
    .from(lystlocCustomers)
    .leftJoin(sites, eq(sites.id, lystlocCustomers.siteId))
    .where(where)
    .orderBy(asc(lystlocCustomers.customerName))
    .limit(size)
    .offset((page - 1) * size);
  const [last] = await db.select({ at: sql<Date | null>`max(${lystlocCustomers.syncedAt})` }).from(lystlocCustomers);
  return { items, total, page, pages: Math.max(1, Math.ceil(total / size)), lastSync: last?.at ?? null };
}

/** Contacts of one Lystloc customer; read from Lystloc the first time or when asked. */
export async function lystlocCustomerContactList(db: Db, lsIn: LystlocSettings & { customerApiKey?: string }, fetchFn: LystlocFetch | undefined, id: number, refresh: boolean) {
  const ls = { ...lsIn, apiKey: lsIn.customerApiKey || lsIn.apiKey };
  const [c] = await db.select().from(lystlocCustomers).where(eq(lystlocCustomers.id, id)).limit(1);
  if (!c) throw notFound('Lystloc customer');
  if ((refresh || !c.contactsSyncedAt) && ls.apiKey) {
    const list = await wrap(fetchCustomerContacts(ls, c.customerId, fetchFn));
    await db.transaction(async (tx) => {
      await tx.delete(lystlocCustomerContacts).where(eq(lystlocCustomerContacts.lystlocCustomerId, id));
      if (list.length) await tx.insert(lystlocCustomerContacts).values(list.map((x) => ({ lystlocCustomerId: id, addedOn: x.date, name: x.name, phone: x.phone, email: x.email, address: x.address, website: x.website, cardImage: x.cardImage })));
      await tx.update(lystlocCustomers).set({ contactsSyncedAt: new Date(), contactsCount: list.length }).where(eq(lystlocCustomers.id, id));
    });
  }
  const contacts = await db.select().from(lystlocCustomerContacts).where(eq(lystlocCustomerContacts.lystlocCustomerId, id)).orderBy(asc(lystlocCustomerContacts.name));
  const [fresh] = await db.select({ at: lystlocCustomers.contactsSyncedAt }).from(lystlocCustomers).where(eq(lystlocCustomers.id, id));
  return { customerId: c.customerId, customerName: c.customerName, contactsSyncedAt: fresh?.at ?? null, contacts };
}

const siteLinkSchema = z.object({ siteId: z.number().int().positive().nullable(), usePin: z.boolean().optional().default(false) });

/** Link a Lystloc customer to a HelpDesk site; optionally give the site Lystloc's pin if it has none. */
export async function linkLystlocCustomerSite(db: Db, id: number, raw: unknown) {
  const p = siteLinkSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ siteId: 'Choose a site.' });
  const [c] = await db.select().from(lystlocCustomers).where(eq(lystlocCustomers.id, id)).limit(1);
  if (!c) throw notFound('Lystloc customer');
  let pinCopied = false;
  if (p.data.siteId) {
    const [site] = await db.select().from(sites).where(and(eq(sites.id, p.data.siteId), isNull(sites.deletedAt))).limit(1);
    if (!site) throw notFound('Site');
    if (p.data.usePin) {
      if (site.latitude !== null) throw invalid({ usePin: 'This site already has a location; it was not changed.' });
      const lat = c.latitude;
      const lng = c.longitude;
      if (lat === null || lng === null || lat < 6 || lat > 38 || lng < 68 || lng > 98) throw invalid({ usePin: 'This Lystloc customer has no usable location.' });
      await db.update(sites).set({ latitude: lat, longitude: lng, locationSource: 'Lystloc customer', locationSetAt: new Date(), locationAccuracyM: null, updatedAt: new Date() }).where(eq(sites.id, site.id));
      pinCopied = true;
    }
  }
  await db.update(lystlocCustomers).set({ siteId: p.data.siteId }).where(eq(lystlocCustomers.id, id));
  return { id, siteId: p.data.siteId, pinCopied };
}
