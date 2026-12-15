/** Assign Engineer: send a ticket to one or more engineers; any of them completes it. */
import { describe, expect, it } from 'vitest';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';
import { holidays } from '../src/db/schema.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const workday = (n: number) => {
  for (let i = n; ; i++) {
    const d = new Date(Date.parse(`${TODAY}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w >= 1 && w <= 5) return d;
  }
};

async function setup() {
  const { app } = testApp();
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
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: true, includeSaturday: false, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const skill = (await coord.post('/api/skills', { name: 'AV / VC', category: 'AV' }).expect(201)).body;
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'AV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'Projector', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const mk = async (name: string, emp: string, mobile: string, userId: number, level: number, canLead: boolean) =>
    (await coord.post('/api/engineers', { engineerName: name, erpnextEmployeeId: emp, mobile, baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level }], canLead, userId }).expect(201)).body;
  const rahul = await mk('Rahul Negi', 'E1', '9000000001', rahulApi.user.id, 3, true);
  const amit = await mk('Amit Rawat', 'E2', '9000000002', amitApi.user.id, 1, false);
  const ticket = (await coord.post('/api/tickets', {
    source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id,
    subject: 'Projector not starting', description: 'Hall 2', priority: 'P2', chargeType: 'Visit charge', serviceCharge: 500,
  }).expect(201)).body;
  return { app, coord, rahulApi, amitApi, rahul, amit, ticket };
}

describe('Assign Engineer', () => {
  it('shows the ticket and ranked engineers; assigns two (first leads); both get it; the helper completes it', async () => {
    const { coord, rahulApi, amitApi, rahul, amit, ticket } = await setup();
    const day = workday(1);
    const view = (await coord.get(`/api/tickets/${ticket.id}/assign?date=${day}`).expect(200)).body;
    expect(view.ticket).toMatchObject({ ticketNo: ticket.ticketNo, customerName: 'Welham Boys School', siteName: 'Academic Block', category: 'AV › Projector', zoneName: expect.any(String) });
    expect(view.call).toBeNull();
    expect(view.date).toBe(day);
    expect(view.engineers.map((e: { name: string }) => e.name)).toEqual(['Rahul Negi', 'Amit Rawat']); // more skill first

    // Checks
    expect((await coord.post(`/api/tickets/${ticket.id}/assign`, { scheduledDate: day }).expect(422)).body.fields).toHaveProperty('engineerIds');
    expect((await coord.post(`/api/tickets/${ticket.id}/assign`, { engineerIds: [rahul.id], leadEngineerId: amit.id, scheduledDate: day }).expect(422)).body.fields).toHaveProperty('leadEngineerId');

    const res = (await coord.post(`/api/tickets/${ticket.id}/assign`, { engineerIds: [rahul.id, amit.id], scheduledDate: day, slotStart: '10:00', slotEnd: '12:00', note: 'Carry a spare HDMI cable' }).expect(200)).body;
    expect(res.created).toBe(true);
    expect(res.call).toMatchObject({ status: 'Scheduled', scheduledDate: day, slotStart: '10:00', callType: 'Complaint', ticketId: ticket.id });
    const call = (await coord.get(`/api/calls/${res.call.id}`).expect(200)).body;
    expect(call.engineers.map((e: { name: string; isLead: boolean }) => [e.name, e.isLead])).toEqual([['Rahul Negi', true], ['Amit Rawat', false]]);
    expect(call.timeline.some((a: { message: string }) => a.message === 'Carry a spare HDMI cable')).toBe(true);
    expect((await coord.get(`/api/tickets/${ticket.id}`).expect(200)).body.status).toBe('Visit Required');

    // Both engineers got the job
    expect((await rahulApi.get('/api/notifications')).body.items.map((n: { title: string }) => n.title)).toContain(`New job: ${call.callNo} (P2)`);
    expect((await amitApi.get('/api/notifications')).body.items.some((n: { body: string }) => /helper/.test(n.body))).toBe(true);

    // The view now shows the visit with its team
    const again = (await coord.get(`/api/tickets/${ticket.id}/assign`).expect(200)).body;
    expect(again.call).toMatchObject({ id: call.id, engineers: [{ name: 'Rahul Negi', isLead: true }, { name: 'Amit Rawat', isLead: false }] });

    // Chargeable: approval first; then the helper (not the lead) starts and completes it
    await coord.post(`/api/calls/${call.id}/approval`, { status: 'Approved', approvedByName: 'Principal', method: 'WhatsApp' }).expect(200);
    await amitApi.post(`/api/calls/${call.id}/status`, { status: 'In Progress' }).expect(200);
    await amitApi.post(`/api/calls/${call.id}/status`, { status: 'Completed', workDone: 'Replaced projector lamp, tested', actualCharge: 500 }).expect(200);
    const done = (await coord.get(`/api/calls/${call.id}`).expect(200)).body;
    expect(done).toMatchObject({ status: 'Completed', completedBy: amitApi.user.id, completedByName: 'Test Coordinator' });
  });

  it('adds an engineer to the same visit; holiday asks first (visit kept for retry); closed ticket and other roles refused', async () => {
    const { app, coord, rahul, amit, ticket } = await setup();
    const day = workday(1);
    await coord.post(`/api/tickets/${ticket.id}/assign`, { engineerIds: [rahul.id], scheduledDate: day }).expect(200);
    const res = (await coord.post(`/api/tickets/${ticket.id}/assign`, { engineerIds: [rahul.id, amit.id], scheduledDate: day }).expect(200)).body;
    expect(res.created).toBe(false);
    expect((await coord.get(`/api/calls/${res.call.id}`)).body.engineers).toHaveLength(2);

    // A second ticket on a holiday: warned, the visit exists, confirming reuses it
    const t2 = (await coord.post('/api/tickets', { source: 'Phone', customerId: ticket.customerId, siteId: ticket.siteId, contactId: ticket.contactId, categoryId: ticket.categoryId, subcategoryId: ticket.subcategoryId, subject: 'Mic not working', description: 'Hall 3', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true }).expect(201)).body;
    const hol = workday(3);
    await db.insert(holidays).values({ holidayDate: hol, description: 'Test holiday' });
    const warn = (await coord.post(`/api/tickets/${t2.id}/assign`, { engineerIds: [amit.id], scheduledDate: hol }).expect(409)).body;
    expect(warn.warnings[0].kind).toBe('holiday');
    expect(warn.created).toBe(true);
    const ok = (await coord.post(`/api/tickets/${t2.id}/assign`, { engineerIds: [amit.id], scheduledDate: hol, confirmWarnings: true }).expect(200)).body;
    expect(ok).toMatchObject({ created: false, call: { id: warn.callId, status: 'Scheduled' } });

    await makeUser('dir', 'test-pass-123', true, 'Director');
    const dir = await loggedIn(app, 'dir');
    await dir.get(`/api/tickets/${ticket.id}/assign`).expect(403);
    await coord.post(`/api/tickets/${ticket.id}/status`, { status: 'Cancelled', note: 'Customer withdrew' }).expect(200);
    await coord.post(`/api/tickets/${ticket.id}/assign`, { engineerIds: [rahul.id], scheduledDate: day }).expect(409);
  });
});
