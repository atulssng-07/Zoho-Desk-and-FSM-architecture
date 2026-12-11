/** Notifications: engineers hear about every job change; in-app list; phone push and its delivery log. */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { notifications, pushSubscriptions } from '../src/db/schema.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const workday = (n: number) => {
  for (let i = n; ; i++) {
    const d = new Date(Date.parse(`${TODAY}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w >= 1 && w <= 5) return d;
  }
};
const sub = (name: string) => ({ endpoint: `https://push.example.com/${name}`, keys: { p256dh: 'BPublicKeyForTesting1234567890', auth: 'authsecret' }, deviceLabel: `${name} phone` });

async function setup() {
  const { app, push } = testApp();
  const coord = await loggedIn(app);
  await makeUser('rahul', 'test-pass-123', true, 'Engineer');
  await makeUser('amit', 'test-pass-123', true, 'Engineer');
  const rahulApi = await loggedIn(app, 'rahul');
  const amitApi = await loggedIn(app, 'amit');
  const customer = await makeCustomer({ customerName: 'Welham Boys School' });
  const contact = await makeContact(customer.id);
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, {
    siteName: 'Academic Block', address: 'Circular Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, latitude: 30.3, longitude: 78.0,
  }).expect(201)).body;
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'AV', defaultPriority: 'P3' }).expect(201)).body;
  // Engineers linked to the logins (Active needs a skill, so give one)
  const skill = (await coord.post('/api/skills', { name: 'AV / VC', category: 'AV' }).expect(201)).body;
  const mk = async (name: string, emp: string, mobile: string, userId: number) =>
    (await coord.post('/api/engineers', { engineerName: name, erpnextEmployeeId: emp, mobile, baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 2 }], canLead: true, userId }).expect(201)).body;
  const rahul = await mk('Rahul', 'E1', '9000000001', rahulApi.user.id);
  const amit = await mk('Amit', 'E2', '9000000002', amitApi.user.id);
  const call = (await coord.post('/api/calls', { callType: 'Inspection', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subject: 'Conference room AV check', priority: 'P2' }).expect(201)).body;
  return { app, push, coord, rahulApi, amitApi, rahul, amit, call };
}

