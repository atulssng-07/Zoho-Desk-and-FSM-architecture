/** Ticket feedback (customer link + staff) and WhatsApp messages. */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { feedbackRequests } from '../src/db/schema.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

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

describe('customer feedback portal', () => {
  const tokenOf = (url: string) => url.split('/feedback/')[1]!;

  it('link made when resolved; WhatsApp opened (not "sent"); 4 questions; once only; Google review always shown; ticket can then close', async () => {
    const { app, coord, ticket, rahul, resolve } = await setup();
    // Not before the work order is finished
    expect((await coord.get(`/api/tickets/${ticket.id}/feedback-request`).expect(200)).body).toMatchObject({ eligible: false, status: 'Not Sent', current: null });
    await coord.post(`/api/tickets/${ticket.id}/feedback-request`).expect(409);
    await resolve();
    const fb = (await coord.get(`/api/tickets/${ticket.id}/feedback-request`).expect(200)).body;
    expect(fb.status).toBe('Link Generated'); // made automatically
    expect(fb.current).toMatchObject({ contactName: 'Rakesh Kumar', engineerName: 'Rahul Negi', whatsappTo: '9876511111' });
    expect(fb.link).toMatch(/\/feedback\/[A-Za-z0-9_-]{30,}$/);
    expect(fb.message).toContain(`Our service team has completed Work Order ${ticket.ticketNo} for Woodstock School.`);
    expect(fb.message).toContain(fb.link);
    const token = tokenOf(fb.link);
    // Same link again; the WhatsApp template uses it too
    expect(tokenOf((await coord.get(`/api/tickets/${ticket.id}/feedback-request`)).body.link)).toBe(token);
    expect(tokenOf((await coord.get(`/api/tickets/${ticket.id}/whatsapp`)).body.feedbackUrl)).toBe(token);
    expect(tokenOf((await coord.post(`/api/tickets/${ticket.id}/feedback-request`).expect(200)).body.link)).toBe(token); // no second link

    // WhatsApp: opens wa.me with the message; recorded as "WhatsApp Opened", never "Sent"
    const wa = (await coord.post(`/api/tickets/${ticket.id}/feedback-request/whatsapp`, {}).expect(200)).body;
    expect(wa.url).toMatch(/^https:\/\/wa\.me\/919876511111\?text=/);
    expect(decodeURIComponent(wa.url.split('text=')[1])).toContain(`/feedback/${token}`);
    expect((await coord.get(`/api/tickets/${ticket.id}/feedback-request`)).body.status).toBe('WhatsApp Opened');

    // Public form: no login, no internal ids, only what the form shows
    const pub = request(app);
    await pub.get('/api/public/feedback/not-a-real-token-at-all-xx').expect(404);
    const info = (await pub.get(`/api/public/feedback/${token}`).expect(200)).body;
    expect(info).toMatchObject({ state: 'open', ticketNo: ticket.ticketNo, customerName: 'Woodstock School', contactName: 'Rakesh Kumar', engineerName: 'Rahul Negi', googleReviewUrl: 'https://g.page/r/CUKAqZJ1L3Z0EBM/review' });
    expect(JSON.stringify(info)).not.toMatch(/"(id|ticketId|customerId|engineerId|mobile|contactMobile)"/);

    const send = (body: object) => pub.post(`/api/public/feedback/${token}`).set('X-Requested-With', 'HelpDeskPro').send(body);
    const bad = (await send({ behaviour: 'Great', ticketId: 1 }).expect(422)).body.fields;
    expect(Object.keys(bad).sort()).toEqual(['behaviour', 'overallRating', 'resolution']);
    const ok = (await send({ overallRating: 4, behaviour: 'Excellent', resolution: 'Partial', comment: 'Quick and neat' }).expect(200)).body;
    expect(ok).toEqual({ ok: true, ticketNo: ticket.ticketNo, googleReviewUrl: 'https://g.page/r/CUKAqZJ1L3Z0EBM/review' });
    expect((await send({ overallRating: 1, resolution: 'No' }).expect(409)).body.error).toMatch(/already received/);
    expect((await pub.get(`/api/public/feedback/${token}`).expect(200)).body).toMatchObject({ state: 'done', googleReviewUrl: expect.any(String) });

    // On the work order (closing rules and engineer ratings use it)
    const t = (await coord.get(`/api/tickets/${ticket.id}`).expect(200)).body;
    expect(t).toMatchObject({ feedbackRating: 4, feedbackComment: 'Quick and neat', feedbackSource: 'Customer link', feedbackBy: 'Rakesh Kumar' });
    expect(t.engineerRatings).toEqual([{ engineerId: rahul.id, name: 'Rahul Negi', rating: 5 }]); // Excellent → 5
    expect(t.timeline[0].message).toMatch(/Customer feedback FB-\d{4}-\d{4} \(from link, Rakesh Kumar\): 4★ · Issue resolved: Partially resolved · Engineer: Excellent – Quick and neat/);
    const after = (await coord.get(`/api/tickets/${ticket.id}/feedback-request`)).body;
    expect(after).toMatchObject({ status: 'Received', link: null, current: { overallRating: 4, behaviour: 'Excellent', resolution: 'Partial', resolutionLabel: 'Partially resolved' } });
    expect(after.events.map((e: { event: string }) => e.event)).toEqual(['Received', 'Customer Opened', 'WhatsApp Opened', 'Link Generated']);
    await coord.post(`/api/tickets/${ticket.id}/feedback-request/replace`, { reason: 'Customer wants to change it' }).expect(409); // answers are kept
    await coord.post(`/api/tickets/${ticket.id}/status`, { status: 'Closed' }).expect(200);

    // Module: list, summary, CSV
    const list = (await coord.get('/api/feedback?state=Received').expect(200)).body;
    expect(list.items).toEqual([expect.objectContaining({ ticketNo: ticket.ticketNo, customerName: 'Woodstock School', engineerName: 'Rahul Negi', overallRating: 4, state: 'Received' })]);
    const sum = (await coord.get('/api/feedback/summary').expect(200)).body;
    expect(sum).toMatchObject({ requested: 1, received: 1, responseRate: 100, avgRating: 4, resolution: { Yes: 0, Partial: 1, No: 0 } });
    const csv = (await coord.get('/api/feedback/export.csv').expect(200)).text;
    expect(csv.split('\r\n')[0]).toContain('Feedback ID,Work Order,Customer');
    expect(csv).toContain('Partially resolved');
  });

  it('replace link (old stops working), expiry, staff entry closes the link, reopen keeps history, permissions', async () => {
    const { app, coord, ticket, resolve } = await setup();
    await resolve();
    const first = (await coord.get(`/api/tickets/${ticket.id}/feedback-request`)).body;
    await coord.post(`/api/tickets/${ticket.id}/feedback-request/replace`, { reason: 'x' }).expect(422);
    const second = (await coord.post(`/api/tickets/${ticket.id}/feedback-request/replace`, { reason: 'Sent to the wrong number' }).expect(200)).body;
    expect(tokenOf(second.link)).not.toBe(tokenOf(first.link));
    expect(second.history).toEqual([expect.objectContaining({ status: 'Revoked', revokedReason: 'Sent to the wrong number' })]);
    const pub = request(app);
    expect((await pub.get(`/api/public/feedback/${tokenOf(first.link)}`).expect(200)).body.state).toBe('replaced');
    await pub.post(`/api/public/feedback/${tokenOf(first.link)}`).set('X-Requested-With', 'HelpDeskPro').send({ overallRating: 5, resolution: 'Yes' }).expect(410);

    // Expired link
    await db.update(feedbackRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(feedbackRequests.ticketId, ticket.id));
    expect((await pub.get(`/api/public/feedback/${tokenOf(second.link)}`).expect(200)).body.state).toBe('expired');
    await pub.post(`/api/public/feedback/${tokenOf(second.link)}`).set('X-Requested-With', 'HelpDeskPro').send({ overallRating: 5, resolution: 'Yes' }).expect(410);
    await db.update(feedbackRequests).set({ expiresAt: null }).where(eq(feedbackRequests.ticketId, ticket.id));

    // Staff take it by phone: the open link is answered with it
    await coord.post(`/api/tickets/${ticket.id}/feedback`, { serviceRating: 3, experienceRating: 4 }).expect(200);
    expect((await pub.get(`/api/public/feedback/${tokenOf(second.link)}`).expect(200)).body.state).toBe('done');
    expect((await coord.get(`/api/tickets/${ticket.id}/feedback-request`)).body.current).toMatchObject({ source: 'Staff', overallRating: 3 });

    // Reopen + resolve again: the answer stays as history, a new link is made
    await coord.post(`/api/tickets/${ticket.id}/status`, { status: 'In Progress', note: 'Camera down again' }).expect(200);
    const meta = (await coord.get('/api/meta').expect(200)).body;
    await coord.post(`/api/tickets/${ticket.id}/status`, { status: 'Resolved', resolutionType: meta.resolutionTypes[0], resolutionNotes: 'Replaced the cable' }).expect(200);
    const again = (await coord.get(`/api/tickets/${ticket.id}/feedback-request`)).body;
    expect(again.status).toBe('Link Generated');
    expect(again.history.map((h: { status: string }) => h.status).sort()).toEqual(['Received', 'Revoked']);

    // Permissions: an Engineer has no Customer Feedback rights; settings need "Manage settings"
    await makeUser('eng', 'test-pass-123', true, 'Engineer');
    const eng = await loggedIn(app, 'eng');
    await eng.get('/api/feedback').expect(403);
    await eng.get('/api/feedback/export.csv').expect(403);
    await eng.post(`/api/tickets/${ticket.id}/feedback-request/whatsapp`, {}).expect(403);
    await coord.put('/api/settings/feedback', { googleReviewUrl: 'https://example.com/review', linkDays: 10, autoGenerate: true }).expect(403); // Coordinator: no settings
    await makeUser('mgr', 'test-pass-123', true, 'Manager');
    const mgr = await loggedIn(app, 'mgr');
    await mgr.put('/api/settings/feedback', { googleReviewUrl: 'http://not-https', linkDays: 10, autoGenerate: true }).expect(422);
    expect((await mgr.put('/api/settings/feedback', { googleReviewUrl: 'https://example.com/review', linkDays: 10, autoGenerate: false }).expect(200)).body).toEqual({ googleReviewUrl: 'https://example.com/review', linkDays: 10, autoGenerate: false });
  });
});
