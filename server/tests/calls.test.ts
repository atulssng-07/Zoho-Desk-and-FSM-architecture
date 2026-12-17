/** Phase 2 Call Planner: create from ticket, dispatch rules, status moves, charges, approval, billing. */
import { describe, expect, it } from 'vitest';
import { loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Next Monday-Friday at least n days ahead. */
const workday = (n: number) => {
  for (let i = n; ; i++) {
    const d = day(i);
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w >= 1 && w <= 5) return d;
  }
};

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app);
  await makeUser('agent', 'test-pass-123', true, 'Support Agent');
  await makeUser('acct', 'test-pass-123', true, 'Accounts Team');
  const agent = await loggedIn(app, 'agent');
  const acct = await loggedIn(app, 'acct');
  const customer = await makeCustomer({ customerName: 'NIT Srinagar' });
  const contact = await makeContact(customer.id);
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, {
    siteName: 'Hostel', address: 'Hazratbal', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, latitude: 30.3, longitude: 78.0,
  }).expect(201)).body;
  const skill = (await coord.post('/api/skills', { name: 'CCTV installation', category: 'CCTV' }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: true, includeSaturday: false, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3', skillId: skill.id, estHours: 2 }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'No video', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const eng = (o: Record<string, unknown>) =>
    coord.post('/api/engineers', { mobile: '', baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 2 }], maxJobsPerDay: 2, ...o }).expect(201).then((x) => x.body);
  const rahul = await eng({ engineerName: 'Rahul', erpnextEmployeeId: 'E1', mobile: '9000000001', canLead: true, skills: [{ skillId: skill.id, level: 3 }] });
  const amit = await eng({ engineerName: 'Amit', erpnextEmployeeId: 'E2', mobile: '9000000002', baseZoneId: ZONE.kumaon });
  const sunil = await eng({ engineerName: 'Sunil', erpnextEmployeeId: 'E3', mobile: '9000000003', status: 'On leave', skills: [] });
  const ticket = (await coord.post('/api/tickets', {
    source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id,
    subject: 'Gate camera down', description: 'No video', priority: 'P2', chargeType: 'Visit charge', serviceCharge: 1500,
  }).expect(201)).body;
  const newCall = () => coord.post('/api/calls', { ticketId: ticket.id, callType: 'Complaint' }).expect(201).then((x) => x.body);
  return { app, coord, agent, acct, customer, site, cat, rahul, amit, sunil, ticket, newCall };
}

describe('create a service call', () => {
  it('from a ticket: copies details, chargeable estimate from the ticket, ticket moves to Visit Required', async () => {
    const { coord, ticket, newCall } = await setup();
    const c = await newCall();
    const yymm = `${TODAY.slice(2, 4)}${TODAY.slice(5, 7)}`;
    expect(c).toMatchObject({ callNo: `CALL-${yymm}-0001`, status: 'Pending Assignment', coverage: 'Chargeable', priority: 'P2', approvalStatus: 'Pending', taxRate: 18, estHours: 2 });
    expect(c.estimatedTotal).toBe(1770); // 1500 + 18 %
    const t = (await coord.get(`/api/tickets/${ticket.id}`)).body;
    expect(t.status).toBe('Visit Required');
    expect(t.visits.map((v: { callNo: string }) => v.callNo)).toEqual([c.callNo]);
  });

  it('a complaint needs a ticket; other types can stand alone; closed tickets refused', async () => {
    const { coord, customer, site, cat } = await setup();
    expect((await coord.post('/api/calls', { callType: 'Complaint', customerId: customer.id, siteId: site.id, categoryId: cat.id, subject: 'x', priority: 'P3' }).expect(422)).body.fields.ticketId).toMatch(/comes from a work order/);
    const ins = (await coord.post('/api/calls', { callType: 'Inspection', customerId: customer.id, siteId: site.id, categoryId: cat.id, subject: 'Yearly inspection', priority: 'P4' }).expect(201)).body;
    expect(ins).toMatchObject({ ticketId: null, coverage: 'Chargeable', chargeType: 'Visit charge', estimatedTotal: 0 });
  });
});

