/** Maps & tracking: site location link, trip, travel allowance, live map, Lystloc push, customer tracking. */
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { notifications, serviceCalls, sites } from '../src/db/schema.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const OFFICE = { lat: 30.3345, lng: 78.0107 }; // Dehradun
const SITE = { lat: 29.8649, lng: 77.8966 }; // Roorkee, ~53 km straight

async function setup(env: Record<string, string> = {}) {
  const t = testApp(env);
  const { app } = t;
  await makeUser('nitin', 'test-pass-123', true, 'Admin');
  const admin = await loggedIn(app, 'nitin');
  const coord = await loggedIn(app);
  await makeUser('acct', 'test-pass-123', true, 'Accounts Team');
  const acct = await loggedIn(app, 'acct');
  const rUser = await makeUser('rahul', 'test-pass-123', true, 'Engineer');
  const aUser = await makeUser('amit', 'test-pass-123', true, 'Engineer');
  const rahulApp = await loggedIn(app, 'rahul');
  const amitApp = await loggedIn(app, 'amit');

  const customer = await makeCustomer({ customerName: 'IIT Roorkee' });
  const contact = await makeContact(customer.id);
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, {
    siteName: 'Main Gate', address: 'Haridwar Road', city: 'Roorkee', state: 'Uttarakhand', pincode: '247667', zoneId: ZONE.rishikesh, latitude: SITE.lat, longitude: SITE.lng, contactId: contact.id,
  }).expect(201)).body;
  const skill = (await coord.post('/api/skills', { name: 'CCTV', category: 'CCTV' }).expect(201)).body;
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const eng = (o: Record<string, unknown>) =>
    coord.post('/api/engineers', { baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 2 }], canLead: true, ...o }).expect(201).then((x) => x.body);
  const rahul = await eng({ engineerName: 'Rahul Negi', erpnextEmployeeId: 'HR-EMP-0001', lystlocEmployeeId: 'LY-17', mobile: '9000000001', userId: rUser.id });
  const amit = await eng({ engineerName: 'Amit', erpnextEmployeeId: 'HR-EMP-0002', mobile: '9000000002', userId: aUser.id });

  await admin.put('/api/travel/settings', { officeLabel: 'Head office, Ballupur', officeLatitude: OFFICE.lat, officeLongitude: OFFICE.lng, ratePerKm: 4, officePhone: '+91 90450 94400' }).expect(200);

  const newCall = async () => {
    const c = (await coord.post('/api/calls', { callType: 'Inspection', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subject: 'Yearly inspection', priority: 'P3' }).expect(201)).body;
    await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: TODAY, slotStart: '10:00', slotEnd: '12:00', leadEngineerId: rahul.id, helperIds: [amit.id], confirmWarnings: true }).expect(200);
    return c;
  };
  return { ...t, admin, coord, acct, rahulApp, amitApp, customer, contact, site, cat, rahul, amit, newCall };
}

const near = { latitude: SITE.lat + 0.0005, longitude: SITE.lng, accuracyM: 15 }; // ~55 m

