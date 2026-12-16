/** Engineer Performance + Lystloc verification: the 18 scenarios from the brief. */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';
import { callEngineers, callReschedules, callVisitDays, serviceCalls, sites } from '../src/db/schema.js';
import { zoned } from '../src/performance/checkins.service.js';

const TZ = 'Asia/Kolkata';
const KEY = 'k'.repeat(32);
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** A weekday at least `back` days ago (Mon–Fri). */
const pastWorkday = (back: number) => {
  for (let i = back; ; i++) {
    const d = shift(TODAY, -i);
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w >= 1 && w <= 5) return d;
  }
};
const futureWorkday = () => {
  for (let i = 1; ; i++) {
    const d = shift(TODAY, i);
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w >= 1 && w <= 5) return d;
  }
};
const D = pastWorkday(3);
const at = (day: string, hhmm: string) => zoned(TZ, day, hhmm);
const SITE_A = { lat: 30.3165, lng: 78.0322 };
const SITE_B = { lat: 30.35, lng: 78.07 }; // ~5 km from A

async function setup(env: Record<string, string> = {}) {
  const t = testApp({ LOCATION_API_KEY: KEY, ...env });
  await makeUser('coordinator', 'test-pass-123', true, 'Admin');
  const coord = await loggedIn(t.app, 'coordinator');
  await makeUser('rahul', 'test-pass-123', true, 'Engineer');
  await makeUser('amit', 'test-pass-123', true, 'Engineer');
  const rahulApi = await loggedIn(t.app, 'rahul');
  const customer = await makeCustomer({ customerName: 'Welham Boys School' });
  const contact = await makeContact(customer.id);
  const site = async (name: string, p: { lat: number; lng: number }) =>
    (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: name, address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, latitude: p.lat, longitude: p.lng }).expect(201)).body;
  const siteA = await site('Academic Block', SITE_A);
  const siteB = await site('Hostel', SITE_B);
  const siteC = await site('Old Wing', SITE_A); // no pin: cleared below
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: true, includeSaturday: false, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const skill = (await coord.post('/api/skills', { name: 'CCTV', category: 'CCTV' }).expect(201)).body;
  const cctv = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const cctvSub = (await coord.post('/api/ticket-categories', { categoryName: 'No video', parentId: cctv.id, defaultPriority: 'P3' }).expect(201)).body;
  const fire = (await coord.post('/api/ticket-categories', { categoryName: 'Fire Alarm', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const fireSub = (await coord.post('/api/ticket-categories', { categoryName: 'Panel fault', parentId: fire.id, defaultPriority: 'P3' }).expect(201)).body;
  const eng = async (name: string, emp: string, ly: string, mobile: string, userId?: number) =>
    (await coord.post('/api/engineers', { engineerName: name, erpnextEmployeeId: emp, lystlocEmployeeId: ly, mobile, baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 2 }], canLead: true, maxJobsPerDay: 6, ...(userId ? { userId } : {}) }).expect(201)).body;
  const rahul = await eng('Rahul Negi', 'HR-EMP-1', 'LY-R', '9000000001', rahulApi.user.id);
  const amit = await eng('Amit Rawat', 'HR-EMP-2', 'LY-A', '9000000002');
  const sunil = await eng('Sunil Bisht', 'HR-EMP-3', 'LY-S', '9000000003');
  const kiran = await eng('Kiran Joshi', 'HR-EMP-4', 'LY-K', '9000000004');
  const future = futureWorkday();

  type V = { site: { id: number }; team: number[]; day?: string; slot?: [string, string]; status?: string; cat?: 'cctv' | 'fire'; assigned?: Date; otw?: Record<number, Date>; reached?: Record<number, Date>; started?: Date | null; completed?: Date | null; ticketId?: number };
  const visit = async (v: V) => {
    const ticketId = v.ticketId ?? (await coord.post('/api/tickets', {
      source: 'Phone', customerId: customer.id, siteId: v.site.id, contactId: contact.id,
      categoryId: v.cat === 'fire' ? fire.id : cctv.id, subcategoryId: v.cat === 'fire' ? fireSub.id : cctvSub.id,
      subject: `Job ${Math.random().toString(36).slice(2, 7)}`, description: 'x', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true,
    }).expect(201)).body.id;
    const call = (await coord.post('/api/calls', { ticketId, callType: 'Complaint' }).expect(201)).body;
    const [lead, ...helpers] = v.team;
    await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: future, slotStart: '10:00', slotEnd: '12:00', leadEngineerId: lead, helperIds: helpers, confirmWarnings: true, overbookReason: 'test' }).expect(200);
    const day = v.day ?? D;
    const [s0, s1] = v.slot ?? ['10:00', '12:00'];
    await db.update(serviceCalls).set({ scheduledDate: day, slotStart: s0, slotEnd: s1, status: (v.status ?? 'Completed') as 'Completed', startedAt: v.started === undefined ? at(day, s0) : v.started, completedAt: v.completed === undefined ? (v.status && v.status !== 'Completed' ? null : at(day, s1)) : v.completed, workDone: 'done' }).where(eq(serviceCalls.id, call.id));
    for (const e of v.team) {
      await db.update(callEngineers).set({ assignedAt: v.assigned ?? at(day, '09:00'), onTheWayAt: v.otw?.[e] ?? null, reachedAt: v.reached?.[e] ?? null }).where(and(eq(callEngineers.callId, call.id), eq(callEngineers.engineerId, e)));
    }
    return { ...call, ticketId };
  };
  const push = (events: object[]) => request(t.app).post('/api/integrations/lystloc/events').set('X-Api-Key', KEY).send({ events });
  await coord.put('/api/performance/settings', { ...(await coord.get('/api/performance/settings').expect(200)).body.settings, minSample: 1 }).expect(200);
  return { ...t, coord, rahulApi, siteA, siteB, siteC, cctv, fire, rahul, amit, sunil, kiran, visit, push };
}

