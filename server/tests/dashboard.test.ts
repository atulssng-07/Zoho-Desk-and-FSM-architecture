/** Home dashboards: Home, Service Calls, Tickets, AMC, Engineers. */
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { amcContracts, serviceCalls } from '../src/db/schema.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app);
  const customer = await makeCustomer({ customerName: 'Welham Boys School' });
  const contact = await makeContact(customer.id, { contactName: 'Mr Rawat', mobile: '9876500001' });
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Main Block', address: 'Rajpur Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, contactId: contact.id }).expect(201)).body;
  const skill = (await coord.post('/api/skills', { name: 'CCTV', category: 'CCTV' }).expect(201)).body;
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const rahul = (await coord.post('/api/engineers', { engineerName: 'Rahul Negi', erpnextEmployeeId: 'HR-EMP-0001', mobile: '9000000001', baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 2 }], canLead: true }).expect(201)).body;
  const call = async (subject: string) =>
    (await coord.post('/api/calls', { callType: 'Inspection', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subject, priority: 'P3' }).expect(201)).body;
  return { app, coord, customer, contact, site, cat, rahul, call };
}

describe('dashboards', () => {
  it('lists the dashboards a user may open', async () => {
    const { app, coord } = await setup();
    expect((await coord.get('/api/dashboard').expect(200)).body.dashboards.map((d: { key: string }) => d.key)).toEqual(['home', 'calls', 'tickets', 'amc', 'engineers']);
    await makeUser('acct', 'test-pass-123', true, 'Accounts Team');
    const acct = await loggedIn(app, 'acct');
    const keys = (await acct.get('/api/dashboard').expect(200)).body.dashboards.map((d: { key: string }) => d.key);
    expect(keys).not.toContain('engineers');
    await coord.get('/api/dashboard/nothing').expect(422);
  });

  it('home: month cards, 6-month trend, open work with customer details, completed by engineer', async () => {
    const { coord, call, rahul } = await setup();
    const a = await call('Camera 4 offline');
    const b = await call('NVR beeping');
    await call('Yearly inspection');
    await coord.put(`/api/calls/${a.id}/schedule`, { scheduledDate: TODAY, leadEngineerId: rahul.id, confirmWarnings: true }).expect(200);
    await db.update(serviceCalls).set({ status: 'Completed', completedAt: new Date(), startedAt: new Date(), scheduledDate: new Date(Date.parse(`${TODAY}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) }).where(eq(serviceCalls.id, b.id));
    await db.execute(sql`insert into call_engineers (call_id, engineer_id, is_lead) values (${b.id}, ${rahul.id}, true)`);

    const h = (await coord.get('/api/dashboard/home').expect(200)).body;
    expect(h.month).toBe(TODAY.slice(0, 7));
    expect(h.cards).toMatchObject({ callsInMonth: 3, completedInMonth: 1, openCalls: 2, needDate: 1, visitsToday: 1 });
    expect(h.trend).toHaveLength(6);
    expect(h.trend.at(-1)).toEqual({ month: TODAY.slice(0, 7), logged: 3, completed: 1 });
    expect(h.openWork).toHaveLength(2);
    expect(h.openWork[0]).toMatchObject({ kind: 'Call', customerName: 'Welham Boys School', siteName: 'Main Block', city: 'Dehradun', contactName: 'Mr Rawat', contactMobile: '9876500001' });
    expect(h.byEngineer.find((e: { name: string }) => e.name === 'Rahul Negi')).toMatchObject({ completed: 1, asLead: 1, open: 1, today: 1 });

    // Another month is empty
    expect((await coord.get('/api/dashboard/home?month=2020-01').expect(200)).body.cards.callsInMonth).toBe(0);

    const c = (await coord.get('/api/dashboard/calls').expect(200)).body;
    expect(c.todayVisits.map((x: { no: string }) => x.no)).toEqual([a.callNo]);
    expect(c.needDate).toHaveLength(1);
    expect(c.next7).toHaveLength(7);
  });

  it('AMC: customer-wise contracts with status, assets, open tickets', async () => {
    const { coord, customer } = await setup();
    const add = (no: string, start: string, end: string, isDraft = false) =>
      db.insert(amcContracts).values({ contractNo: no, customerId: customer.id, contractType: 'Comprehensive', startDate: start, endDate: end, contractValue: 120000, categories: ['CCTV'], pmVisitsPerYear: 4, isDraft });
    const plus = (days: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    await add('AMC-1', plus(-300), plus(65));
    await add('AMC-2', plus(-340), plus(20));
    await add('AMC-3', plus(-500), plus(-5));
    const d = (await coord.get('/api/dashboard/amc').expect(200)).body;
    expect(d.cards).toMatchObject({ active: 2, expiring: 1, expired: 1, customers: 1, value: 240000 });
    expect(d.contracts.map((c: { contractNo: string; status: string }) => [c.contractNo, c.status])).toEqual(
      expect.arrayContaining([['AMC-1', 'Active'], ['AMC-2', 'Expiring'], ['AMC-3', 'Expired']]),
    );
    expect(d.contracts[0]).toMatchObject({ customerName: 'Welham Boys School', assets: 0, openTickets: 0, pmPerYear: 4 });
  });

  it('tickets and engineers dashboards answer; own-level users see only their own', async () => {
    const { app, coord } = await setup();
    const t = (await coord.get('/api/dashboard/tickets').expect(200)).body;
    expect(t.totals).toMatchObject({ logged: 0, resolved: 0 });
    const e = (await coord.get('/api/dashboard/engineers').expect(200)).body;
    expect(e.engineers[0]).toMatchObject({ name: 'Rahul Negi', completed: 0, km: 0 });
    await makeUser('acct', 'test-pass-123', true, 'Accounts Team');
    const acct = await loggedIn(app, 'acct');
    await acct.get('/api/dashboard/engineers').expect(403);
  });
});

describe('home command centre', () => {
  it('cards, trends, engineers, charges, activity; filters; the lists behind the cards agree', async () => {
    const { coord, customer, contact, site, cat, rahul, call } = await setup();
    const { tickets } = await import('../src/db/schema.js');
    const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
    await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
    const sub = (await coord.post('/api/ticket-categories', { categoryName: 'Camera', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
    // No AMC: every work order is chargeable
    const wo = async (subject: string, priority: string) =>
      (await coord.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id, subject, description: 'x', priority, chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true }).expect(201)).body;
    const t1 = await wo('Camera 4 offline', 'P2');
    const t2 = await wo('NVR beeping', 'P3');
    const t3 = await wo('Old fault', 'P1');
    // t3 is long overdue (resolution time passed)
    await db.update(tickets).set({ resolutionDueAt: new Date(Date.now() - 3_600_000), responseDueAt: new Date(Date.now() - 7_200_000) }).where(eq(tickets.id, t3.id));

    // Visits: one completed today with charges not invoiced, one overdue, one pending approval
    const a = await call('Done today');
    const b = await call('Missed visit');
    const c2 = await call('Needs approval');
    await db.execute(sql`insert into call_engineers (call_id, engineer_id, is_lead) values (${a.id}, ${rahul.id}, true)`);
    await db.update(serviceCalls).set({ status: 'Completed', completedAt: new Date(), scheduledDate: TODAY, estimatedTotal: 1500, approvedAmount: 1500, approvalStatus: 'Approved', invoiceStatus: 'Not invoiced' }).where(eq(serviceCalls.id, a.id));
    await db.update(serviceCalls).set({ status: 'Scheduled', scheduledDate: '2020-01-01', approvalStatus: 'Not needed' }).where(eq(serviceCalls.id, b.id));
    await db.update(serviceCalls).set({ approvalStatus: 'Pending', estimatedTotal: 900, scheduledDate: TODAY }).where(eq(serviceCalls.id, c2.id));

    const d = (await coord.get('/api/dashboard-command').expect(200)).body;
    expect(d.cards).toMatchObject({ total: 3, new: 3, open: 3, overdue: 1, slaBreached: 1, chargeable: 3, completedToday: 1, overdueVisits: 1, pendingApproval: 1, pendingCharges: 1 });
    expect(d.trend.daily).toHaveLength(14);
    expect(d.trend.weekly).toHaveLength(8);
    expect(d.trend.monthly).toHaveLength(6);
    expect(d.trend.daily.at(-1)).toMatchObject({ start: TODAY, logged: 3, resolved: 0 });
    expect(d.byPriority).toEqual([{ priority: 'P1', n: 1 }, { priority: 'P2', n: 1 }, { priority: 'P3', n: 1 }]);
    expect(d.engineers).toMatchObject({ completedToday: 1, onLeave: 0 });
    expect(d.money).toMatchObject({ estimated: 2400, approved: 1500, invoiced: 0, collected: 0, pendingInvoice: 1500 });
    expect(d.overdue.map((x: { no: string }) => x.no)).toEqual([b.callNo]);
    expect(d.recent).toHaveLength(3);

    // Payment recorded: only then is it "collected"
    await db.update(serviceCalls).set({ invoiceStatus: 'Invoiced', paymentStatus: 'Paid', actualCharge: 1770 }).where(eq(serviceCalls.id, a.id));
    expect((await coord.get('/api/dashboard-command').expect(200)).body.money).toMatchObject({ invoiced: 1770, collected: 1770, pendingInvoice: 0 });

    // Filters
    expect((await coord.get('/api/dashboard-command?priority=P1').expect(200)).body.cards).toMatchObject({ total: 1, overdue: 1, chargeable: 1 });
    expect((await coord.get(`/api/dashboard-command?engineerId=${rahul.id}`).expect(200)).body.cards).toMatchObject({ completedToday: 1, overdueVisits: 0 });
    expect((await coord.get('/api/dashboard-command?from=2020-01-01&to=2020-01-31').expect(200)).body.cards.total).toBe(0);
    await coord.get('/api/dashboard-command?from=2026-12-10&to=2026-12-01').expect(422);

    // The lists behind the cards give the same numbers
    expect((await coord.get('/api/tickets?overdue=1').expect(200)).body.total).toBe(1);
    expect((await coord.get('/api/tickets?status=open&coverage=Chargeable').expect(200)).body.total).toBe(3);
    expect((await coord.get('/api/tickets?status=open&coverage=AMC').expect(200)).body.total).toBe(0);
    expect((await coord.get(`/api/tickets?from=${TODAY}&to=${TODAY}`).expect(200)).body.total).toBe(3);
    expect((await coord.get(`/api/calls?status=Completed&completedOn=${TODAY}`).expect(200)).body.total).toBe(1);
    expect((await coord.get('/api/calls?overdue=1').expect(200)).body.items.map((x: { id: number }) => x.id)).toEqual([b.id]);
    expect((await coord.get('/api/calls?status=Completed&invoice=Not%20invoiced').expect(200)).body.total).toBe(0);
    void t1;
    void t2;
  });
});