describe('site location from the customer', () => {
  it('site without location → link → customer shares → saved for good; link used once', async () => {
    const { app, coord, customer, contact } = await setup();
    const s = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Hostel 4', address: 'Campus', city: 'Roorkee', state: 'Uttarakhand', pincode: '247667', zoneId: ZONE.rishikesh, contactId: contact.id }).expect(201)).body;
    expect(s).toMatchObject({ latitude: null, longitude: null, locationSource: 'Entered' });
    // One coordinate alone is refused
    await coord.put(`/api/customers/${customer.id}/sites/${s.id}`, { ...s, latitude: 29.9, longitude: '' }).expect(422);

    const link = (await coord.post(`/api/customers/${customer.id}/sites/${s.id}/location-request`).expect(200)).body;
    expect(link.url).toMatch(/\/l\/[A-Za-z0-9_-]{32}$/);
    expect(link.whatsappUrl).toMatch(/^https:\/\/wa\.me\/919\d{9}\?text=/);
    const token = link.url.split('/l/')[1];

    const pub = request(app);
    expect((await pub.get(`/api/public/site-location/${token}`).expect(200)).body).toMatchObject({ status: 'open', siteName: 'Hostel 4', customerName: 'IIT Roorkee' });
    await pub.post(`/api/public/site-location/${token}`).set('X-Requested-With', 'HelpDeskPro').send({ latitude: 51.5, longitude: -0.1, method: 'current' }).expect(422);
    await pub.post(`/api/public/site-location/${token}`).set('X-Requested-With', 'HelpDeskPro').send({ latitude: 29.8701, longitude: 77.8912, accuracyM: 12.4, method: 'current' }).expect(200);
    await pub.post(`/api/public/site-location/${token}`).set('X-Requested-With', 'HelpDeskPro').send({ latitude: 29.8, longitude: 77.8, method: 'map' }).expect(409);
    expect((await pub.get(`/api/public/site-location/${token}`)).body.status).toBe('used');
    await pub.get('/api/public/site-location/not-a-real-token-at-all-xx').expect(404);

    const [row] = await db.select().from(sites).where(eq(sites.id, s.id));
    expect(row).toMatchObject({ latitude: 29.8701, longitude: 77.8912, locationSource: 'Customer link', locationAccuracyM: 12 });
    const n = await db.select().from(notifications).where(eq(notifications.userId, coord.user.id));
    expect(n.map((x) => x.title)).toContain('Location received: Hostel 4');

    // A new link stops the old open one; editing other fields keeps "Customer link"
    await coord.put(`/api/customers/${customer.id}/sites/${s.id}`, { ...s, latitude: 29.8701, longitude: 77.8912, accessNotes: 'Gate 2' }).expect(200);
    expect((await db.select().from(sites).where(eq(sites.id, s.id)))[0]!.locationSource).toBe('Customer link');
    const a = (await coord.post(`/api/customers/${customer.id}/sites/${s.id}/location-request`)).body.url.split('/l/')[1];
    await coord.post(`/api/customers/${customer.id}/sites/${s.id}/location-request`).expect(200);
    expect((await pub.get(`/api/public/site-location/${a}`)).body.status).toBe('expired');
  });

  it('engineer at the site saves the phone position; needs a job there and a good fix', async () => {
    const { coord, customer, rahulApp, amitApp, rahul, cat, contact } = await setup();
    const s = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Library', address: 'Campus', city: 'Roorkee', state: 'Uttarakhand', pincode: '247667', zoneId: ZONE.rishikesh }).expect(201)).body;
    const c = (await coord.post('/api/calls', { callType: 'Inspection', customerId: customer.id, siteId: s.id, contactId: contact.id, categoryId: cat.id, subject: 'Survey', priority: 'P3' }).expect(201)).body;
    await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: TODAY, leadEngineerId: rahul.id, confirmWarnings: true }).expect(200);

    await amitApp.post(`/api/sites/${s.id}/location/device`, { latitude: 29.86, longitude: 77.89, accuracyM: 10 }).expect(403);
    expect((await rahulApp.post(`/api/sites/${s.id}/location/device`, { latitude: 29.86, longitude: 77.89, accuracyM: 400 }).expect(422)).body.fields.form).toMatch(/not exact enough/);
    const ok = (await rahulApp.post(`/api/sites/${s.id}/location/device`, { latitude: 29.86, longitude: 77.89, accuracyM: 9 }).expect(200)).body;
    expect(ok).toMatchObject({ locationSource: 'Engineer at site', locationAccuracyM: 9 });
    expect((await rahulApp.post(`/api/sites/${s.id}/location/device`, { latitude: 29.861, longitude: 77.89, accuracyM: 9 }).expect(409)).body.needsConfirm).toBe(true);
    await rahulApp.post(`/api/sites/${s.id}/location/device`, { latitude: 29.861, longitude: 77.89, accuracyM: 9, replace: true }).expect(200);
  });

  it('reads a pin from a Google Maps link or pasted numbers', async () => {
    const { coord } = await setup();
    expect((await coord.post('/api/maps/parse', { text: 'https://www.google.com/maps/place/IIT+Roorkee/@29.8649,77.8966,17z/data=!3d29.86512!4d77.89601' }).expect(200)).body).toEqual({ lat: 29.86512, lng: 77.89601 });
    expect((await coord.post('/api/maps/parse', { text: '30.3165, 78.0322' }).expect(200)).body).toEqual({ lat: 30.3165, lng: 78.0322 });
    await coord.post('/api/maps/parse', { text: 'Near the clock tower' }).expect(422);
  });
});

