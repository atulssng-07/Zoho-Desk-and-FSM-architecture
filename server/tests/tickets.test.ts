import { readFileSync } from 'node:fs';
/** 1.9 Ticket: data checks, coverage, SLA, duplicates, status workflow, timeline. */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { slaPolicies, tickets } from '../src/db/schema.js';
import { changeStatus, createTicket, getTicket } from '../src/tickets/tickets.service.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, pool, testApp, ZONE } from './helpers.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const dayOffset = (days: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function setup() {
  const { app } = testApp();
  const api = await loggedIn(app);
  const boss = await makeUser('boss');
  const customer = await makeCustomer({ customerName: 'IIT Roorkee' });
  const contact = await makeContact(customer.id, { contactName: 'Rakesh', mobile: '9876500001' });
  const site = (await api.post(`/api/customers/${customer.id}/sites`, {
    siteName: 'Main Campus', address: 'Haridwar Road', city: 'Roorkee', state: 'Uttarakhand', pincode: '247667', zoneId: ZONE.rishikesh, latitude: 29.86, longitude: 77.89,
  }).expect(201)).body;
  const site2 = (await api.post(`/api/customers/${customer.id}/sites`, {
    siteName: 'Hostel', address: 'Ganga Bhawan', city: 'Roorkee', state: 'Uttarakhand', pincode: '247667', zoneId: ZONE.rishikesh, latitude: 29.86, longitude: 77.89,
  }).expect(201)).body;
  const asset = (o: Record<string, unknown>) =>
    api.post(`/api/customers/${customer.id}/assets`, { siteId: site.id, category: 'CCTV', brand: 'Hikvision', modelNo: 'X1', status: 'Active', ...o }).expect(201).then((r) => r.body);
  const camOld = await asset({ serialNo: 'S1', installedOn: dayOffset(-800), warrantyEnd: dayOffset(-10) });
  const camNew = await asset({ serialNo: 'S2', installedOn: dayOffset(-30), warrantyEnd: dayOffset(300) });
  const otherSiteCam = await asset({ serialNo: 'S3', siteId: site2.id });

  const cat = async (categoryName: string, parentId: number | null, defaultPriority = 'P3') =>
    (await api.post('/api/ticket-categories', { categoryName, parentId, defaultPriority, isActive: true }).expect(201)).body;
  const cctv = await cat('CCTV', null);
  const noVideo = await cat('No video', cctv.id);
  const fire = await cat('Fire Alarm', null);
  const panel = await cat('Panel fault', fire.id);

  const rule = (priority: string, responseHrs: number, resolutionHrs: number, businessHoursOnly = true) => ({
    priority, responseHrs, resolutionHrs, businessHoursOnly, includeSaturday: false, escalateL1UserId: boss.id, escalateL2UserId: boss.id,
  });
  const std = (await api.post('/api/sla-policies', { policyName: 'Standard', rules: [rule('P1', 1, 4, false), rule('P2', 4, 24), rule('P3', 8, 48), rule('P4', 24, 72)] }).expect(201)).body;
  const prem = (await api.post('/api/sla-policies', { policyName: 'Premium', rules: [rule('P1', 1, 2, false), rule('P2', 2, 8), rule('P3', 4, 24), rule('P4', 8, 48)] }).expect(201)).body;

  const amc = (await api.post(`/api/customers/${customer.id}/amc`, {
    contractType: 'Comprehensive', startDate: dayOffset(-60), endDate: dayOffset(300), contractValue: 50000, categories: ['CCTV', 'Network'],
    siteIds: [site.id], pmVisitsPerYear: 4, partsCovered: true, renewalAlertDays: 30, isDraft: false, slaPolicyId: prem.id,
  }).expect(201)).body;

  const valid = (o: Record<string, unknown> = {}) => ({
    source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, assetIds: [camOld.id],
    categoryId: cctv.id, subcategoryId: noVideo.id, subject: 'Gate camera no video', description: 'Main gate camera shows no video since morning.',
    priority: 'P3', visitNeeded: true, ...o,
  });
  const add = (o: Record<string, unknown> = {}) => api.post('/api/tickets', valid(o));
  return { api, boss, customer, contact, site, site2, camOld, camNew, otherSiteCam, cctv, noVideo, fire, panel, std, prem, amc, valid, add };
}

describe('create ticket', () => {
  it('numbers WO-YYMM-0001, picks the AMC, AMC coverage and the AMC SLA policy', async () => {
    const { api, add, amc, prem } = await setup();
    const t = (await add().expect(201)).body;
    const yymm = `${TODAY.slice(2, 4)}${TODAY.slice(5, 7)}`;
    expect(t).toMatchObject({ ticketNo: `WO-${yymm}-0001`, status: 'New', amcId: amc.id, coverage: 'AMC', chargeType: 'Free (AMC)', slaPolicyId: prem.id });
    const second = (await add({ confirmDuplicate: true }).expect(201)).body;
    expect(second.ticketNo).toBe(`WO-${yymm}-0002`);
    const detail = (await api.get(`/api/tickets/${t.id}`).expect(200)).body;
    expect(detail.assets.map((a: { assetCode: string }) => a.assetCode)).toEqual(['AST-00001']);
    expect(detail.timeline[0].message).toMatch(/Work Order logged \(Phone\)/);
    expect(detail.slaStatus).toBe('On track');
  });

  it('continues monthly sequence from legacy TKT counter key (no reset/collision)', async () => {
    const { add } = await setup();
    const yymm = `${TODAY.slice(2, 4)}${TODAY.slice(5, 7)}`;
    await pool.query("insert into doc_counters (key, last) values ($1, 7) on conflict (key) do update set last = 7", [`TKT-${yymm}`]);
    const t = (await add().expect(201)).body;
    expect(t.ticketNo).toBe(`WO-${yymm}-0008`);
  });

  it('aborts creation if the counter returns no row', async () => {
    const { valid, boss } = await setup();
    await pool.query(`
      create function skip_wo_counter() returns trigger language plpgsql as $$ begin return null; end $$;
      create trigger skip_wo before insert on doc_counters for each row
        when (new.key like 'WO-%') execute function skip_wo_counter();
    `);
    try {
      await expect(createTicket(db, valid(), {
        userId: boss.id, timezone: 'Asia/Kolkata', today: TODAY, now: new Date(),
      })).rejects.toThrow('Invalid Work Order counter');
      expect((await pool.query('select id from tickets')).rows).toEqual([]);
    } finally {
      await pool.query('drop trigger skip_wo on doc_counters; drop function skip_wo_counter()');
    }
  });

  it('allocates concurrent numbers and finds both prefixes before and after manual conversion', async () => {
    const { api, add } = await setup();
    const legacy = (await add().expect(201)).body;
    const suffix = legacy.ticketNo.slice(3);
    const month = suffix.slice(0, 4);
    await pool.query('update tickets set ticket_no=$1 where id=$2', ['TKT-' + suffix, legacy.id]);
    const orders = await Promise.all(Array.from({ length: 6 }, () => add({ confirmDuplicate: true }).expect(201)));
    expect(orders.map(r => r.body.ticketNo).sort()).toEqual(
      [2, 3, 4, 5, 6, 7].map(n => `WO-${month}-000${n}`));
    for (const [query, actual] of [[legacy.ticketNo, 'TKT-' + suffix], [`TKT-${month}-0002`, `WO-${month}-0002`]]) {
      expect((await api.get('/api/tickets?q=' + query).expect(200)).body.items.map((t: { ticketNo: string }) => t.ticketNo)).toEqual([actual]);
      expect(JSON.stringify((await api.get('/api/search?q=' + query).expect(200)).body.groups)).toContain(actual);
    }
    const migration = readFileSync('server/scripts/convert_tkt_to_wo.sql', 'utf8');
    const client = await pool.connect();
    try {
      const second = orders[0]!.body;
      await client.query('update tickets set ticket_no=$1 where id=$2', [legacy.ticketNo, second.id]);
      await expect(client.query(migration)).rejects.toThrow('collision');
      await client.query('ROLLBACK');
      await client.query('update tickets set ticket_no=$1 where id=$2', [second.ticketNo, second.id]);
      const snapshot = async () => (await client.query('select * from ticket_activities order by id')).rows;
      const before = await snapshot();
      await client.query('insert into doc_counters (key,last) values ($1, 12)', ['TKT-' + month]);
      await client.query(migration.replace('COMMIT;', 'ROLLBACK;'));
      expect((await client.query('select ticket_no from tickets where id=$1', [legacy.id])).rows[0].ticket_no).toBe('TKT-' + suffix);
      await client.query(migration);
      expect((await client.query('select last from doc_counters where key=$1', ['WO-' + month])).rows[0].last).toBe(12);
      await client.query('update doc_counters set last=18 where key=$1', ['WO-' + month]);
      await client.query(migration);
      expect(await snapshot()).toEqual(before);
      expect((await api.get('/api/tickets/' + legacy.id)).body.ticketNo).toBe(legacy.ticketNo);
      expect((await add({ confirmDuplicate: true }).expect(201)).body.ticketNo).toBe(`WO-${month}-0019`);
    } finally {
      client.release(true);
    }
  });

  it('asset in warranty -> Warranty; no AMC for the category -> Chargeable needs charge', async () => {
    const { add, camNew, fire, panel, std } = await setup();
    expect((await add({ assetIds: [camNew.id] }).expect(201)).body).toMatchObject({ coverage: 'Warranty', chargeType: 'Free (Warranty)' });
    const res = await add({ assetIds: [], categoryId: fire.id, subcategoryId: panel.id }).expect(422);
    expect(res.body.fields).toMatchObject({ chargeType: expect.any(String), serviceCharge: expect.any(String) });
    const ok = (await add({ assetIds: [], categoryId: fire.id, subcategoryId: panel.id, chargeType: 'Visit charge', serviceCharge: 750 }).expect(201)).body;
    // The site has an AMC (for CCTV), so it is linked, but it doesn't cover Fire Alarm
    expect(ok).toMatchObject({ coverage: 'Chargeable', chargeType: 'Visit charge', serviceCharge: 750 });
    expect(ok.slaPolicyId).not.toBe(std.id); // AMC's policy still applies to the SLA
  });

  it('Charge Type list is editable: an added type is accepted, unknown or Free types are refused when chargeable', async () => {
    const { add, fire, panel } = await setup();
    const { app } = testApp();
    await makeUser('nitin', 'test-pass-123', true, 'Admin');
    const admin = await loggedIn(app, 'nitin');
    const base = { assetIds: [], categoryId: fire.id, subcategoryId: panel.id, serviceCharge: 500 };
    expect((await add({ ...base, chargeType: 'Per hour' }).expect(422)).body.fields).toHaveProperty('chargeType');
    expect((await add({ ...base, chargeType: 'Free (AMC)' }).expect(422)).body.fields).toHaveProperty('chargeType');
    await admin.post('/api/options/chargeTypes', { value: 'Per hour' }).expect(201);
    expect((await admin.get('/api/meta').expect(200)).body.chargeTypes).toEqual(['Visit charge', 'Quoted', 'Per hour']);
    expect((await add({ ...base, chargeType: 'Per hour' }).expect(201)).body).toMatchObject({ coverage: 'Chargeable', chargeType: 'Per hour' });
  });

  it('coverage override needs a reason and goes to the timeline', async () => {
    const { api, add } = await setup();
    const res = await add({ coverage: 'Chargeable', chargeType: 'Quoted', serviceCharge: 2000 }).expect(422);
    expect(res.body.fields.coverageReason).toMatch(/works out as AMC/);
    const t = (await add({ coverage: 'Chargeable', coverageReason: 'Damage by customer, not covered', chargeType: 'Quoted', serviceCharge: 2000, confirmDuplicate: true }).expect(201)).body;
    expect(t).toMatchObject({ coverage: 'Chargeable', coverageOverridden: true, chargeType: 'Quoted' });
    const detail = (await api.get(`/api/tickets/${t.id}`)).body;
    expect(detail.timeline.map((a: { message: string }) => a.message).join(' ')).toMatch(/Coverage changed from AMC to Chargeable\. Reason: Damage by customer/);
  });

  it('site, contact, assets must belong to the customer; sub-category to the category', async () => {
    const { add, otherSiteCam, fire, noVideo } = await setup();
    const other = await makeCustomer();
    const otherContact = await makeContact(other.id);
    const res = await add({ contactId: otherContact.id, assetIds: [otherSiteCam.id], categoryId: fire.id, subcategoryId: noVideo.id, subject: 'x'.repeat(121), description: ' ', source: 'Fax', priority: 'P9', callerMobile: '123' }).expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(['assetIds', 'callerMobile', 'chargeType', 'contactId', 'description', 'priority', 'serviceCharge', 'source', 'subcategoryId', 'subject']);
    const otherSite = await add({ customerId: other.id }).expect(422);
    expect(otherSite.body.fields.siteId).toBeDefined();
  });

  it('duplicate warning within 48 hours, with the open ticket listed', async () => {
    const { add } = await setup();
    const first = (await add().expect(201)).body;
    const res = await add().expect(409);
    expect(res.body.duplicates.map((d: { ticketNo: string }) => d.ticketNo)).toEqual([first.ticketNo]);
    await add({ confirmDuplicate: true }).expect(201);
  });

  it('no SLA policy gives a clear message', async () => {
    const { add } = await setup();
    await db.update(slaPolicies).set({ deletedAt: new Date() });
    expect((await add().expect(409)).body.error).toMatch(/No default SLA policy/);
  });
});

describe('SLA on tickets', () => {
  it('24x7 P1 due times; priority change recalculates from creation and is logged', async () => {
    const { api, add } = await setup();
    const t = (await add({ priority: 'P1' }).expect(201)).body;
    const created = new Date(t.createdAt).getTime();
    expect(new Date(t.responseDueAt).getTime() - created).toBe(3_600_000); // Premium P1: 1 h
    expect(new Date(t.resolutionDueAt).getTime() - created).toBe(2 * 3_600_000);
    const detail = (await api.get(`/api/tickets/${t.id}`)).body;
    const body = { ...detail, priority: 'P3', customerId: undefined };
    const upd = (await api.put(`/api/tickets/${t.id}`, body).expect(200)).body;
    expect(upd.priority).toBe('P3');
    expect(new Date(upd.resolutionDueAt).getTime()).toBeGreaterThan(new Date(t.resolutionDueAt).getTime());
    const after = (await api.get(`/api/tickets/${t.id}`)).body;
    expect(after.timeline[0].message).toMatch(/Priority changed from P1 to P3/);
  });

  it('clock pauses in On Hold: Customer only', async () => {
    const { valid, boss } = await setup();
    const ctx = (now: string) => ({ userId: boss.id, timezone: 'Asia/Kolkata', today: TODAY, now: new Date(now) });
    const t = await createTicket(db, valid({ priority: 'P1' }), ctx('2026-12-07T10:00:00+05:30'));
    expect(t.resolutionDueAt).toEqual(new Date('2026-12-07T12:00:00+05:30'));
    await changeStatus(db, t.id, { status: 'Acknowledged' }, ctx('2026-12-07T10:15:00+05:30'));
    await changeStatus(db, t.id, { status: 'On Hold: Customer', note: 'Waiting for site access' }, ctx('2026-12-07T10:30:00+05:30'));
    const back = await changeStatus(db, t.id, { status: 'In Progress' }, ctx('2026-12-07T11:30:00+05:30'));
    expect(back.slaPausedMinutes).toBe(60);
    expect(back.resolutionDueAt).toEqual(new Date('2026-12-07T13:00:00+05:30'));
    expect(back.firstResponseAt).toEqual(new Date('2026-12-07T10:15:00+05:30'));
    // Material hold does not pause
    await changeStatus(db, t.id, { status: 'On Hold: Material' }, ctx('2026-12-07T11:40:00+05:30'));
    const m = await changeStatus(db, t.id, { status: 'In Progress' }, ctx('2026-12-07T12:40:00+05:30'));
    expect(m.slaPausedMinutes).toBe(60);
    // Resolved after the due time -> Breached, frozen
    const r = await changeStatus(db, t.id, { status: 'Resolved', resolutionType: 'Fixed on site', resolutionNotes: 'Replaced the PoE switch port' }, ctx('2026-12-07T13:30:00+05:30'));
    expect(r.slaStatus).toBe('Breached');
  });
});

describe('status workflow', () => {
  it('follows the allowed moves; resolve needs type and notes; close needs feedback', async () => {
    const { api, add } = await setup();
    const t = (await add().expect(201)).body;
    const move = (status: string, o: Record<string, unknown> = {}) => api.post(`/api/tickets/${t.id}/status`, { status, ...o });
    expect((await move('Closed').expect(409)).body.error).toMatch(/can't move from New to Closed/);
    expect((await move('Acknowledged').expect(200)).body.firstResponseAt).toBeTruthy();
    expect((await move('Resolved').expect(422)).body.fields).toMatchObject({ resolutionType: expect.any(String), resolutionNotes: expect.any(String) });
    await move('Resolved', { resolutionType: 'Fixed remotely', resolutionNotes: 'Rebooted the NVR remotely' }).expect(200);
    expect((await move('Closed').expect(409)).body.error).toMatch(/never closes without feedback/);
    await api.post(`/api/tickets/${t.id}/feedback`, { rating: 6 }).expect(422);
    await api.post(`/api/tickets/${t.id}/feedback`, { rating: 5, comment: 'Quick fix' }).expect(200);
    const closed = (await move('Closed').expect(200)).body;
    expect(closed.closedAt).toBeTruthy();
    await api.put(`/api/tickets/${t.id}`, {}).expect(409);
  });

  it('reopen within 7 days adds to reopen count and needs a reason; after 7 days it is refused', async () => {
    const { api, add } = await setup();
    const t = (await add().expect(201)).body;
    const move = (status: string, o: Record<string, unknown> = {}) => api.post(`/api/tickets/${t.id}/status`, { status, ...o });
    await move('Resolved', { resolutionType: 'Fixed remotely', resolutionNotes: 'Reset the camera' }).expect(200);
    await api.post(`/api/tickets/${t.id}/feedback`, { rating: 4 }).expect(200);
    await move('Closed').expect(200);
    expect((await move('In Progress').expect(422)).body.fields.note).toBeDefined();
    const re = (await move('In Progress', { note: 'Camera went off again' }).expect(200)).body;
    expect(re).toMatchObject({ reopenCount: 1, closedAt: null, feedbackAt: null, resolutionType: null });

    await move('Resolved', { resolutionType: 'Fixed on site', resolutionNotes: 'Replaced cable' }).expect(200);
    await api.post(`/api/tickets/${t.id}/feedback`, { rating: 5 }).expect(200);
    await move('Closed').expect(200);
    await db.update(tickets).set({ closedAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(tickets.id, t.id));
    expect((await move('In Progress', { note: 'Again not working' }).expect(409)).body.error).toMatch(/Related Work Order/);
    expect((await getTicket(db, t.id)).reopenCount).toBe(1);
  });

  it('cancel needs a reason; a cancelled ticket cannot change', async () => {
    const { api, add } = await setup();
    const t = (await add().expect(201)).body;
    await api.post(`/api/tickets/${t.id}/status`, { status: 'Cancelled' }).expect(422);
    const c = (await api.post(`/api/tickets/${t.id}/status`, { status: 'Cancelled', note: 'Duplicate of an earlier call' }).expect(200)).body;
    expect(c.firstResponseAt).toBeNull();
    expect((await api.post(`/api/tickets/${t.id}/status`, { status: 'In Progress' }).expect(409)).body.error).toMatch(/Cancelled work order cannot be changed/);
    const detail = (await api.get(`/api/tickets/${t.id}`)).body;
    expect(detail.timeline[0].message).toMatch(/Reason: Duplicate of an earlier call/);
  });
});

describe('timeline, lists and lookups', () => {
  it('notes, assignment log, list filters, customer search by mobile or site', async () => {
    const { api, add, boss, customer } = await setup();
    const t = (await add({ agentId: boss.id }).expect(201)).body;
    await api.post(`/api/tickets/${t.id}/activities`, { activityType: 'Call', message: 'Called Rakesh, will check by 4 pm' }).expect(201);
    await api.post(`/api/tickets/${t.id}/activities`, { activityType: 'Status change', message: 'x' }).expect(422);
    const detail = (await api.get(`/api/tickets/${t.id}`)).body;
    expect(detail.timeline.map((a: { activityType: string }) => a.activityType)).toEqual(['Call', 'Assignment', 'System']);

    expect((await api.get('/api/tickets?status=open').expect(200)).body.total).toBe(1);
    expect((await api.get('/api/tickets?status=closed').expect(200)).body.total).toBe(0);
    expect((await api.get(`/api/tickets?agentId=${boss.id}&q=gate`).expect(200)).body.items[0].ticketNo).toBe(t.ticketNo);
    expect((await api.get('/api/tickets?sla=Breached').expect(200)).body.total).toBe(0);
    await api.get('/api/tickets?status=Nope').expect(422);

    const byMobile = (await api.get('/api/tickets/find-customer?q=98765 00001').expect(200)).body;
    expect(byMobile.map((c: { id: number }) => c.id)).toEqual([customer.id]);
    expect((await api.get('/api/tickets/find-customer?q=Hostel').expect(200)).body).toHaveLength(1);
    const cust = (await api.get(`/api/customers/${customer.id}`).expect(200)).body;
    expect(cust.counts.openTickets).toBe(1);
  });

  it('coverage preview for the form', async () => {
    const { api, customer, site, cctv, camNew, amc } = await setup();
    const res = (await api.post('/api/tickets/coverage', { customerId: customer.id, siteId: site.id, categoryId: cctv.id, assetIds: [camNew.id] }).expect(200)).body;
    expect(res).toMatchObject({ autoCoverage: 'Warranty', amcId: amc.id, warrantyAssets: ['AST-00002'] });
    expect(res.amcOptions[0]).toMatchObject({ contractNo: amc.contractNo, covers: true });
  });
});
