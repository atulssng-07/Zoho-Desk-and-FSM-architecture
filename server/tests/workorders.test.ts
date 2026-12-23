/** Work Orders list: sort, page, counts, filters; Excel export; bulk assign. */
import ExcelJS from 'exceljs';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { tickets } from '../src/db/schema.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app);
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const skill = (await coord.post('/api/skills', { name: 'CCTV', category: 'CCTV' }).expect(201)).body;
  const cctv = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const cam = (await coord.post('/api/ticket-categories', { categoryName: 'Camera', parentId: cctv.id, defaultPriority: 'P3' }).expect(201)).body;
  const av = (await coord.post('/api/ticket-categories', { categoryName: 'AV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const proj = (await coord.post('/api/ticket-categories', { categoryName: 'Projector', parentId: av.id, defaultPriority: 'P3' }).expect(201)).body;
  const mk = async (name: string) => {
    const c = await makeCustomer({ customerName: name });
    const ct = await makeContact(c.id, { contactName: `Contact of ${name}` });
    const s = (await coord.post(`/api/customers/${c.id}/sites`, { siteName: `${name} HQ`, address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
    return { c, ct, s };
  };
  const zeta = await mk('Zeta Pharma');
  const alpha = await mk('Alpha School');
  const wo = async (who: typeof zeta, subject: string, priority: string, cat: { id: number }, sub: { id: number }, charge: number) =>
    (await coord.post('/api/tickets', { source: 'Phone', customerId: who.c.id, siteId: who.s.id, contactId: who.ct.id, categoryId: cat.id, subcategoryId: sub.id, subject, description: 'x', priority, chargeType: 'Visit charge', serviceCharge: charge, confirmDuplicate: true }).expect(201)).body;
  const t1 = await wo(zeta, 'Camera offline', 'P2', cctv, cam, 1500);
  const t2 = await wo(alpha, 'Projector dim', 'P1', av, proj, 800);
  const t3 = await wo(alpha, 'NVR beeping', 'P4', cctv, cam, 2500);
  return { app, coord, t1, t2, t3, cctv, av };
}

describe('work orders list', () => {
  it('sorts on the server, pages, counts per status, new columns and filters', async () => {
    const { coord, t1, t2, t3, cctv } = await setup();
    const ids = (b: { items: { id: number }[] }) => b.items.map((x) => x.id);
    const base = (await coord.get('/api/tickets?withCounts=1').expect(200)).body;
    expect(base.total).toBe(3);
    expect(base.counts).toEqual([{ status: 'New', n: 3 }]);
    expect(base.items[0]).toMatchObject({ contactName: expect.stringContaining('Contact of'), serviceCharge: expect.any(Number), siteCity: 'Dehradun', engineers: null, scheduledDate: null, updatedAt: expect.any(String) });
    // Alpha School (newest first within it), then Zeta Pharma
    expect(ids((await coord.get('/api/tickets?sort=customer&dir=asc').expect(200)).body)).toEqual([t3.id, t2.id, t1.id]);
    expect(ids((await coord.get('/api/tickets?sort=priority&dir=asc').expect(200)).body)).toEqual([t2.id, t1.id, t3.id]);
    expect(ids((await coord.get('/api/tickets?sort=serviceCharge&dir=desc').expect(200)).body)).toEqual([t3.id, t1.id, t2.id]);
    expect(ids((await coord.get('/api/tickets?sort=sla&dir=asc').expect(200)).body)).toHaveLength(3);
    // Paging
    const p1 = (await coord.get('/api/tickets?sort=priority&dir=asc&pageSize=10&page=1').expect(200)).body;
    expect(p1).toMatchObject({ total: 3, pages: 1, pageSize: 10 });
    await coord.get('/api/tickets?pageSize=5000').expect(422);
    await coord.get('/api/tickets?sort=nonsense').expect(422);
    // Category (incl. sub-categories)
    expect(ids((await coord.get(`/api/tickets?categoryId=${cctv.id}`).expect(200)).body).sort()).toEqual([t1.id, t3.id].sort());
    // Counts ignore the status filter, so the bar shows every status
    await db.update(tickets).set({ status: 'Cancelled', cancelReason: 'dup' }).where(eq(tickets.id, t3.id));
    const open = (await coord.get('/api/tickets?status=open&withCounts=1').expect(200)).body;
    expect(open.total).toBe(2);
    expect(open.counts.sort((a: { status: string }, b: { status: string }) => a.status.localeCompare(b.status))).toEqual([{ status: 'Cancelled', n: 1 }, { status: 'New', n: 2 }]);
  });

  it('exports to Excel with the same filters, or only the selected rows', async () => {
    const { coord, t1, t2 } = await setup();
    const parse = async (buf: Buffer) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as ArrayBuffer);
      return wb.getWorksheet('Work Orders')!;
    };
    const res = await coord.get('/api/tickets/export.xlsx?sort=priority&dir=asc').buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(res.headers['content-type']).toMatch(/spreadsheetml/);
    expect(res.headers['content-disposition']).toMatch(/work-orders-\d{4}-\d{2}-\d{2}\.xlsx/);
    const ws = await parse(res.body as Buffer);
    expect(String(ws.getCell(1, 1).value)).toMatch(/Work Orders/);
    expect(ws.getRow(4).getCell(1).value).toBe('Work Order');
    expect(ws.getRow(5).getCell(1).value).toBe(t2.ticketNo); // P1 first
    expect(ws.getRow(5).getCell(15).value).toBe(800);
    expect(ws.rowCount).toBe(7);
    const sel = await coord.get(`/api/tickets/export.xlsx?ids=${t1.id}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const ws2 = await parse(sel.body as Buffer);
    expect(ws2.rowCount).toBe(5);
    expect(ws2.getRow(5).getCell(1).value).toBe(t1.ticketNo);
  });

  it('bulk assign: assigns open ones, skips closed, needs write permission', async () => {
    const { app, coord, t1, t2, t3 } = await setup();
    await makeUser('agent', 'test-pass-123', true, 'Support Agent');
    const agent = await loggedIn(app, 'agent');
    await db.update(tickets).set({ status: 'Closed' }).where(eq(tickets.id, t3.id));
    const r = (await coord.post('/api/tickets/bulk-assign', { ids: [t1.id, t2.id, t3.id], agentId: agent.user.id }).expect(200)).body;
    expect(r.updated).toBe(2);
    expect(r.skipped).toEqual([{ id: t3.id, ticketNo: t3.ticketNo, reason: 'Closed' }]);
    const list = (await coord.get(`/api/tickets?agentId=${agent.user.id}`).expect(200)).body;
    expect(list.total).toBe(2);
    const t = (await coord.get(`/api/tickets/${t1.id}`).expect(200)).body;
    expect(t.timeline.some((x: { message: string }) => /Assigned to .*\(bulk\)/.test(x.message))).toBe(true);
    // Unassign
    expect((await coord.post('/api/tickets/bulk-assign', { ids: [t1.id], agentId: null }).expect(200)).body.updated).toBe(1);
    await coord.post('/api/tickets/bulk-assign', { ids: [], agentId: null }).expect(422);
    // Director reads but may not change
    await makeUser('dir', 'test-pass-123', true, 'Director');
    const dir = await loggedIn(app, 'dir');
    await dir.post('/api/tickets/bulk-assign', { ids: [t2.id], agentId: null }).expect(403);
  });
});
