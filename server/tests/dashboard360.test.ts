/** Customer 360° dashboard: real counts, date range, filters, permissions (own scope, no access), timeline. */
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { tickets } from '../src/db/schema.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app);
  const customer = await makeCustomer({ customerName: 'Welham Boys School' });
  const other = await makeCustomer({ customerName: 'Other School' });
  const contact = await makeContact(customer.id, { contactName: 'Mr Rawat', mobile: '9876500001' });
  const otherContact = await makeContact(other.id, { contactName: 'Ms Rana', mobile: '9876500002' });
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Academic Block', address: 'Circular Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const site2 = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Hostel', address: 'Circular Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const otherSite = (await coord.post(`/api/customers/${other.id}/sites`, { siteName: 'Main', address: 'Rajpur Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3' }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'Camera offline', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const cat2 = (await coord.post('/api/ticket-categories', { categoryName: 'Network', defaultPriority: 'P3' }).expect(201)).body;
  const sub2 = (await coord.post('/api/ticket-categories', { categoryName: 'Slow Wi-Fi', parentId: cat2.id, defaultPriority: 'P3' }).expect(201)).body;
  const wo = async (siteId: number, categoryId: number, subcategoryId: number, subject: string, cust = customer.id, contactId = contact.id) =>
    (await coord.post('/api/tickets', { source: 'Phone', customerId: cust, siteId, contactId, categoryId, subcategoryId, subject, description: subject, priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true }).expect(201)).body;
  const w1 = await wo(site.id, cat.id, sub.id, 'Camera 3 offline');
  const w2 = await wo(site.id, cat.id, sub.id, 'Camera 3 offline again');
  const w3 = await wo(site2.id, cat2.id, sub2.id, 'Slow Wi-Fi in hostel');
  await wo(otherSite.id, cat.id, sub.id, 'Other customer camera', other.id, otherContact.id);
  // w1 resolved 10 hours after logging, rated 4
  const logged = new Date(Date.now() - 12 * 3600_000);
  await db.update(tickets).set({ createdAt: logged }).where(eq(tickets.id, w1.id));
  await db.update(tickets).set({ status: 'Resolved', resolvedAt: new Date(logged.getTime() + 10 * 3600_000), feedbackRating: 4, feedbackAt: new Date() }).where(eq(tickets.id, w1.id));
  await db.update(tickets).set({ status: 'Visit Required' }).where(eq(tickets.id, w3.id));
  return { app, coord, customer, other, site, site2, cat, cat2, w1, w2, w3 };
}

const kpi = (body: { kpis: { key: string; value: number | null }[] }, key: string) => body.kpis.find((k) => k.key === key)?.value;
const conn = (body: { connections: { items: { key: string; count: number | null }[] }[] }, key: string) => body.connections.flatMap((g) => g.items).find((i) => i.key === key)?.count;

describe('customer 360° dashboard', () => {
  it('counts only this customer, splits created / completed / open / pending, follows filters and the date range', async () => {
    const { coord, customer, site2, cat, w1 } = await setup();
    const d = (await coord.get(`/api/customers/${customer.id}/dashboard?range=month`).expect(200)).body;
    expect(d.header).toMatchObject({ title: 'Welham Boys School', typeLabel: 'Customer' });
    expect(kpi(d, 'wo')).toBe(3); // the other customer's work order is not counted
    expect(kpi(d, 'woDone')).toBe(1);
    expect(kpi(d, 'woOpen')).toBe(1); // w2 New
    expect(kpi(d, 'woPending')).toBe(1); // w3 Visit Required
    expect(conn(d, 'wo')).toBe(3);
    expect(d.metrics.find((m: { key: string }) => m.key === 'resolution')).toMatchObject({ value: 10, n: 1 });
    expect(d.metrics.find((m: { key: string }) => m.key === 'feedback')).toMatchObject({ value: 4, n: 1 });
    expect(d.metrics.find((m: { key: string }) => m.key === 'repeat').value).toBe(1); // w2 repeats w1 (same site + sub-category)
    expect(d.charts.find((c: { key: string }) => c.key === 'categories').rows).toEqual([
      expect.objectContaining({ label: 'CCTV', value: 2 }),
      expect.objectContaining({ label: 'Network', value: 1 }),
    ]);
    // Every card / connection links to a list filtered for this customer
    expect(d.kpis.find((k: { key: string }) => k.key === 'woOpen').href).toBe(`/tickets?customerId=${customer.id}&status=open`);
    expect(d.connections.flatMap((g: { items: unknown[] }) => g.items).find((i: { key: string }) => i.key === 'wo').addHref).toBe(`/tickets/new?customerId=${customer.id}`);

    // Filters
    const bySite = (await coord.get(`/api/customers/${customer.id}/dashboard?range=month&siteId=${site2.id}`).expect(200)).body;
    expect(kpi(bySite, 'wo')).toBe(1);
    const byCat = (await coord.get(`/api/customers/${customer.id}/dashboard?range=month&categoryId=${cat.id}`).expect(200)).body;
    expect(kpi(byCat, 'wo')).toBe(2);
    // A past range: nothing logged then, but "right now" figures stay
    const past = (await coord.get(`/api/customers/${customer.id}/dashboard?range=custom&from=2020-01-01&to=2020-01-31`).expect(200)).body;
    expect(kpi(past, 'wo')).toBe(0);
    expect(kpi(past, 'woOpen')).toBe(1);
    expect(past.metrics.find((m: { key: string }) => m.key === 'resolution').value).toBeNull(); // N/A, not 0
    await coord.get(`/api/customers/${customer.id}/dashboard?range=custom&from=2020-02-01&to=2020-01-01`).expect(422);

    // Timeline: newest first, this customer only
    const tl = (await coord.get(`/api/customers/${customer.id}/dashboard/timeline?range=month`).expect(200)).body;
    const logged = tl.events.filter((e: { title: string }) => e.title === 'Work Order logged');
    expect(logged.map((e: { ref: string }) => e.ref).sort()).toHaveLength(3);
    expect(tl.events.some((e: { text: string }) => e.text.includes('Other customer'))).toBe(false);
    const times = tl.events.map((e: { at: string }) => e.at);
    expect([...times].sort().reverse()).toEqual(times);
    const onlyFeedback = (await coord.get(`/api/customers/${customer.id}/dashboard/timeline?range=month&types=feedback`).expect(200)).body;
    expect(onlyFeedback.events).toEqual([expect.objectContaining({ type: 'feedback', ref: w1.ticketNo, status: '4 ★' })]);
  });

  it('permissions: own-scope users count only their own work orders; no Customer read = refused', async () => {
    const { app, customer } = await setup();
    await makeUser('eng', 'test-pass-123', true, 'Engineer');
    const eng = await loggedIn(app, 'eng');
    const d = (await eng.get(`/api/customers/${customer.id}/dashboard?range=month`).expect(200)).body;
    expect(kpi(d, 'wo')).toBe(0); // Engineer reads only own work orders
    expect(d.connections.find((g: { key: string }) => g.key === 'commercial')).toBeUndefined(); // no Serial Number access
    // A role without Customer read
    await makeUser('nobody', 'test-pass-123', true, 'Read Only');
    await db.execute(sql`delete from doc_permissions where doctype = 'Customer' and role_id = (select id from roles where name = 'Read Only')`);
    const nobody = await loggedIn(app, 'nobody');
    await nobody.get(`/api/customers/${customer.id}/dashboard`).expect(403);
    await nobody.get(`/api/customers/${customer.id}/dashboard/timeline`).expect(403);
    await eng.get('/api/customers/999999/dashboard').expect(404);
  });
});
