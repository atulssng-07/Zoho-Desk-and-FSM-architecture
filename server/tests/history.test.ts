/** Floors of a site and the Previous Work Order History panel (ranking, counts, repeat complaints, permissions). */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { tickets } from '../src/db/schema.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app);
  await makeUser('admin', 'test-pass-123', true, 'Admin');
  await makeUser('agent', 'test-pass-123', true, 'Support Agent');
  await makeUser('eng', 'test-pass-123', true, 'Engineer');
  const [admin, agent, eng] = await Promise.all(['admin', 'agent', 'eng'].map((u) => loggedIn(app, u)));
  const customer = await makeCustomer();
  const other = await makeCustomer({ customerName: 'Other Co', erpnextId: 'OTHER' });
  const contact = await makeContact(customer.id);
  const mkSite = async (c: number, name: string) => (await coord.post(`/api/customers/${c}/sites`, { siteName: name, address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const site = await mkSite(customer.id, 'ABC School');
  const site2 = await mkSite(customer.id, 'Hostel');
  const otherSite = await mkSite(other.id, 'Other site');
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const av = (await coord.post('/api/ticket-categories', { categoryName: 'Audio Visual', defaultPriority: 'P3' }).expect(201)).body;
  const proj = (await coord.post('/api/ticket-categories', { categoryName: 'Projector', parentId: av.id, defaultPriority: 'P3' }).expect(201)).body;
  const spk = (await coord.post('/api/ticket-categories', { categoryName: 'Speaker', parentId: av.id, defaultPriority: 'P3' }).expect(201)).body;
  const cctv = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3' }).expect(201)).body;
  const cam = (await coord.post('/api/ticket-categories', { categoryName: 'Camera', parentId: cctv.id, defaultPriority: 'P3' }).expect(201)).body;
  const floors = '/api/customers/' + customer.id + '/sites/' + site.id + '/floors';
  const [ground, first] = [(await coord.post(floors, { name: 'Ground Floor' }).expect(201)).body, (await coord.post(floors, { name: 'First Floor' }).expect(201)).body];
  const wo = (o: Record<string, unknown>, api = coord) =>
    api.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: av.id, subcategoryId: proj.id, subject: 'Projector not working', description: 'No display', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true, ...o }).expect(201).then((x) => x.body);
  return { app, coord, admin, agent, eng, customer, other, site, site2, otherSite, av, proj, spk, cctv, cam, ground, first, floors, wo, contact };
}

describe('floors', () => {
  it('per site, unique name, ordered; floor on a work order must belong to its site; used floors are switched off, not deleted', async () => {
    const { coord, eng, floors, ground, first, wo, site2, customer, otherSite, other } = await setup();
    expect((await coord.post(floors, { name: ' ground  floor ' }).expect(422)).body.fields.name).toMatch(/already exists/);
    await eng.post(floors, { name: 'Terrace' }).expect(403); // engineers read sites, can't change them
    const list = (await coord.get(floors).expect(200)).body;
    expect(list.map((f: { name: string }) => f.name)).toEqual(['Ground Floor', 'First Floor']);
    // Another site's floors
    const hostelFloors = `/api/customers/${customer.id}/sites/${site2.id}/floors`;
    const h1 = (await coord.post(hostelFloors, { name: 'Ground Floor' }).expect(201)).body; // same name, other site: fine
    expect((await coord.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site2.id, floorId: ground.id }).expect(422)).body.fields.floorId).toMatch(/floor of this site/);
    await coord.get(`/api/customers/${other.id}/sites/${otherSite.id}/floors`).expect(200);
    await coord.get(`/api/customers/${customer.id}/sites/${otherSite.id}/floors`).expect(404);
    const t = await wo({ floorId: first.id });
    expect(t.floorId).toBe(first.id);
    expect((await coord.get(`/api/tickets/${t.id}`).expect(200)).body.floorName).toBe('First Floor');
    expect((await coord.del(`${floors}/${first.id}`).expect(409)).body.error).toMatch(/Switch it off/);
    await coord.put(`${floors}/${first.id}`, { isActive: false }).expect(200);
    await wo({ floorId: first.id }).catch(() => undefined);
    expect((await coord.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site2.id, floorId: first.id }).expect(422)).body.fields.floorId).toBeTruthy();
    // Editing the existing work order keeps its (now switched off) floor
    await coord.put(`/api/tickets/${t.id}`, { source: 'Phone', customerId: customer.id, siteId: t.siteId, contactId: t.contactId, categoryId: t.categoryId, subcategoryId: t.subcategoryId, subject: 'Projector not working again', description: 'x', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, floorId: first.id }).expect(200);
    await coord.del(`${hostelFloors}/${h1.id}`).expect(204);
  });
});