const near = (p: { lat: number; lng: number }, metresNorth: number) => ({ latitude: p.lat + metresNorth / 111_320, longitude: p.lng });

describe('Lystloc check-ins → visit verification', () => {
  it('within / outside the geofence, missing GPS, duplicates, several visits a day, needs review, arrival recovered, admin review', async () => {
    const { coord, siteA, siteB, rahul, amit, sunil, visit, push } = await setup();
    // 1 + 5: normal visit, check-in 10 m away → VERIFIED
    const v1 = await visit({ site: siteA, team: [rahul.id], otw: { [rahul.id]: at(D, '09:30') }, reached: { [rahul.id]: at(D, '10:00') }, started: at(D, '10:05'), completed: at(D, '11:05') });
    // 2 + 9: same engineer, second visit that day; forgot "Reached" — check-in at site B
    const v2 = await visit({ site: siteB, team: [rahul.id], slot: ['14:00', '16:00'], otw: { [rahul.id]: at(D, '13:30') }, started: at(D, '14:10'), completed: at(D, '15:10') });
    const r1 = (await push([
      { id: 'e1', employeeId: 'LY-R', type: 'check_in', time: at(D, '10:01').toISOString(), ...near(SITE_A, 10), accuracyM: 8 },
      { id: 'e2', employeeId: 'LY-R', type: 'check_in', time: at(D, '14:05').toISOString(), ...near(SITE_B, 40) },
      { id: 'e2out', employeeId: 'LY-R', type: 'check_out', time: at(D, '15:20').toISOString(), ...near(SITE_B, 30) },
      { id: 'e1', employeeId: 'LY-R', type: 'check_in', time: at(D, '10:01').toISOString(), ...near(SITE_A, 10) }, // 8: duplicate in the same batch
      { id: 'x9', employeeId: 'NOBODY', type: 'IN', time: at(D, '10:00').toISOString() },
    ]).expect(200)).body;
    expect(r1).toMatchObject({ received: 5, added: 4, duplicates: 1, unknownEmployeeIds: ['NOBODY'] });
    expect((await push([{ id: 'e1', employeeId: 'LY-R', type: 'check_in', time: at(D, '10:01').toISOString() }]).expect(200)).body.duplicates).toBe(1); // 8: again later

    const vis = async (callId: number, engineerId: number) =>
      (await coord.get(`/api/performance/visits?from=${D}&to=${D}&engineerId=${engineerId}&pageSize=50`).expect(200)).body.items.find((x: { callId: number }) => x.callId === callId);
    expect(await vis(v1.id, rahul.id)).toMatchObject({ verification: 'VERIFIED', distanceM: 10, reachedSource: 'engineer', travelMin: 30, responseMin: 60, onSiteMin: 60, ftf: true });
    // 2: arrival recovered from the verified check-in; the engineer's own (empty) time is untouched
    const x2 = await vis(v2.id, rahul.id);
    expect(x2).toMatchObject({ verification: 'VERIFIED', reachedAt: null, reachedSource: 'lystloc', travelMin: 35 });
    expect(new Date(x2.recoveredReachedAt).toISOString()).toBe(at(D, '14:05').toISOString());
    const [ce] = await db.select().from(callEngineers).where(and(eq(callEngineers.callId, v2.id), eq(callEngineers.engineerId, rahul.id)));
    expect(ce!.reachedAt).toBeNull();

    // Amit: two visits in the same slot at A and B
    const v3 = await visit({ site: siteA, team: [amit.id], started: null, otw: { [amit.id]: at(D, '09:40') }, reached: { [amit.id]: at(D, '10:00') } }); // 3: forgot "Started"
    const v4 = await visit({ site: siteB, team: [amit.id], status: 'In Progress', otw: {}, reached: { [amit.id]: at(D, '11:00') } }); // 4: not completed
    const r2 = (await push([
      { id: 'a1', employeeId: 'LY-A', type: 'check_in', time: at(D, '10:02').toISOString(), ...near(SITE_A, 20) }, // only A within fence → matched to v3
      { id: 'a2', employeeId: 'LY-A', type: 'check_in', time: at(D, '10:30').toISOString() }, // 7: no GPS + two visits → NEEDS_REVIEW
      { id: 'a3', employeeId: 'LY-A', type: 'check_out', time: at(D, '12:30').toISOString(), ...near(SITE_A, 20) },
    ]).expect(200)).body;
    expect(r2.added).toBe(3);
    expect((await vis(v3.id, amit.id)).verification).toBe('VERIFIED');
    expect((await vis(v4.id, amit.id)).verification).toBe('NEEDS_REVIEW');
    // 4: a check-out never completes a visit
    const [c4] = await db.select().from(serviceCalls).where(eq(serviceCalls.id, v4.id));
    expect(c4).toMatchObject({ status: 'In Progress', completedAt: null });

    // Review queue: link the no-GPS check-in to v4 → UNVERIFIED (7)
    const q = (await coord.get('/api/performance/review').expect(200)).body;
    const ev = q.events.find((e: { matchStatus: string; engineerName: string }) => e.matchStatus === 'NEEDS_REVIEW' && e.engineerName === 'Amit Rawat');
    expect(ev.options.map((o: { callId: number }) => o.callId).sort()).toEqual([v3.id, v4.id].sort());
    expect(q.events.some((e: { matchStatus: string }) => e.matchStatus === 'UNKNOWN_ENGINEER')).toBe(true);
    await coord.put(`/api/performance/events/${ev.id}/link`, { callId: v4.id, note: 'x' }).expect(422);
    await coord.put(`/api/performance/events/${ev.id}/link`, { callId: v4.id, note: 'Amit confirmed on phone' }).expect(200);
    expect((await vis(v4.id, amit.id)).verification).toBe('UNVERIFIED');

    // 6: outside the geofence → FLAGGED; admin reviews it, with a note and an audit line
    const v6 = await visit({ site: siteA, team: [sunil.id], otw: { [sunil.id]: at(D, '09:30') }, reached: { [sunil.id]: at(D, '10:00') } });
    await push([{ id: 's1', employeeId: 'LY-S', type: 'check_in', time: at(D, '10:03').toISOString(), ...near(SITE_A, 1500) }]).expect(200);
    expect(await vis(v6.id, sunil.id)).toMatchObject({ verification: 'FLAGGED', distanceM: expect.any(Number) });
    expect((await vis(v6.id, sunil.id)).distanceM).toBeGreaterThan(1400);
    await coord.put(`/api/performance/verifications/${v6.id}/${sunil.id}`, { status: 'VERIFIED' }).expect(422);
    await coord.put(`/api/performance/verifications/${v6.id}/${sunil.id}`, { status: 'VERIFIED', note: 'Site pin is at the old gate; he was at the new block' }).expect(200);
    expect(await vis(v6.id, sunil.id)).toMatchObject({ verification: 'VERIFIED', verificationReviewed: true });
    const timeline = (await coord.get(`/api/calls/${v6.id}`).expect(200)).body.timeline.map((a: { message: string }) => a.message);
    expect(timeline.some((m: string) => /Visit check for Sunil Bisht: VERIFIED by Test Coordinator \(automatic: FLAGGED\)/.test(m))).toBe(true);
    // A later re-match keeps the admin's decision
    await coord.post('/api/performance/rematch', {}).expect(200);
    expect((await vis(v6.id, sunil.id)).verification).toBe('VERIFIED');
    await coord.put(`/api/performance/verifications/${v6.id}/${sunil.id}`, { status: 'AUTO' }).expect(200);
    expect((await vis(v6.id, sunil.id)).verification).toBe('FLAGGED');
  });

  it('Lystloc API: only site visits verify; fussy format found; repeat runs add nothing; key never shown', async () => {
    const t = await setup({ LYSTLOC_API_KEY: 'LY-KEY-123' });
    const { coord: admin, siteA, rahul, visit } = t;
    const v = await visit({ site: siteA, team: [rahul.id], reached: { [rahul.id]: at(D, '10:00') } });
    const s = (await admin.get('/api/performance/settings')).body;
    expect(s.lystlocApi).toEqual({ configured: true, url: 'https://api.lystloc.com' });
    await admin.post('/api/performance/sync-lystloc', { from: D, to: D }).expect(409); // source is push
    await admin.put('/api/performance/settings', { ...s.settings, checkinSource: 'lystloc' }).expect(200);
    t.lystloc.state.days[D] = [
      {
        emp_id: 'HR-EMP-1',
        name: 'Rahul Negi',
        logins: [
          {
            // Day login at the office: attendance, never a site visit
            in_time: `${D} 09:05:00`, in_latitude: '30.3400', in_longitude: '78.0100', out_time: `${D} 18:10:00`, out_latitude: '30.3400', out_longitude: '78.0100',
            checkins: [
              { in_time: `${D} 10:03:12`, in_latitude: String(SITE_A.lat + 25 / 111_320), in_longitude: String(SITE_A.lng), out_time: `${D} 11:40:00`, out_latitude: String(SITE_A.lat), out_longitude: String(SITE_A.lng) },
              { in_time: `${D} 16:00:00`, in_latitude: '', in_longitude: '', out_time: '' }, // still checked in, no GPS
            ],
          },
        ],
      },
      { emp_id: 'HR-EMP-99', name: 'Someone else', logins: [{ checkins: [{ in_time: `${D} 12:00:00` }] }] },
    ];
    const r = (await admin.post('/api/performance/sync-lystloc', { from: D, to: D }).expect(200)).body;
    expect(r).toMatchObject({ added: 4, days: 1, employees: 2, format: 'form/Asia/kolkata', unknownEmployeeIds: ['HR-EMP-99'] });
    expect(t.lystloc.state.calls[0]!.type).toMatch(/json/); // tried JSON first
    const x = (await admin.get(`/api/performance/visits?from=${D}&to=${D}`).expect(200)).body.items.find((i: { callId: number }) => i.callId === v.id);
    expect(x).toMatchObject({ verification: 'VERIFIED', distanceM: 25 });
    // The visit page shows it per engineer, with the Lystloc ID
    const cd = (await admin.get(`/api/calls/${v.id}`).expect(200)).body;
    expect(cd.engineers.find((e: { id: number }) => e.id === rahul.id)).toMatchObject({ lystlocId: 'LY-R', verification: { status: 'VERIFIED', distanceM: 25, reviewed: false } });
    expect((await admin.post('/api/performance/sync-lystloc', { from: D, to: D }).expect(200)).body).toMatchObject({ added: 0, duplicates: 4 });
    // Wrong key: clear message, key not echoed
    t.lystloc.state.key = 'OTHER';
    const bad = (await admin.post('/api/performance/sync-lystloc', { from: D, to: D }).expect(502)).body.error;
    expect(bad).toMatch(/Invalid API key/);
    expect(bad).not.toContain('LY-KEY-123');
  });

  it('ERPNext Employee Checkin source: IN/OUT, IST times, older HRMS without GPS fields', async () => {
    const { app, coord, erp, siteA, rahul, visit } = await setup();
    const v = await visit({ site: siteA, team: [rahul.id], reached: { [rahul.id]: at(D, '10:00') } });
    const s = (await coord.get('/api/performance/settings')).body.settings;
    await coord.post('/api/performance/sync-erpnext', {}).expect(409); // source is push
    await coord.put('/api/performance/settings', { ...s, checkinSource: 'erpnext' }).expect(200);
    await request(app).post('/api/integrations/lystloc/events').set('X-Api-Key', KEY).send({ events: [{ id: 'p', employeeId: 'LY-R', type: 'check_in', time: new Date().toISOString() }] }).expect(409);
    erp.state.checkins = [
      { name: 'EMP-CKIN-0001', employee: 'HR-EMP-1', time: `${D} 10:02:00`, log_type: 'IN', latitude: SITE_A.lat + 30 / 111_320, longitude: SITE_A.lng, device_id: 'Lystloc' },
      { name: 'EMP-CKIN-0002', employee: 'HR-EMP-1', time: `${D} 12:10:00.000000`, log_type: 'OUT', latitude: SITE_A.lat, longitude: SITE_A.lng, device_id: 'Lystloc' },
      { name: 'EMP-CKIN-0003', employee: 'HR-EMP-1', time: `${D} 09:00:00`, log_type: '', device_id: 'Biometric' },
    ];
    const res = (await coord.post('/api/performance/sync-erpnext', { from: D }).expect(200)).body;
    expect(res).toMatchObject({ added: 2, skippedNoInOut: 1, gpsFields: true });
    const x = (await coord.get(`/api/performance/visits?from=${D}&to=${D}`).expect(200)).body.items.find((i: { callId: number }) => i.callId === v.id);
    expect(x).toMatchObject({ verification: 'VERIFIED', distanceM: 30 });
    expect((await coord.get('/api/performance/settings')).body.lastSync).toMatchObject({ added: 2 });
    // Older HRMS: no latitude/longitude → read without, stays unverified
    erp.state.checkinNoGps = true;
    erp.state.checkins = [{ name: 'EMP-CKIN-0004', employee: 'HR-EMP-1', time: `${D} 10:20:00`, log_type: 'IN' }];
    expect((await coord.post('/api/performance/sync-erpnext', { from: D }).expect(200)).body).toMatchObject({ added: 1, gpsFields: false });
  });
});