describe('dispatch', () => {
  it('schedules with lead + helper; reschedule is logged on the call and the ticket', async () => {
    const { coord, rahul, amit, newCall, ticket } = await setup();
    const c = await newCall();
    const d1 = workday(1);
    const s = (await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: d1, slotStart: '10:00', slotEnd: '12:00', leadEngineerId: rahul.id, helperIds: [amit.id] }).expect(200)).body;
    expect(s).toMatchObject({ status: 'Scheduled', scheduledDate: d1, slotStart: '10:00' });
    const d2 = workday(2);
    // Moving a planned visit needs who asked and why
    const missing = (await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: d2, slotStart: '14:00', slotEnd: '16:00', leadEngineerId: rahul.id }).expect(422)).body.fields;
    expect(missing).toHaveProperty('requestedBy');
    expect(missing).toHaveProperty('reason');
    await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: d2, slotStart: '14:00', slotEnd: '16:00', leadEngineerId: rahul.id, requestedBy: 'Customer', reason: 'Principal busy on Monday' }).expect(200);
    const detail = (await coord.get(`/api/calls/${c.id}`)).body;
    expect(detail.reschedules).toMatchObject([{ fromDate: d1, fromSlot: '10:00–12:00', toDate: d2, toSlot: '14:00–16:00', requestedBy: 'Customer', reason: 'Principal busy on Monday' }]);
    // Planner: reschedule history (with counts by who asked) and site location / estimate on each visit
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const h = (await coord.get(`/api/calls/reschedules?from=${today}&to=${today}`).expect(200)).body;
    expect(h).toMatchObject({ total: 1, byWho: [{ requestedBy: 'Customer', n: 1 }] });
    expect(h.items[0]).toMatchObject({ callNo: c.callNo, fromDate: d1, toDate: d2, requestedBy: 'Customer', reason: 'Principal busy on Monday', byName: expect.any(String) });
    expect((await coord.get('/api/calls/reschedules?requestedBy=Engineer').expect(200)).body.total).toBe(0);
    expect((await coord.get('/api/calls/reschedules?from=2020-01-01&to=2020-01-31').expect(200)).body.total).toBe(0);
    await coord.get('/api/calls/reschedules?requestedBy=Nobody').expect(422);
    const row = (await coord.get(`/api/calls?from=${d2}&to=${d2}&status=all`).expect(200)).body.items[0];
    expect(row).toHaveProperty('siteLat');
    expect(row).toHaveProperty('estHours');
    expect(detail.engineers).toMatchObject([{ id: rahul.id, name: 'Rahul', isLead: true }]);
    expect(detail.engineers).toHaveLength(1);
    expect(detail.timeline[0].message).toMatch(/Rescheduled from .* to .*14:00–16:00 \(asked by Customer: Principal busy on Monday\)\. Engineers: Rahul\./);
    // Changing only the team is not a reschedule
    await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: d2, slotStart: '14:00', slotEnd: '16:00', leadEngineerId: rahul.id, helperIds: [amit.id] }).expect(200);
    expect((await coord.get(`/api/calls/${c.id}`)).body.reschedules).toHaveLength(1);
    const t = (await coord.get(`/api/tickets/${ticket.id}`)).body;
    expect(t.timeline.some((a: { message: string }) => a.message.startsWith(`${c.callNo}: Rescheduled`))).toBe(true);
  });

  it('checks dates, slots, engineers on leave and the lead', async () => {
    const { coord, rahul, amit, sunil, newCall } = await setup();
    const c = await newCall();
    const res = await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: day(-1), slotStart: '12:00', slotEnd: '11:00', leadEngineerId: sunil.id }).expect(422);
    expect(res.body.fields).toMatchObject({ scheduledDate: expect.stringMatching(/past/), slotEnd: expect.any(String), leadEngineerId: expect.stringMatching(/Sunil \(On leave\)/) });
    const lead = await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: workday(1), leadEngineerId: amit.id, helperIds: [rahul.id] }).expect(422);
    expect(lead.body.fields.leadEngineerId).toMatch(/not set as "Can lead a job"/);
  });

  it('max jobs per day: refused without Overbook permission, allowed with a reason', async () => {
    const { coord, agent, rahul, newCall, customer, site, cat } = await setup();
    const d = workday(1);
    for (let n = 0; n < 2; n++) {
      const c = await newCall();
      await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: d, leadEngineerId: rahul.id }).expect(200);
    }
    const third = await newCall();
    const res = await coord.put(`/api/calls/${third.id}/schedule`, { scheduledDate: d, leadEngineerId: rahul.id }).expect(422);
    expect(res.body.fields.overbookReason).toMatch(/Rahul already has 2 of 2 jobs/);
    await coord.put(`/api/calls/${third.id}/schedule`, { scheduledDate: d, leadEngineerId: rahul.id, overbookReason: 'P1 at the main gate' }).expect(200);
    expect((await coord.get(`/api/calls/${third.id}`)).body.timeline[0].message).toMatch(/Overbooked .* Reason: P1 at the main gate/);

    // A Support Agent has no Assign right at all
    const own = (await agent.post('/api/calls', { callType: 'Inspection', customerId: customer.id, siteId: site.id, categoryId: cat.id, subject: 'Check', priority: 'P4' }).expect(201)).body;
    expect((await agent.put(`/api/calls/${own.id}/schedule`, { scheduledDate: d, leadEngineerId: rahul.id }).expect(403)).body.error).toMatch(/Schedule \/ assign/);
  });

  it('clashing slots and non-working days need confirming', async () => {
    const { coord, rahul, newCall } = await setup();
    const d = workday(1);
    const a = await newCall();
    await coord.put(`/api/calls/${a.id}/schedule`, { scheduledDate: d, slotStart: '10:00', slotEnd: '12:00', leadEngineerId: rahul.id }).expect(200);
    const b = await newCall();
    const res = await coord.put(`/api/calls/${b.id}/schedule`, { scheduledDate: d, slotStart: '11:00', slotEnd: '13:00', leadEngineerId: rahul.id }).expect(409);
    expect(res.body.warnings[0].message).toMatch(new RegExp(`Rahul has ${a.callNo} at 10:00–12:00`));
    await coord.put(`/api/calls/${b.id}/schedule`, { scheduledDate: d, slotStart: '11:00', slotEnd: '13:00', leadEngineerId: rahul.id, confirmWarnings: true }).expect(200);
    let sunday = day(1);
    while (new Date(`${sunday}T00:00:00Z`).getUTCDay() !== 0) sunday = day(Math.round((Date.parse(sunday) - Date.parse(TODAY)) / 86_400_000) + 1);
    const c = await newCall();
    expect((await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: sunday, leadEngineerId: rahul.id }).expect(409)).body.warnings[0].message).toMatch(/not a working day/);
  });

  it('suggests engineers by skill, zone and load; board shows engineers, calls and the queue', async () => {
    const { coord, rahul, newCall } = await setup();
    const c = await newCall();
    const d = workday(1);
    const sug = (await coord.get(`/api/calls/${c.id}/suggest?date=${d}`).expect(200)).body;
    expect(sug.map((e: { name: string }) => e.name)).toEqual(['Rahul', 'Amit', 'Sunil']);
    expect(sug[0]).toMatchObject({ skillLevel: 3, sameZone: true, jobs: 0, available: true });
    expect(sug[2].available).toBe(false);
    await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: d, leadEngineerId: rahul.id }).expect(200);
    await newCall();
    const b = (await coord.get(`/api/calls/board?from=${d}&to=${d}`).expect(200)).body;
    expect(b.engineers.map((e: { name: string }) => e.name)).toEqual(['Rahul', 'Sunil', 'Amit']); // by zone, then name
    expect(b.calls).toHaveLength(1);
    expect(b.waiting).toHaveLength(1);
  });
});

