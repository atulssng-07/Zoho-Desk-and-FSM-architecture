/** Ticket feedback (customer link + staff) and WhatsApp messages. */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { loggedIn, makeContact, makeCustomer, testApp, ZONE } from './helpers.js';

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
  const customer = await makeCustomer({ customerName: 'Woodstock School' });
  const contact = await makeContact(customer.id, { contactName: 'Rakesh Kumar', mobile: '9876500001' });
  await makeContact(customer.id, { contactName: 'Priya Rawat', mobile: '9876500002', isPrimary: false });
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, {
    siteName: 'Hostel', address: 'Landour', city: 'Mussoorie', state: 'Uttarakhand', pincode: '248179', zoneId: ZONE.dehradun, latitude: 30.4, longitude: 78.1,
  }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: true, includeSaturday: false, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const skill = (await coord.post('/api/skills', { name: 'CCTV service', category: 'CCTV' }).expect(201)).body;
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'No video', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const eng = (name: string, emp: string, mobile: string, lead: boolean) =>
    coord.post('/api/engineers', { engineerName: name, erpnextEmployeeId: emp, mobile, baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 3 }], maxJobsPerDay: 3, canLead: lead }).expect(201).then((x) => x.body);
  const rahul = await eng('Rahul Negi', 'E1', '9000000001', true);
  const amit = await eng('Amit Rawat', 'E2', '9000000002', false);
  const ticket = (await coord.post('/api/tickets', {
    source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, callerName: 'Mr Thomas', callerMobile: '+91 98765 11111',
    categoryId: cat.id, subcategoryId: sub.id, subject: 'Gate camera down', description: 'No video', priority: 'P2', chargeType: 'Visit charge', serviceCharge: 1500,
  }).expect(201)).body;
  const call = (await coord.post('/api/calls', { ticketId: ticket.id, callType: 'Complaint' }).expect(201)).body;
  await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: workday(1), slotStart: '10:00', slotEnd: '12:00', leadEngineerId: rahul.id, helperIds: [amit.id] }).expect(200);
  const meta = (await coord.get('/api/meta').expect(200)).body;
  const resolve = () => coord.post(`/api/tickets/${ticket.id}/status`, { status: 'Resolved', resolutionType: meta.resolutionTypes[0], resolutionNotes: 'Replaced the camera' }).expect(200);
  return { app, coord, ticket, call, rahul, amit, resolve };
}

describe('WhatsApp messages', () => {
  it('numbers: caller first, then contacts; ticket-logged message; send is written on the timeline', async () => {
    const { coord, ticket } = await setup();
    const wa = (await coord.get(`/api/tickets/${ticket.id}/whatsapp`).expect(200)).body;
    expect(wa.numbers.map((n: { mobile: string }) => n.mobile)).toEqual(['9876511111', '9876500001', '9876500002']);
    expect(wa.numbers[0]).toMatchObject({ label: 'Caller on this work order', name: 'Mr Thomas' });
    expect(wa.templates.map((t: { kind: string }) => t.kind)).toEqual(['created', 'update']); // no feedback before resolving
    expect(wa.templates[0].message).toContain(ticket.ticketNo);
    expect(wa.feedbackUrl).toBeNull();

    await coord.post(`/api/tickets/${ticket.id}/whatsapp`, { kind: 'created', mobile: '12345' }).expect(422);
    await coord.post(`/api/tickets/${ticket.id}/whatsapp`, { kind: 'created', mobile: '98765 22222', name: 'Other person' }).expect(201);
    const t = (await coord.get(`/api/tickets/${ticket.id}`).expect(200)).body;
    expect(t.timeline[0]).toMatchObject({ activityType: 'WhatsApp', message: 'WhatsApp (work order logged) sent to Other person 9876522222' });
    expect(t.feedbackToken).toBeUndefined();
  });
});