describe('trip and travel allowance', () => {
  it('On the way → Reached (geo-fence check) → claim with road km × rate; team gets claims on Completed', async () => {
    const { coord, rahulApp, amitApp, acct, newCall, rahul, amit, push } = await setup();
    const c = await newCall();
    const map = (await rahulApp.get(`/api/calls/${c.id}/job-map`).expect(200)).body;
    expect(map.base.label).toBe('Head office, Ballupur');
    expect(map.allowance.method).toBe('road');
    expect(map.allowance.oneWayKm).toBeGreaterThan(60); // straight ~54 km × 1.25
    expect(map.navigateUrl).toBe(`https://www.google.com/maps/dir/?api=1&destination=${SITE.lat},${SITE.lng}&travelmode=driving`);

    await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'start', latitude: OFFICE.lat, longitude: OFFICE.lng, accuracyM: 20 }).expect(200);
    expect((await db.select().from(notifications).where(eq(notifications.userId, coord.user.id))).map((n) => n.title)).toContain(`Rahul Negi on the way: ${c.callNo}`);
    expect(push).toBeDefined();

    const far = (await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'reached', latitude: 29.9, longitude: 77.9, accuracyM: 10 }).expect(409)).body;
    expect(far).toMatchObject({ needsConfirm: true });
    expect(far.error).toMatch(/km from the site pin/);
    const r = (await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'reached', ...near }).expect(200)).body;
    expect(r.reachedDistanceM).toBeGreaterThan(40);
    expect(r.reachedDistanceM).toBeLessThan(70);

    // Rahul's claim exists now; Amit (helper, never pressed) gets one when the call is completed
    let claims = (await coord.get('/api/travel/claims').expect(200)).body;
    expect(claims.items).toHaveLength(1);
    const rc = claims.items[0];
    expect(rc).toMatchObject({ engineerId: rahul.id, method: 'road', ratePerKm: 4, status: 'Pending', fromLabel: 'Head office, Ballupur' });
    expect(rc.roundTripKm).toBeCloseTo(rc.oneWayKm * 2, 2);
    expect(rc.amount).toBeCloseTo(rc.roundTripKm * 4, 1);
    expect(rc.reachedAt).not.toBeNull();

    await db.update(serviceCalls).set({ approvalStatus: 'Approved' }).where(eq(serviceCalls.id, c.id)); // charges are tested in calls.test
    await coord.post(`/api/calls/${c.id}/status`, { status: 'In Progress' }).expect(200);
    await coord.post(`/api/calls/${c.id}/status`, { status: 'Completed', workDone: 'Checked 24 cameras and NVR', actualCharge: 0 }).expect(200);
    claims = (await coord.get('/api/travel/claims').expect(200)).body;
    expect(claims.items).toHaveLength(2);
    expect(claims.items.find((x: { engineerId: number }) => x.engineerId === amit.id).reachedAt).toBeNull();
    expect(claims.byEngineer).toHaveLength(2);

    // Engineers see only their own
    expect((await amitApp.get('/api/travel/claims').expect(200)).body.items.map((x: { engineerId: number }) => x.engineerId)).toEqual([amit.id]);
    await amitApp.post('/api/travel/claims/decide', { ids: [rc.id], status: 'Approved' }).expect(403);

    // Correct km needs a reason; then Accounts approves and pays
    expect((await coord.put(`/api/travel/claims/${rc.id}`, { oneWayKm: 70 }).expect(422)).body.fields.reason).toBeDefined();
    const adj = (await coord.put(`/api/travel/claims/${rc.id}`, { oneWayKm: 70, reason: 'Bridge closed, went via Haridwar' }).expect(200)).body;
    expect(adj).toMatchObject({ oneWayKm: 70, roundTripKm: 140, amount: 560, method: 'manual' });
    await acct.post('/api/travel/claims/decide', { ids: [rc.id], status: 'Paid' }).expect(409);
    await acct.post('/api/travel/claims/decide', { ids: [rc.id], status: 'Approved' }).expect(200);
    await coord.put(`/api/travel/claims/${rc.id}`, { oneWayKm: 71, reason: 'Second thoughts here' }).expect(409);
    await acct.post('/api/travel/claims/decide', { ids: [rc.id], status: 'Paid' }).expect(200);
    await acct.post('/api/travel/claims/decide', { ids: [rc.id], status: 'Rejected', note: 'no' }).expect(422);

    const csv = await acct.get(`/api/travel/claims?format=csv&from=${TODAY}&to=${TODAY}`).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toMatch(/Rahul Negi,.*,70,140,manual,4,560,/);
  });

  it('road service down → straight line × 1.3 (estimated); rate change updates Pending claims; only Admin edits settings', async () => {
    const { coord, admin, rahulApp, routing, newCall } = await setup();
    routing.state.down = true;
    const c = await newCall();
    await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'reached', ...near }).expect(200);
    const claim = (await coord.get('/api/travel/claims')).body.items[0];
    expect(claim.method).toBe('estimated');
    expect(claim.oneWayKm).toBeGreaterThan(65);
    expect(claim.oneWayKm).toBeLessThan(75);

    await coord.put('/api/travel/settings', { officeLabel: 'HO', officeLatitude: OFFICE.lat, officeLongitude: OFFICE.lng, ratePerKm: 6 }).expect(403);
    const s = (await admin.put('/api/travel/settings', { officeLabel: 'HO', officeLatitude: OFFICE.lat, officeLongitude: OFFICE.lng, ratePerKm: 6 }).expect(200)).body;
    expect(s.pendingUpdated).toBe(1);
    const after = (await coord.get('/api/travel/claims')).body.items[0];
    expect(after.ratePerKm).toBe(6);
    expect(after.amount).toBeCloseTo(after.roundTripKm * 6, 1);

    routing.state.down = false;
    expect((await coord.post(`/api/travel/claims/${claim.id}/recalculate`).expect(200)).body.method).toBe('road');
  });

  it('engineer base overrides the office', async () => {
    const { coord, rahul, rahulApp, newCall } = await setup();
    const full = (await coord.get(`/api/engineers/${rahul.id}`)).body;
    await coord.put(`/api/engineers/${rahul.id}`, { ...full, skills: full.skills.map((s: { skillId: number; level: number }) => ({ skillId: s.skillId, level: s.level })), baseLabel: 'Home, Roorkee', baseLatitude: 29.87, baseLongitude: 77.89 }).expect(200);
    const c = await newCall();
    const map = (await rahulApp.get(`/api/calls/${c.id}/job-map`).expect(200)).body;
    expect(map.base.label).toBe('Home, Roorkee');
    expect(map.allowance.oneWayKm).toBeLessThan(2);
  });
});