describe('status, charges, approval, billing', () => {
  it('chargeable: no work before approval; changing an approved estimate asks again; complete needs notes and actual charge', async () => {
    const { coord, rahul, newCall } = await setup();
    const c = await newCall();
    await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: workday(1), leadEngineerId: rahul.id }).expect(200);
    expect((await coord.post(`/api/calls/${c.id}/status`, { status: 'In Progress' }).expect(409)).body.error).toMatch(/approval of the charge/);

    const charges = { chargeType: 'Visit charge', taxRate: 18, lines: [{ lineType: 'Visit charge', qty: 1, rate: 1500 }, { lineType: 'Labour', qty: 2, rate: 250 }, { lineType: 'Discount', qty: 1, rate: 200 }] };
    const saved = (await coord.put(`/api/calls/${c.id}/charges`, charges).expect(200)).body;
    expect(saved.estimatedTotal).toBe(2124); // (1500 + 500 - 200) x 1.18
    await coord.put(`/api/calls/${c.id}/charges`, { ...charges, lines: [{ lineType: 'Discount', qty: 1, rate: 5000 }, { lineType: 'Visit charge', qty: 1, rate: 100 }] }).expect(422);
    await coord.post(`/api/calls/${c.id}/approval`, { status: 'Approved', approvedByName: '', method: 'Fax' }).expect(422);
    await coord.post(`/api/calls/${c.id}/approval`, { status: 'Approved', approvedByName: 'Mr. Rakesh (Estate)', method: 'WhatsApp' }).expect(200);
    const after = (await coord.put(`/api/calls/${c.id}/charges`, { ...charges, lines: [...charges.lines, { lineType: 'Material', qty: 1, rate: 700 }] }).expect(200)).body;
    expect(after.approvalStatus).toBe('Pending');
    await coord.post(`/api/calls/${c.id}/approval`, { status: 'Approved', approvedByName: 'Mr. Rakesh', method: 'Phone' }).expect(200);

    await coord.post(`/api/calls/${c.id}/status`, { status: 'In Progress' }).expect(200);
    const res = await coord.post(`/api/calls/${c.id}/status`, { status: 'Completed' }).expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(['actualCharge', 'workDone']);
    const done = (await coord.post(`/api/calls/${c.id}/status`, { status: 'Completed', workDone: 'Replaced PoE switch, video back', actualCharge: 2950 }).expect(200)).body;
    expect(done).toMatchObject({ status: 'Completed', actualCharge: 2950, invoiceStatus: 'Not invoiced' }); // no automatic invoice
  });

  it('billing: invoice needs completion and the ERPNext number; Accounts Team can do it, others cannot', async () => {
    const { coord, acct, agent, rahul, newCall } = await setup();
    const c = await newCall();
    await coord.put(`/api/calls/${c.id}/billing`, { invoiceStatus: 'Invoiced', invoiceRef: 'ACC-SINV-1', actualCharge: 1770, paymentStatus: 'Unpaid' }).expect(422);
    await coord.post(`/api/calls/${c.id}/approval`, { status: 'Approved', approvedByName: 'Rakesh', method: 'Email' }).expect(200);
    await coord.put(`/api/calls/${c.id}/schedule`, { scheduledDate: workday(1), leadEngineerId: rahul.id }).expect(200);
    await coord.post(`/api/calls/${c.id}/status`, { status: 'In Progress' }).expect(200);
    await coord.post(`/api/calls/${c.id}/status`, { status: 'Completed', workDone: 'Fixed the cable', actualCharge: 1770 }).expect(200);
    await acct.put(`/api/calls/${c.id}/billing`, { invoiceStatus: 'Invoiced', invoiceRef: '', paymentStatus: 'Paid' }).expect(422);
    await acct.put(`/api/calls/${c.id}/billing`, { invoiceStatus: 'Invoiced', invoiceRef: 'ACC-SINV-2026-00012', actualCharge: 1770, paymentStatus: 'Paid' }).expect(200);
    expect((await acct.put(`/api/calls/${c.id}/charges`, { chargeType: 'Visit charge', taxRate: 18, lines: [] }).expect(403)).body.error).toMatch(/Edit charges/);
    expect((await coord.put(`/api/calls/${c.id}/charges`, { chargeType: 'Visit charge', taxRate: 18, lines: [{ lineType: 'Visit charge', qty: 1, rate: 10 }] }).expect(409)).body.error).toMatch(/locked/);
    await agent.get(`/api/calls/${c.id}`).expect(404); // not the agent's call
  });

  it('cancel needs a reason; free calls need no approval; awaiting material sets material pending', async () => {
    const { coord, customer, site, cat, rahul } = await setup();
    const w = (await coord.post('/api/calls', { callType: 'Warranty', customerId: customer.id, siteId: site.id, categoryId: cat.id, subject: 'Warranty swap', priority: 'P3' }).expect(201)).body;
    expect(w).toMatchObject({ coverage: 'Warranty', chargeType: 'Free (Warranty)', approvalStatus: 'Not needed', invoiceStatus: 'Not billable' });
    await coord.post(`/api/calls/${w.id}/approval`, { status: 'Approved', approvedByName: 'X', method: 'Phone' }).expect(409);
    await coord.put(`/api/calls/${w.id}/schedule`, { scheduledDate: workday(1), leadEngineerId: rahul.id }).expect(200);
    await coord.post(`/api/calls/${w.id}/status`, { status: 'In Progress' }).expect(200);
    expect((await coord.post(`/api/calls/${w.id}/status`, { status: 'Awaiting Material' }).expect(200)).body.materialStatus).toBe('Pending');
    await coord.post(`/api/calls/${w.id}/status`, { status: 'Cancelled' }).expect(422);
    await coord.post(`/api/calls/${w.id}/status`, { status: 'Cancelled', note: 'Customer replaced it themselves' }).expect(200);
    expect((await coord.post(`/api/calls/${w.id}/status`, { status: 'In Progress' }).expect(409)).body.error).toMatch(/Cancelled call/);
  });

  it('list filters and rate card', async () => {
    const { coord, agent, rahul, newCall } = await setup();
    const a = await newCall();
    await newCall();
    await coord.put(`/api/calls/${a.id}/schedule`, { scheduledDate: workday(1), leadEngineerId: rahul.id }).expect(200);
    expect((await coord.get(`/api/calls?engineerId=${rahul.id}`).expect(200)).body.total).toBe(1);
    expect((await coord.get('/api/calls?unscheduled=1').expect(200)).body.total).toBe(1);
    expect((await coord.get('/api/calls?status=open').expect(200)).body.items[0]).toMatchObject({ slaStatus: 'On track' });
    expect((await agent.get('/api/calls').expect(200)).body.total).toBe(0);

    await coord.post('/api/rate-card', { lineType: 'Visit charge', name: 'Standard visit (Dehradun)', unit: 'per visit', rate: 1500 }).expect(201);
    await coord.post('/api/rate-card', { lineType: 'Visit charge', name: 'standard visit (dehradun)', unit: 'per visit', rate: 1 }).expect(422);
    await coord.put('/api/rate-card/tax', { defaultTaxRate: 12 }).expect(200);
    expect((await coord.get('/api/rate-card')).body).toMatchObject({ defaultTaxRate: 12, rates: [{ name: 'Standard visit (Dehradun)', rate: 1500 }] });
    await agent.post('/api/rate-card', { lineType: 'Travel', name: 'Km', unit: 'per km', rate: 10 }).expect(403);
    expect((await newCall()).taxRate).toBe(12);
  });
});