describe('Previous Work Order History', () => {
  it('ranks by floor + category + sub-category, labels each match, counts, open warning, excludes the one being edited', async () => {
    const { coord, site, ground, first, av, proj, spk, cctv, cam, wo, customer } = await setup();
    const exact1 = await wo({ floorId: first.id, subject: 'Projector lamp' });
    const exact2 = await wo({ floorId: first.id, subject: 'Projector no signal' });
    const sameFloorCat = await wo({ floorId: first.id, subcategoryId: spk.id, subject: 'Speaker hum' });
    const sameFloor = await wo({ floorId: first.id, categoryId: cctv.id, subcategoryId: cam.id, subject: 'Camera down' });
    const related = await wo({ floorId: ground.id, subject: 'Projector ground floor' });
    const noFloorOther = await wo({ floorId: ground.id, categoryId: cctv.id, subcategoryId: cam.id, subject: 'Not shown' });
    // exact1 resolved, sameFloor cancelled
    await db.update(tickets).set({ status: 'Resolved', resolvedAt: new Date(), resolutionType: 'Fixed on site', resolutionNotes: 'Projector lamp replaced and display tested.' }).where(eq(tickets.id, exact1.id));
    await db.update(tickets).set({ status: 'Cancelled' }).where(eq(tickets.id, sameFloor.id));

    const h = (q: string) => coord.get(`/api/tickets/history?customerId=${customer.id}&${q}`).expect(200).then((x) => x.body);
    expect((await h('')).ready).toBe(false);
    const all = await h(`siteId=${site.id}&floorId=${first.id}&categoryId=${av.id}&subcategoryId=${proj.id}`);
    expect(all.items.map((i: { no: string; match: string }) => [i.no, i.match])).toEqual([
      [exact2.ticketNo, 'Exact Match'],
      [exact1.ticketNo, 'Exact Match'],
      [sameFloorCat.ticketNo, 'Same Floor & Category'],
      [sameFloor.ticketNo, 'Same Floor'],
      [related.ticketNo, 'Related Category'],
    ]);
    expect(all.items.some((i: { id: number }) => i.id === noFloorOther.id)).toBe(false);
    expect(all.summary).toEqual({ total: 5, exact: 2, resolved: 1, open: 3, cancelled: 1 });
    expect(all.items.find((i: { id: number }) => i.id === exact1.id)).toMatchObject({ floorName: 'First Floor', categoryName: 'Audio Visual', subcategoryName: 'Projector', resolutionNotes: 'Projector lamp replaced and display tested.', isOpen: false });
    // Two "same problem" work orders in 90 days: repeat (min 2); the open one is flagged
    expect(all.repeat).toMatchObject({ isRepeat: true, inPeriod: 2, recurring: false, lastFix: { no: exact1.ticketNo, notes: 'Projector lamp replaced and display tested.' } });
    expect(all.repeat.message).toMatch(/Repeated Complaint/);
    expect(all.openSimilar.map((o: { no: string }) => o.no)).toEqual([exact2.ticketNo]);
    // Progressive: site + floor only
    const floorOnly = await h(`siteId=${site.id}&floorId=${first.id}`);
    expect(floorOnly.items.every((i: { match: string }) => i.match === 'Same Floor')).toBe(true);
    expect(floorOnly.summary.total).toBe(4);
    expect(floorOnly.repeat.isRepeat).toBe(false);
    // No floor: site-wide, by category
    const site1 = await h(`siteId=${site.id}&categoryId=${av.id}&subcategoryId=${proj.id}`);
    expect(site1.withFloor).toBe(false);
    expect(site1.items.slice(0, 3).map((i: { match: string }) => i.match)).toEqual(['Exact Match', 'Exact Match', 'Exact Match']);
    expect(site1.summary.total).toBe(6);
    // Editing exact2: it is not its own history
    const editing = await h(`siteId=${site.id}&floorId=${first.id}&categoryId=${av.id}&subcategoryId=${proj.id}&excludeId=${exact2.id}`);
    expect(editing.items.some((i: { id: number }) => i.id === exact2.id)).toBe(false);
    expect(editing.repeat.inPeriod).toBe(1);
    // Paging
    const p2 = await h(`siteId=${site.id}&floorId=${first.id}&categoryId=${av.id}&subcategoryId=${proj.id}&limit=2&offset=2`);
    expect(p2.items.map((i: { no: string }) => i.no)).toEqual([sameFloorCat.ticketNo, sameFloor.ticketNo]);
    // Wrong floor / other customer's site
    await coord.get(`/api/tickets/history?siteId=${site.id}&floorId=999999`).expect(422);
  });

  it('service report, engineers, visits and materials come with each record', async () => {
    const { coord, site, first, av, proj, wo, customer } = await setup();
    const t = await wo({ floorId: first.id });
    const skill = (await coord.post('/api/skills', { name: 'AV', category: 'AV' }).expect(201)).body;
    const e = (await coord.post('/api/engineers', { engineerName: 'Rahul Negi', erpnextEmployeeId: 'E1', mobile: '9000000001', baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 3 }], canLead: true }).expect(201)).body;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    await coord.post(`/api/tickets/${t.id}/assign`, { engineerIds: [e.id], scheduledDate: day, confirmWarnings: true }).expect(200);
    await db.execute(
      `insert into service_reports (report_no, call_id, ticket_id, customer_id, site_id, status, diagnosis, work_performed, recommendations, equipment_status, submitted_at, created_by, updated_by)
       select 'SR-T-1', c.id, c.ticket_id, c.customer_id, c.site_id, 'Verified', 'Lamp end of life', 'Replaced lamp', 'Clean filter monthly', 'Fully Operational', now(), 1, 1 from service_calls c where c.ticket_id = ${t.id}` as unknown as Parameters<typeof db.execute>[0],
    );
    await db.execute(`insert into service_report_materials (report_id, item_name, qty) select id, 'Projector lamp', 1 from service_reports where report_no = 'SR-T-1'` as unknown as Parameters<typeof db.execute>[0]);
    const h = (await coord.get(`/api/tickets/history?customerId=${customer.id}&siteId=${site.id}&floorId=${first.id}&categoryId=${av.id}&subcategoryId=${proj.id}`).expect(200)).body;
    expect(h.items[0]).toMatchObject({ engineers: 'Rahul Negi', visits: 1, lastVisitDate: day, report: { no: 'SR-T-1', status: 'Verified', diagnosis: 'Lamp end of life', workPerformed: 'Replaced lamp', recommendations: 'Clean filter monthly', materials: 'Projector lamp' } });
  });

  it('repeat rules are configurable (Admin); own-scope users see and count only their own work orders', async () => {
    const { coord, admin, agent, site, first, av, proj, wo, customer } = await setup();
    await wo({ floorId: first.id });
    await wo({ floorId: first.id }, agent);
    const q = `/api/tickets/history?customerId=${customer.id}&siteId=${site.id}&floorId=${first.id}&categoryId=${av.id}&subcategoryId=${proj.id}`;
    expect((await coord.get(q).expect(200)).body.repeat.isRepeat).toBe(true);
    // Agent (Ticket read: own) sees only the one they logged
    const mine = (await agent.get(q).expect(200)).body;
    expect(mine.scope).toBe('own');
    expect(mine.summary.total).toBe(1);
    expect(mine.repeat.isRepeat).toBe(false);
    // Rules
    await coord.put('/api/settings/repeat-rules', { minCount: 3, days: 30, exactSub: true, resolvedOnly: false, reopenSeparate: true }).expect(403);
    await admin.put('/api/settings/repeat-rules', { minCount: 3, days: 30, exactSub: true, resolvedOnly: false, reopenSeparate: true }).expect(200);
    expect((await coord.get(q).expect(200)).body.repeat).toMatchObject({ isRepeat: false, inPeriod: 2 });
    await admin.put('/api/settings/repeat-rules', { minCount: 1, days: 30, exactSub: true, resolvedOnly: true, reopenSeparate: true }).expect(200);
    expect((await coord.get(q).expect(200)).body.repeat).toMatchObject({ isRepeat: false, inPeriod: 0 }); // none resolved yet
    expect((await coord.get('/api/settings/repeat-rules').expect(200)).body).toMatchObject({ minCount: 1, resolvedOnly: true });
  });
});