describe('live tracking', () => {
  it('phone points, Lystloc push, live board and trail', async () => {
    const { app, coord, rahulApp, rahul, amit, newCall, acct } = await setup({ LOCATION_API_KEY: 'k'.repeat(32) });
    const c = await newCall();
    await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'start', latitude: OFFICE.lat, longitude: OFFICE.lng, accuracyM: 10 }).expect(200);
    const now = Date.now();
    const pts = [0, 1, 2].map((n) => ({ latitude: OFFICE.lat - 0.05 * (n + 1), longitude: OFFICE.lng - 0.01 * (n + 1), accuracyM: 12, speedKmh: 45, recordedAt: new Date(now + (n + 1) * 10_000).toISOString() }));
    expect((await rahulApp.post('/api/my/locations', { points: pts, callId: c.id }).expect(200)).body.saved).toBe(3);
    // Points from the future or 2 days ago are dropped
    expect((await rahulApp.post('/api/my/locations', { points: [{ ...pts[0], recordedAt: new Date(now + 3_600_000).toISOString() }] }).expect(200)).body.saved).toBe(0);
    await coord.post('/api/my/locations', { points: pts }).expect(403); // not an engineer

    const board = (await coord.get('/api/live/engineers').expect(200)).body;
    const r = board.engineers.find((e: { id: number }) => e.id === rahul.id);
    expect(r).toMatchObject({ state: 'on the way', source: 'App' });
    expect(r.position.lat).toBeCloseTo(OFFICE.lat - 0.15, 4);
    expect(r.current.callNo).toBe(c.callNo);
    expect(board.sites[0].calls).toEqual([c.callNo]);
    await acct.get('/api/live/engineers').expect(403);

    const tr = (await coord.get(`/api/live/engineers/${rahul.id}/trail?date=${TODAY}`).expect(200)).body;
    expect(tr.points).toHaveLength(4);
    expect(tr.gpsKm).toBeGreaterThan(10);

    // Lystloc push: API key, no CSRF header; matched by Lystloc ID or ERPNext ID
    const pub = request(app);
    await pub.post('/api/integrations/locations').send({ points: [] }).expect(401);
    const later = new Date(now + 60_000).toISOString();
    const res = (await pub.post('/api/integrations/locations').set('X-Api-Key', 'k'.repeat(32)).send({
      points: [
        { employeeId: 'ly-17', latitude: 29.95, longitude: 77.95, recordedAt: later },
        { employeeId: 'HR-EMP-0002', latitude: 30.1, longitude: 78.1, recordedAt: later },
        { employeeId: 'NOBODY', latitude: 30.1, longitude: 78.1, recordedAt: later },
      ],
    }).expect(200)).body;
    expect(res).toEqual({ saved: 2, unknownEmployeeIds: ['NOBODY'] });
    const b2 = (await coord.get('/api/live/engineers')).body;
    expect(b2.engineers.find((e: { id: number }) => e.id === rahul.id)).toMatchObject({ source: 'Lystloc', position: { lat: 29.95, lng: 77.95 } });
    expect(b2.engineers.find((e: { id: number }) => e.id === amit.id).state).toBe('live');

    // An older batch does not move the marker back
    await pub.post('/api/integrations/locations').set('X-Api-Key', 'k'.repeat(32)).send({ points: [{ employeeId: 'LY-17', latitude: 30.2, longitude: 78.0, recordedAt: new Date(now - 600_000).toISOString() }] }).expect(200);
    expect((await coord.get('/api/live/engineers')).body.engineers.find((e: { id: number }) => e.id === rahul.id).position.lat).toBe(29.95);
  });

  it('push is off without a key', async () => {
    const { app } = await setup();
    await request(app).post('/api/integrations/locations').set('X-Api-Key', 'x').send({ points: [] }).expect(404);
  });
});