describe('Engineer Performance figures', () => {
  it('medians with sample sizes, multi-day work, first-time fix, cancelled, categories, previous period, CSV, insufficient data', async () => {
    const { coord, siteA, siteB, rahul, amit, kiran, visit, cctv, fire } = await setup();
    const D0 = pastWorkday(4) < D ? pastWorkday(4) : shift(D, -1);
    // Rahul: travel 20, 30, 40 (and one 3-hour outlier) → median 35
    const base = { site: siteA, team: [rahul.id] };
    await visit({ ...base, otw: { [rahul.id]: at(D, '09:40') }, reached: { [rahul.id]: at(D, '10:00') }, started: at(D, '10:00'), completed: at(D, '10:30') });
    await visit({ ...base, slot: ['11:00', '12:00'], otw: { [rahul.id]: at(D, '10:30') }, reached: { [rahul.id]: at(D, '11:00') }, started: at(D, '11:00'), completed: at(D, '11:45') });
    const v3 = await visit({ ...base, slot: ['13:00', '14:00'], otw: { [rahul.id]: at(D, '12:20') }, reached: { [rahul.id]: at(D, '13:00') }, started: at(D, '13:00'), completed: at(D, '14:00') });
    await visit({ ...base, site: siteB, slot: ['18:00', '19:00'], otw: { [rahul.id]: at(D, '15:00') }, reached: { [rahul.id]: at(D, '18:00') }, started: at(D, '18:00'), completed: at(D, '18:20') });
    // 10: engineer asked to reschedule → not a first-time fix; a customer reschedule is fine (v3)
    await db.insert(callReschedules).values({ callId: v3.id, fromDate: D, toDate: D, requestedBy: 'Customer', reason: 'Principal away' });
    const vR = await visit({ ...base, slot: ['15:00', '16:00'], otw: {}, reached: {} });
    await db.insert(callReschedules).values({ callId: vR.id, fromDate: D0, toDate: D, requestedBy: 'Engineer', reason: 'Needed a ladder' });
    // 11 + 14 + 16: left pending the day before (10:00–13:00), finished today (10:00–12:00) → 5 h, two sessions
    const vM = await visit({ site: siteB, team: [amit.id], otw: { [amit.id]: at(D, '09:30') }, reached: { [amit.id]: at(D, '10:00') }, started: at(D0, '10:05'), completed: at(D, '12:00') });
    await db.insert(callVisitDays).values({ callId: vM.id, visitDate: D0, engineerNames: 'Amit Rawat', reachedAt: at(D0, '10:00'), leftAt: at(D0, '13:00'), workDone: 'half', pendingWork: 'rest', reason: 'More time needed' });
    // 15: incomplete — left pending day without an arrival time → left out of time on site
    const vI = await visit({ site: siteA, team: [amit.id], cat: 'fire', otw: { [amit.id]: at(D, '13:00') }, reached: { [amit.id]: at(D, '13:20') }, started: at(D0, '14:00'), completed: at(D, '15:00') });
    await db.insert(callVisitDays).values({ callId: vI.id, visitDate: D0, engineerNames: 'Amit Rawat', reachedAt: null, leftAt: at(D0, '16:00'), workDone: 'x', pendingWork: 'y', reason: 'Material needed' });
    // Follow-up on the same ticket after completion → not a first-time fix
    const vF = await visit({ site: siteA, team: [amit.id], cat: 'fire', otw: { [amit.id]: at(D, '16:00') }, reached: { [amit.id]: at(D, '16:30') }, started: at(D, '16:30'), completed: at(D, '17:00') });
    await visit({ site: siteA, team: [amit.id], cat: 'fire', ticketId: vF.ticketId, status: 'Scheduled', day: shift(D, 1), started: null, completed: null });
    // 12: cancelled — not in any figure
    await visit({ ...base, status: 'Cancelled', started: null, completed: null });
    // Previous period: one visit
    await visit({ ...base, day: shift(D, -10), otw: { [rahul.id]: at(shift(D, -10), '09:00') }, reached: { [rahul.id]: at(shift(D, -10), '10:00') } });

    const q = `from=${D}&to=${D}`;
    const p = (await coord.get(`/api/performance?${q}&engineerId=${rahul.id}`).expect(200)).body;
    expect(p.cards).toMatchObject({ completed: 5, cancelled: 1, travel: { value: 35, n: 4 }, onSite: { value: 45, n: 5 } });
    expect(p.cards.ftf).toMatchObject({ n: 5, fixed: 4, value: 80 });
    expect(p.previous).toEqual({ from: shift(D, -1), to: shift(D, -1) });
    // 13: two engineers → separate rows; categories kept apart
    const all = (await coord.get(`/api/performance?${q}`).expect(200)).body;
    expect(all.mixedCategories).toBe(true);
    const rows = all.table.map((r: { engineerName: string; categoryName: string; completed: number }) => [r.engineerName, r.categoryName, r.completed]);
    expect(rows).toEqual([['Amit Rawat', 'CCTV', 1], ['Amit Rawat', 'Fire Alarm', 2], ['Rahul Negi', 'CCTV', 5]]);
    const amitCctv = all.table.find((r: { engineerName: string; categoryName: string }) => r.engineerName === 'Amit Rawat' && r.categoryName === 'CCTV');
    expect(amitCctv).toMatchObject({ onSite: { value: 300, n: 1 }, ftf: { fixed: 0, n: 1 } });
    const amitFire = all.table.find((r: { engineerName: string; categoryName: string }) => r.engineerName === 'Amit Rawat' && r.categoryName === 'Fire Alarm');
    expect(amitFire).toMatchObject({ onSite: { n: 1, value: 30 }, ftf: { fixed: 0, n: 2 } });
    expect((await coord.get(`/api/performance?${q}&categoryId=${fire.id}`).expect(200)).body.table).toHaveLength(1);
    // Drill-down tells why a figure is left out
    const visits = (await coord.get(`/api/performance/visits?${q}&engineerId=${amit.id}`).expect(200)).body.items;
    expect(visits.find((x: { callId: number }) => x.callId === vI.id).excluded).toContain(`Time on site: A left-pending day (${D0}) has no arrival time`);
    expect(visits.find((x: { callId: number }) => x.callId === vF.id)).toMatchObject({ ftf: false, ftfReason: 'Needed a follow-up visit' });
    // 17: minimum sample 5 → Insufficient data
    await coord.put('/api/performance/settings', { ...(await coord.get('/api/performance/settings')).body.settings, minSample: 5 }).expect(200);
    const strict = (await coord.get(`/api/performance?${q}&categoryId=${cctv.id}&engineerId=${amit.id}`).expect(200)).body;
    expect(strict.cards.onSite).toEqual({ value: null, n: 1, insufficient: true });
    // CSV
    const csv = await coord.get(`/api/performance/export.csv?${q}`).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Rahul Negi,CCTV,5');
    expect(csv.text).toContain('Insufficient data');
    // 18: an engineer with no visits
    const k = (await coord.get(`/api/performance/engineers/${kiran.id}`).expect(200)).body;
    expect(k.trend).toHaveLength(6);
    expect(k.summary).toMatchObject({ completed: 0, travel: { n: 0, insufficient: true }, ftf: { n: 0, value: null } });
  });

  it('who sees what: an engineer only their own; settings Admin only', async () => {
    const { app, coord, rahulApi, siteA, rahul, amit, visit } = await setup();
    await visit({ site: siteA, team: [rahul.id] });
    await visit({ site: siteA, team: [amit.id] });
    const mine = (await rahulApi.get(`/api/performance?from=${D}&to=${D}`).expect(200)).body;
    expect(mine.scope).toBe('own');
    expect(mine.table.map((r: { engineerName: string }) => r.engineerName)).toEqual(['Rahul Negi']);
    expect((await rahulApi.get(`/api/performance?from=${D}&to=${D}&engineerId=${amit.id}`).expect(200)).body.table.map((r: { engineerName: string }) => r.engineerName)).toEqual(['Rahul Negi']);
    await rahulApi.get(`/api/performance/engineers/${amit.id}`).expect(404);
    await rahulApi.get(`/api/performance/engineers/${rahul.id}`).expect(200);
    await rahulApi.get('/api/performance/review').expect(403);
    await rahulApi.get('/api/performance/settings').expect(403);
    const s = (await coord.get('/api/performance/settings')).body.settings;
    await makeUser('sc', 'test-pass-123', true, 'Service Coordinator');
    const sc = await loggedIn(app, 'sc');
    await sc.put('/api/performance/settings', s).expect(403);
    await sc.get(`/api/performance?from=${D}&to=${D}`).expect(200);
    await coord.put('/api/performance/settings', { ...s, geofenceM: 10 }).expect(422);
  });

  it('Lystloc attendance day, live tracking, staff links and customers', async () => {
    const t = await setup({ LYSTLOC_API_KEY: 'LY-KEY-123' });
    const { coord, siteA, siteC, rahul, amit, sunil } = t;
    const ly = t.lystloc.state;
    // Customers (2 pages) + contacts
    ly.customerPages = [
      [{ name: 'Rahul Negi', emp_id: 'LY-R', customer_details: [{ customer_id: 77, customer_code: 'C77', customer_name: 'Welham Academic', customer_address: 'Mall Rd', latitude: '30.3170', longitude: '78.0330', date: '2026-12-01', no_of_contacts: 1 }] }],
      [{ name: 'Amit Rawat', emp_id: 'LY-A', customer_details: [{ customer_id: 78, customer_name: 'Doon Mall', customer_address: '', latitude: '', longitude: '', no_of_contacts: 0 }] }],
    ];
    ly.contacts['77'] = [{ date: '2026-12-01', contact_name: 'Mr Rawat', contact_phone: '9876543210', contact_email: 'r@x.in', contact_address: '', contact_website: '', business_card_img: 'javascript:alert(1)' }];
    expect((await coord.post('/api/lystloc/customers/refresh', {}).expect(200)).body).toEqual({ customers: 2, added: 2, pages: 2 });
    expect((await coord.post('/api/lystloc/customers/refresh', {}).expect(200)).body.added).toBe(0);
    const cl = (await coord.get('/api/lystloc/customers?search=welham').expect(200)).body;
    expect(cl.items).toHaveLength(1);
    const c77 = cl.items[0];
    const contacts = (await coord.get(`/api/lystloc/customers/${c77.id}/contacts`).expect(200)).body;
    expect(contacts.contacts).toEqual([expect.objectContaining({ name: 'Mr Rawat', phone: '9876543210', cardImage: '' })]);
    // Link to a site: copy the pin only where the site has none
    await db.update(sites).set({ latitude: null, longitude: null }).where(eq(sites.id, siteC.id));
    await coord.put(`/api/lystloc/customers/${c77.id}/site`, { siteId: siteA.id, usePin: true }).expect(422);
    expect((await coord.put(`/api/lystloc/customers/${c77.id}/site`, { siteId: siteC.id, usePin: true }).expect(200)).body.pinCopied).toBe(true);
    const [sc] = await db.select().from(sites).where(eq(sites.id, siteC.id));
    expect(sc).toMatchObject({ latitude: 30.317, longitude: 78.033, locationSource: 'Lystloc customer' });

    // Attendance: a past day (push source = attendance only, no visit verification)
    ly.days[D] = [
      {
        emp_id: 'LY-R',
        name: 'Rahul Negi',
        logins: [
          {
            in_time: `${D} 09:00:00`, in_location: 'Office, Ballupur', in_latitude: '30.34', in_longitude: '78.01', out_time: `${D} 18:00:00`, out_location: 'Office', out_latitude: '30.34', out_longitude: '78.01',
            checkins: [
              { in_time: `${D} 10:00:00`, in_location: 'Mall Rd, Dehradun', in_latitude: '30.3171', in_longitude: '78.0331', out_time: `${D} 11:30:00`, out_location: 'Mall Rd', out_latitude: '30.3171', out_longitude: '78.0331', customer_id: 77, in_meeting_notes: [{ field_name: 'Work', field_type: 'text', field_value: 'NVR replaced' }] },
            ],
          },
        ],
      },
      { emp_id: 'HR-EMP-2', name: 'Amit Rawat', logins: [{ in_time: `${D} 09:30:00`, checkins: [] }] }, // forgot to check out
      { emp_id: 'LY-X', name: 'New Staff', logins: [] },
    ];
    expect((await coord.post('/api/lystloc/attendance/refresh', { date: D }).expect(200)).body).toMatchObject({ day: D, employees: 3, checkinsAdded: 0 });
    const b = (await coord.get(`/api/lystloc/attendance?date=${D}`).expect(200)).body;
    const pr = (id: number | null, name?: string) => b.people.find((p: { engineerId: number | null; engineerName: string }) => (id ? p.engineerId === id : p.engineerName === name));
    expect(pr(rahul.id)).toMatchObject({ status: 'Checked out', workedMin: 540, visitMin: 90, missedCheckout: false });
    expect(pr(rahul.id).visits[0]).toMatchObject({ minutes: 90, customerName: 'Welham Academic', in: { address: 'Mall Rd, Dehradun', lat: 30.3171 }, notes: [{ field: 'Work', value: 'NVR replaced' }] });
    expect(pr(amit.id)).toMatchObject({ status: 'Checked out', missedCheckout: true, lastOut: null });
    expect(pr(sunil.id)).toMatchObject({ status: 'Absent', visits: [] });
    expect(pr(null, 'New Staff')).toMatchObject({ engineerId: null, status: 'Absent' });
    expect(b.counts).toMatchObject({ visits: 1, visitMin: 90 });

    // Today: open login = Present (green), closed = Checked out (red)
    ly.days[TODAY] = [
      { emp_id: 'LY-R', name: 'Rahul Negi', logins: [{ in_time: `${TODAY} 00:00:01`, checkins: [{ in_time: `${TODAY} 00:00:05`, in_latitude: '30.3', in_longitude: '78.0' }] }] },
      { emp_id: 'LY-A', name: 'Amit Rawat', logins: [{ in_time: `${TODAY} 00:00:01`, out_time: `${TODAY} 00:00:30` }] },
    ];
    await coord.post('/api/lystloc/attendance/refresh', {}).expect(200);
    const tb = (await coord.get('/api/lystloc/attendance').expect(200)).body;
    expect(tb.isToday).toBe(true);
    const rToday = tb.people.find((p: { engineerId: number }) => p.engineerId === rahul.id);
    expect(rToday.status).toBe('Present');
    expect(rToday.visits[0].open).toBe(true); // still at the site: time keeps running
    expect(tb.people.find((p: { engineerId: number }) => p.engineerId === amit.id).status).toBe('Checked out');

    // Live tracking → Live Map (address + Present dot); same time again adds nothing
    const seen = new Date(Date.now() - 60_000).toISOString().slice(0, 19).replace('T', ' ');
    ly.live = [
      { emp_id: 'LY-R', name: 'Rahul Negi', latitude: '30.3201', longitude: '78.0401', last_seen_utc: seen, short_address: 'Rajpur Rd, Dehradun', long_address: '' },
      { emp_id: 'LY-X', name: 'New Staff', latitude: '30.1', longitude: '78.1', last_seen_utc: seen, short_address: 'ISBT' },
    ];
    expect((await coord.post('/api/lystloc/live/refresh', {}).expect(200)).body).toEqual({ employees: 2, moved: 1, unknownEmployeeIds: ['LY-X'] });
    expect((await coord.post('/api/lystloc/live/refresh', {}).expect(200)).body.moved).toBe(0);
    // Lystloc refuses a blank emp_id: ask per known employee instead
    ly.liveNeedsEmp = true;
    ly.live[0]!.last_seen_utc = new Date(Date.now() - 30_000).toISOString().slice(0, 19).replace('T', ' ');
    const per = (await coord.post('/api/lystloc/live/refresh', {}).expect(200)).body;
    expect(per).toMatchObject({ perEmployee: true, moved: 1 });
    ly.liveNeedsEmp = false;
    // A Lystloc that wants no timezone on live tracking
    ly.liveNoTimezone = true;
    ly.live[0]!.last_seen_utc = new Date(Date.now() - 20_000).toISOString().slice(0, 19).replace('T', ' ');
    expect((await coord.post('/api/lystloc/live/refresh', {}).expect(200)).body).toMatchObject({ moved: 1 });
    ly.liveNoTimezone = false;
    // Refused every way: one clear message listing what was tried
    ly.liveRefuseAll = true;
    const all = (await coord.post('/api/lystloc/live/refresh', {}).expect(502)).body.error;
    expect(all).toMatch(/emp_id blank → Invalid Input/);
    expect(all).toMatch(/no emp_id, no timezone → Invalid Input/);
    expect(all).toMatch(/single staff: emp_id LY-/);
    ly.liveRefuseAll = false;
    const live = (await coord.get('/api/live/engineers').expect(200)).body.engineers.find((e: { id: number }) => e.id === rahul.id);
    expect(live).toMatchObject({ address: 'Rajpur Rd, Dehradun', source: 'Lystloc', position: { lat: 30.3201, lng: 78.0401 }, attendance: { status: 'Present' } });

    // Staff: link the new Lystloc employee to an engineer; an ID in use elsewhere is refused
    const staff = (await coord.get('/api/lystloc/staff').expect(200)).body.staff;
    expect(staff.find((x: { empId: string }) => x.empId === 'LY-X')).toMatchObject({ engineerId: null, address: 'ISBT' });
    await coord.put('/api/lystloc/staff/LY-X', { engineerId: sunil.id }).expect(200);
    expect((await coord.get(`/api/lystloc/attendance?date=${D}`).expect(200)).body.people.find((p: { engineerId: number }) => p.engineerId === sunil.id).empName).toBe('New Staff');
    await coord.put('/api/lystloc/staff/LY-R', { engineerId: amit.id }).expect(409);
    // Wrong key: clear message, key never echoed
    ly.key = 'OTHER';
    const bad = (await coord.post('/api/lystloc/live/refresh', {}).expect(502)).body.error;
    expect(bad).toMatch(/Invalid API key/);
    expect(bad).not.toContain('LY-KEY-123');
  });

  it('Lystloc times in other formats, visits at employee level, Lystloc attendance word', async () => {
    const { lyLocal } = await import('../src/performance/lystloc-adapter.js');
    expect(lyLocal('2026-12-16 09:05:07', D)).toEqual({ day: '2026-12-16', time: '09:05:07' });
    expect(lyLocal('16-12-2026 09:05 PM', D)).toEqual({ day: '2026-12-16', time: '21:05:00' });
    expect(lyLocal('16/12/2026 12:10 am', D)).toEqual({ day: '2026-12-16', time: '00:10:00' });
    expect(lyLocal('9:30', '2026-12-01')).toEqual({ day: '2026-12-01', time: '09:30:00' });
    expect(lyLocal('0000-00-00 00:00:00', D)).toBeNull();
    expect(lyLocal('', D)).toBeNull();
    const t = await setup({ LYSTLOC_API_KEY: 'LY-KEY-123' });
    const { coord, rahul, amit } = t;
    t.lystloc.state.days[D] = [
      { emp_id: 'LY-R', name: 'Rahul', attendance: 'Present', logins: [{ in_time: `16-12-2026 09:00 AM`.replace('16-12-2026', D.split('-').reverse().join('-')) }], checkins: [{ in_time: `${D} 10:00:00`, out_time: `${D} 10:45:00`, in_latitude: '30.3', in_longitude: '78.0' }] },
      { emp_id: 'LY-A', name: 'Amit', attendance: 'Present', logins: [] },
    ];
    await coord.post('/api/lystloc/attendance/refresh', { date: D }).expect(200);
    const b = (await coord.get(`/api/lystloc/attendance?date=${D}`).expect(200)).body;
    const r = b.people.find((p: { engineerId: number }) => p.engineerId === rahul.id);
    expect(r).toMatchObject({ visitMin: 45, lystlocStatus: 'Present' });
    expect(r.sessions).toHaveLength(1);
    expect(r.raw).toMatchObject({ emp_id: 'LY-R' }); // Admin sees what Lystloc sent
    expect(b.people.find((p: { engineerId: number }) => p.engineerId === amit.id).status).toBe('Checked out'); // past day, Lystloc says Present
  });
});