describe('engineer notifications', () => {
  it('assigned, rescheduled, removed, updated, note, cancelled — and never the person who did it', async () => {
    const { coord, rahulApi, amitApi, rahul, amit, call } = await setup();
    const d1 = workday(1);
    await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: d1, slotStart: '10:00', slotEnd: '12:00', leadEngineerId: rahul.id }).expect(200);
    let mine = (await rahulApi.get('/api/notifications').expect(200)).body;
    expect(mine.unread).toBe(1);
    expect(mine.items[0]).toMatchObject({ title: `New job: ${call.callNo} (P2)`, link: `/calls/${call.id}` });
    expect(mine.items[0].body).toMatch(/10:00–12:00 · Welham Boys School – Academic Block, Dehradun · Conference room AV check\. You are the lead engineer\./);

    const d2 = workday(2);
    await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: d2, slotStart: '14:00', slotEnd: '16:00', leadEngineerId: rahul.id, helperIds: [amit.id], requestedBy: 'Office', reason: 'Engineer needed elsewhere' }).expect(200);
    expect((await rahulApi.get('/api/notifications')).body.items[0].title).toBe(`Job rescheduled: ${call.callNo}`);
    expect((await amitApi.get('/api/notifications')).body.items[0].body).toMatch(/You are the helper/);

    await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: d2, slotStart: '14:00', slotEnd: '16:00', leadEngineerId: rahul.id }).expect(200);
    expect((await amitApi.get('/api/notifications')).body.items[0].title).toBe(`Job removed: ${call.callNo}`);

    const detail = (await coord.get(`/api/calls/${call.id}`)).body;
    await coord.put(`/api/calls/${call.id}`, { subject: detail.subject, description: detail.description, contactId: detail.contactId, priority: 'P1', estHours: '', materialStatus: 'Pending', materialNotes: '1 HDMI extender', coordinatorId: detail.coordinatorId, erpnextVisitRef: '' }).expect(200);
    expect((await rahulApi.get('/api/notifications')).body.items[0]).toMatchObject({ title: `Job updated: ${call.callNo}`, body: 'Priority P2 → P1. Material: Pending (1 HDMI extender).' });

    await coord.post(`/api/calls/${call.id}/activities`, { message: 'Carry the spare projector lamp' }).expect(201);
    expect((await rahulApi.get('/api/notifications')).body.items[0]).toMatchObject({ title: `Note on ${call.callNo}`, body: 'Carry the spare projector lamp' });

    // The engineer moves the job: the coordinator hears, the engineer does not
    const coordBefore = (await coord.get('/api/notifications')).body.unread;
    await coord.post(`/api/calls/${call.id}/approval`, { status: 'Approved', approvedByName: 'Bursar', method: 'Email' }).expect(422); // no estimate yet
    await coord.put(`/api/calls/${call.id}/charges`, { chargeType: 'Visit charge', taxRate: 18, lines: [{ lineType: 'Visit charge', qty: 1, rate: 1000 }] }).expect(200);
    await coord.post(`/api/calls/${call.id}/approval`, { status: 'Approved', approvedByName: 'Bursar', method: 'Email' }).expect(200);
    expect((await rahulApi.get('/api/notifications')).body.items[0].body).toMatch(/Work can start/);
    const rahulBefore = (await rahulApi.get('/api/notifications')).body.items.length;
    await rahulApi.post(`/api/calls/${call.id}/status`, { status: 'In Progress' }).expect(200);
    expect((await rahulApi.get('/api/notifications')).body.items.length).toBe(rahulBefore);
    const c2 = (await coord.get('/api/notifications')).body;
    expect(c2.unread).toBe(coordBefore + 1);
    expect(c2.items[0]).toMatchObject({ title: `${call.callNo}: In Progress` });
    expect(c2.items[0].body).toMatch(/By Test Coordinator/); // test users share the same full name

    await coord.post(`/api/calls/${call.id}/status`, { status: 'Cancelled', note: 'School closed for exams' }).expect(200);
    expect((await rahulApi.get('/api/notifications')).body.items[0]).toMatchObject({ title: `Job cancelled: ${call.callNo}` });
  });

  it('mark read: one or all; each user sees only their own', async () => {
    const { coord, rahulApi, amitApi, rahul, call } = await setup();
    await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: workday(1), leadEngineerId: rahul.id }).expect(200);
    await coord.post(`/api/calls/${call.id}/activities`, { message: 'Call the bursar first' }).expect(201);
    const list = (await rahulApi.get('/api/notifications')).body;
    expect(list.unread).toBe(2);
    expect((await rahulApi.post('/api/notifications/read', { ids: [list.items[0].id] }).expect(200)).body.unread).toBe(1);
    await amitApi.post('/api/notifications/read', { all: true }).expect(200);
    expect((await rahulApi.get('/api/notifications')).body.unread).toBe(1); // Amit can't touch Rahul's
    expect((await rahulApi.post('/api/notifications/read', { all: true }).expect(200)).body.unread).toBe(0);
    await rahulApi.post('/api/notifications/read', {}).expect(422);
  });
});

describe('phone push', () => {
  it('pushes to every phone of the user, logs delivery, removes phones that are gone', async () => {
    const { push, coord, rahulApi, rahul, call } = await setup();
    await rahulApi.post('/api/push/subscribe', sub('rahul-android')).expect(200);
    await rahulApi.post('/api/push/subscribe', sub('rahul-gone')).expect(200);
    await rahulApi.post('/api/push/subscribe', { endpoint: 'not a url', keys: {} }).expect(422);
    expect((await rahulApi.get('/api/push/devices')).body.devices).toHaveLength(2);

    await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: workday(1), leadEngineerId: rahul.id }).expect(200);
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0]).toMatchObject({ endpoint: 'https://push.example.com/rahul-android', payload: { title: `New job: ${call.callNo} (P2)`, link: `/calls/${call.id}` } });
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, rahulApi.user.id));
    expect(n!.pushStatus).toBe('sent');
    expect((await db.select().from(pushSubscriptions)).map((s) => s.endpoint)).toEqual(['https://push.example.com/rahul-android']);

    // Test button
    await coord.post('/api/push/subscribe', sub('coord-desktop')).expect(200);
    await coord.post('/api/push/test').expect(200);
    expect(push.sent.at(-1)!.payload.title).toBe('Test notification');
    // Unsubscribe
    await rahulApi.post('/api/push/unsubscribe', { endpoint: 'https://push.example.com/rahul-android' }).expect(200);
    expect((await rahulApi.get('/api/push/devices')).body.devices).toHaveLength(0);
  });

  it('a phone moved to another login is taken over by that login', async () => {
    const { rahulApi, amitApi } = await setup();
    await rahulApi.post('/api/push/subscribe', sub('shared')).expect(200);
    await amitApi.post('/api/push/subscribe', sub('shared')).expect(200);
    expect((await rahulApi.get('/api/push/devices')).body.devices).toHaveLength(0);
    expect((await amitApi.get('/api/push/devices')).body.devices).toHaveLength(1);
  });
});