describe('customer tracking link', () => {
  it('made with the call; shows the engineer only while on the way; expires a day after completion', async () => {
    const { app, coord, rahulApp, newCall } = await setup();
    const c = await newCall();
    const share = (await coord.get(`/api/calls/${c.id}/track-link`).expect(200)).body;
    expect(share.url).toMatch(/\/t\/[A-Za-z0-9_-]{32}$/);
    expect(share.message).toMatch(new RegExp(`${c.callNo} for Main Gate is booked for ${TODAY} at 10:00`));
    const token = share.url.split('/t/')[1];
    const pub = request(app);

    let t = (await pub.get(`/api/public/track/${token}`).expect(200)).body;
    expect(t).toMatchObject({ callNo: c.callNo, stage: 'Scheduled', live: null, engineer: { name: 'Rahul Negi', helpers: 1 }, officePhone: '+91 90450 94400' });

    await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'start', latitude: OFFICE.lat, longitude: OFFICE.lng, accuracyM: 10 }).expect(200);
    t = (await pub.get(`/api/public/track/${token}`).expect(200)).body;
    expect(t.stage).toBe('On the way');
    expect(t.live).toMatchObject({ lat: OFFICE.lat, lng: OFFICE.lng });
    expect(t.live.km).toBeGreaterThan(60);
    expect(t.live.etaMinutes).toBeGreaterThan(60);

    await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'reached', ...near }).expect(200);
    t = (await pub.get(`/api/public/track/${token}`).expect(200)).body;
    expect(t).toMatchObject({ stage: 'Reached', live: null });

    // A new link stops the old one
    const fresh = (await coord.post(`/api/calls/${c.id}/track-link/reset`).expect(200)).body.url.split('/t/')[1];
    await pub.get(`/api/public/track/${token}`).expect(404);
    await db.update(serviceCalls).set({ approvalStatus: 'Approved' }).where(eq(serviceCalls.id, c.id)); // charges are tested in calls.test
    await coord.post(`/api/calls/${c.id}/status`, { status: 'In Progress' }).expect(200);
    await coord.post(`/api/calls/${c.id}/status`, { status: 'Completed', workDone: 'All cameras checked', actualCharge: 0 }).expect(200);
    expect((await pub.get(`/api/public/track/${fresh}`).expect(200)).body.stage).toBe('Completed');
    await db.update(serviceCalls).set({ completedAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(serviceCalls.id, c.id));
    await pub.get(`/api/public/track/${fresh}`).expect(410);
  });
});