describe('customer feedback link', () => {
  it('opens once resolved; rates service, experience and each engineer; once only; ticket can then close', async () => {
    const { app, coord, ticket, rahul, amit, resolve } = await setup();
    await resolve();
    const wa = (await coord.get(`/api/tickets/${ticket.id}/whatsapp`).expect(200)).body;
    expect(wa.defaultKind).toBe('feedback');
    const token = String(wa.feedbackUrl).split('/f/')[1]!;
    expect(token.length).toBeGreaterThanOrEqual(20);
    // Same link every time
    expect(String((await coord.get(`/api/tickets/${ticket.id}/whatsapp`)).body.feedbackUrl).endsWith(`/f/${token}`)).toBe(true);

    const pub = request(app);
    await pub.get('/api/public/feedback/not-a-real-token-at-all-xx').expect(404);
    const info = (await pub.get(`/api/public/feedback/${token}`).expect(200)).body;
    expect(info).toMatchObject({ status: 'open', ticketNo: ticket.ticketNo, subject: 'Gate camera down', customerName: 'Woodstock School' });
    expect(info.engineers.map((e: { name: string }) => e.name)).toEqual(['Amit Rawat', 'Rahul Negi']);

    const send = (body: object) => pub.post(`/api/public/feedback/${token}`).set('X-Requested-With', 'HelpDeskPro').send(body);
    expect((await send({ serviceRating: 4 }).expect(422)).body.fields).toHaveProperty('experienceRating');
    await send({ serviceRating: 4, experienceRating: 5, comment: 'Quick and neat', name: 'Thomas', engineers: [{ engineerId: rahul.id, rating: 5 }, { engineerId: amit.id, rating: 4 }, { engineerId: 99999, rating: 1 }] }).expect(200);
    expect((await send({ serviceRating: 1, experienceRating: 1 }).expect(409)).body.error).toMatch(/already received/);
    expect((await pub.get(`/api/public/feedback/${token}`).expect(200)).body.status).toBe('done');

    const t = (await coord.get(`/api/tickets/${ticket.id}`).expect(200)).body;
    expect(t).toMatchObject({ feedbackRating: 4, feedbackExperience: 5, feedbackComment: 'Quick and neat', feedbackSource: 'Customer link', feedbackBy: 'Thomas' });
    expect(t.engineerRatings).toEqual([
      { engineerId: amit.id, name: 'Amit Rawat', rating: 4 },
      { engineerId: rahul.id, name: 'Rahul Negi', rating: 5 },
    ]);
    expect(t.timeline[0].message).toMatch(/Customer feedback \(from link, Thomas\): Service 4\/5 · Experience 5\/5 · Rahul Negi 5\/5 · Amit Rawat 4\/5 – Quick and neat/);
    // No feedback template once received
    expect((await coord.get(`/api/tickets/${ticket.id}/whatsapp`)).body.templates.map((x: { kind: string }) => x.kind)).not.toContain('feedback');
    await coord.post(`/api/tickets/${ticket.id}/status`, { status: 'Closed' }).expect(200);

    // Engineers dashboard rating comes from the per-engineer ratings
    const eng = (await coord.get('/api/dashboard/engineers').expect(200)).body.engineers;
    expect(eng.find((e: { id: number }) => Number(e.id) === rahul.id)?.rating).toBe(5);
  });

  it('not before resolved; staff can enter it too (old single rating still works); reopening clears it', async () => {
    const { app, coord, ticket, rahul, resolve } = await setup();
    // A link is only made once resolved, so there is no token yet: unknown link
    await request(app).get('/api/public/feedback/abcdefghijklmnopqrstuvwxyz').expect(404);
    await resolve();
    await coord.post(`/api/tickets/${ticket.id}/feedback`, { rating: 6 }).expect(422);
    await coord.post(`/api/tickets/${ticket.id}/feedback`, { serviceRating: 3, experienceRating: 4, engineers: [{ engineerId: rahul.id, rating: 3 }] }).expect(200);
    let t = (await coord.get(`/api/tickets/${ticket.id}`).expect(200)).body;
    expect(t).toMatchObject({ feedbackRating: 3, feedbackExperience: 4, feedbackSource: 'Staff', feedbackBy: 'Test Coordinator' });
    expect(t.engineerRatings).toHaveLength(1);
    await coord.post(`/api/tickets/${ticket.id}/status`, { status: 'In Progress', note: 'Camera down again' }).expect(200);
    t = (await coord.get(`/api/tickets/${ticket.id}`).expect(200)).body;
    expect(t).toMatchObject({ feedbackRating: null, feedbackExperience: null, feedbackSource: null, feedbackAt: null });
    expect(t.engineerRatings).toEqual([]);
  });
});