describe('work left for another day', () => {
  it('engineer leaves with work pending → Reschedule Required → coordinator gives a new date; claims per day', async () => {
    const { app, coord, rahulApp, amitApp, newCall, rahul, amit } = await setup();
    const c = await newCall();
    const token = (await coord.get(`/api/calls/${c.id}/track-link`)).body.url.split('/t/')[1];
    // Not started yet: leaving is refused (use Reschedule instead)
    await rahulApp.post(`/api/calls/${c.id}/leave`, { reason: 'More time needed', pendingWork: 'Rack wiring' }).expect(409);

    await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'reached', ...near }).expect(200);
    await db.update(serviceCalls).set({ approvalStatus: 'Approved' }).where(eq(serviceCalls.id, c.id));
    await rahulApp.post(`/api/calls/${c.id}/status`, { status: 'In Progress' }).expect(200);
    const bad = (await rahulApp.post(`/api/calls/${c.id}/leave`, { reason: 'Bored' }).expect(422)).body.fields;
    expect(Object.keys(bad).sort()).toEqual(['pendingWork', 'reason', 'workDone']);
    await amitApp.post(`/api/calls/${c.id}/leave`, { reason: 'More time needed', workDone: 'x', pendingWork: 'y' }).expect(422); // helper may leave too, but needs details

    const left = (await rahulApp.post(`/api/calls/${c.id}/leave`, { reason: 'More time needed', workDone: 'Cabled 12 of 24 cameras', pendingWork: 'Cable 12 cameras, configure NVR', note: 'Ladder needed' }).expect(200)).body;
    expect(left.status).toBe('Reschedule Required');
    expect((await db.select().from(notifications).where(eq(notifications.userId, coord.user.id))).map((n) => n.title)).toContain(`Reschedule needed: ${c.callNo}`);
    // Both engineers have a claim for day 1 (Amit never pressed Reached)
    let claims = (await coord.get('/api/travel/claims')).body.items;
    expect(claims.map((x: { engineerId: number }) => x.engineerId).sort()).toEqual([rahul.id, amit.id].sort());
    // Waiting for a date: in the dispatch queue, trip buttons blocked, customer sees "Rescheduling"
    const board = (await coord.get(`/api/calls/board?from=${TODAY}&to=${TODAY}`).expect(200)).body;
    expect(board.waiting.map((w: { id: number }) => w.id)).toContain(c.id);
    await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'start' }).expect(409);
    expect((await request(app).get(`/api/public/track/${token}`)).body.stage).toBe('Rescheduling');

    // New date: reason needed; back to Scheduled; trip starts fresh
    const next = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: next, leadEngineerId: rahul.id, confirmWarnings: true }).expect(422);
    const s = (await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: next, slotStart: '10:00', slotEnd: '13:00', leadEngineerId: rahul.id, requestedBy: 'Engineer', reason: 'Half the cameras left', confirmWarnings: true }).expect(200)).body;
    expect(s.status).toBe('Scheduled');
    const d = (await coord.get(`/api/calls/${c.id}`)).body;
    expect(d.visitDays).toMatchObject([{ visitDate: TODAY, reason: 'More time needed', workDone: 'Cabled 12 of 24 cameras', pendingWork: 'Cable 12 cameras, configure NVR', engineerNames: 'Rahul Negi, Amit' }]);
    expect(d.reschedules).toMatchObject([{ fromDate: TODAY, toDate: next, requestedBy: 'Engineer' }]);
    expect(d.engineers[0]).toMatchObject({ reachedAt: null, onTheWayAt: null });

    // Day 2 gets its own claim
    await db.update(serviceCalls).set({ scheduledDate: TODAY }).where(eq(serviceCalls.id, c.id)); // pretend day 2 is today
    await db.execute(sql`update travel_claims set visit_date = visit_date - 1`);
    await rahulApp.post(`/api/calls/${c.id}/trip`, { action: 'reached', ...near }).expect(200);
    claims = (await coord.get('/api/travel/claims?from=2000-01-01&to=2100-01-01')).body.items;
    expect(claims.filter((x: { engineerId: number }) => x.engineerId === rahul.id)).toHaveLength(2);
  });
});
