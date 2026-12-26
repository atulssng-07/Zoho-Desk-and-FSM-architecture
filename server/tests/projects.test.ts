/** ERPNext Projects: sync (no duplicates, no blanking), search, project on work orders (mismatch rules), list filter, Project 360°, permissions. */
import { describe, expect, it, vi } from 'vitest';
import { upsertProject } from '../src/erpnext/sync.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

// Deterministic working day (Monday 11:30 IST, >= PostgreSQL clock) and upcoming non-working day (Saturday).
const WORKING_NOW = new Date('2026-12-28T06:00:00.000Z');
const SCHEDULE_DATE = '2026-12-28';
const NON_WORKING_DATE = '2027-01-02'; // Saturday

async function setup() {
  const { app, erp } = testApp();
  const coord = await loggedIn(app);
  const customer = await makeCustomer({ customerName: 'Woodstock School' });
  const other = await makeCustomer({ customerName: 'Welham Boys School' });
  const contact = await makeContact(customer.id, { contactName: 'Rakesh Kumar', mobile: '9876500001' });
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Hostel', address: 'Landour', city: 'Mussoorie', state: 'Uttarakhand', pincode: '248179', zoneId: ZONE.dehradun }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const skill = (await coord.post('/api/skills', { name: 'AV', category: 'AV' }).expect(201)).body;
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'AV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'Projector', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const rahul = (await coord.post('/api/engineers', { engineerName: 'Rahul Negi', erpnextEmployeeId: 'E1', mobile: '9000000001', baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 3 }], maxJobsPerDay: 3, canLead: true }).expect(201)).body;
  erp.state.docs.Project = {
    'PROJ-0001': { project_name: 'Woodstock Smart Classroom', status: 'Open', customer: customer.erpnextId, expected_start_date: '2026-01-01', expected_end_date: '2026-12-31', notes: '<p>Phase 1 <b>AV</b></p>', is_active: 'Yes', modified: '2026-12-01 10:00:00' },
    'PROJ-0002': { project_name: 'Welham Conference Room', status: 'Open', customer: other.erpnextId, modified: '2026-12-02 10:00:00' },
    'PROJ-0003': { project_name: 'Internal Network Upgrade', status: 'Completed', customer: '', modified: '2026-12-03 10:00:00' },
  };
  const wo = (extra: Record<string, unknown>) =>
    coord.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id, subject: 'Projector off', description: 'No display', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true, ...extra });
  return { app, erp, coord, customer, other, site, cat, sub, rahul, wo };
}

describe('ERPNext projects', () => {
  it('sync, search, project on work orders, mismatch rules, list filter, Project 360°', async () => {
    vi.useFakeTimers({ now: WORKING_NOW, toFake: ['Date'] });
    try {
    const { app, erp, coord, customer, rahul, wo } = await setup();
    // Sync (same ERPNext connection as the customer sync)
    const s = (await coord.post('/api/projects/sync').expect(200)).body;
    expect(s).toMatchObject({ status: 'success', created: 3, updated: 0 });
    expect((await coord.post('/api/projects/sync').expect(200)).body).toMatchObject({ status: 'success', created: 0 }); // incremental, no duplicates
    const list = (await coord.get('/api/projects?sort=name').expect(200)).body;
    expect(list.items.map((p: { name: string }) => p.name)).toEqual(['PROJ-0003', 'PROJ-0002', 'PROJ-0001']);
    expect(list.sync).toMatchObject({ status: 'success' });
    // Empty values from ERPNext never blank out what is stored
    await upsertProject(db, { name: 'PROJ-0001', project_name: '', status: '', expected_end_date: null });
    const p1 = (await coord.get('/api/projects?q=PROJ-0001').expect(200)).body.items[0];
    expect(p1).toMatchObject({ projectName: 'Woodstock Smart Classroom', status: 'Open', customerId: customer.id, expectedEnd: '2026-12-31' });

    // Search: the customer's projects; all projects on request; an exact new ID is read from ERPNext once
    expect((await coord.get(`/api/projects/search?customerId=${customer.id}`).expect(200)).body.items.map((p: { name: string }) => p.name)).toEqual(['PROJ-0001']);
    expect((await coord.get(`/api/projects/search?customerId=${customer.id}&all=1`).expect(200)).body.items).toHaveLength(3);
    expect((await coord.get('/api/projects/search?q=welham').expect(200)).body.items.map((p: { name: string }) => p.name)).toEqual(['PROJ-0002']);
    erp.state.docs.Project!['PROJ-0009'] = { project_name: 'New Lab', status: 'Open', customer: customer.erpnextId };
    expect((await coord.get('/api/projects/search?q=PROJ-0009').expect(200)).body).toMatchObject({ fetchedFromErpnext: true, items: [{ name: 'PROJ-0009', projectName: 'New Lab' }] });

    // Work orders: optional; own customer's project; another customer's needs a reason; no-customer project is fine
    const plain = (await wo({}).expect(201)).body;
    expect(plain.projectId).toBeNull();
    const t1 = (await wo({ projectId: 'PROJ-0001' }).expect(201)).body;
    expect(t1).toMatchObject({ projectId: 'PROJ-0001', projectMismatchReason: '' });
    expect((await wo({ projectId: 'NOPE' }).expect(422)).body.fields).toHaveProperty('projectId');
    expect((await wo({ projectId: 'PROJ-0002' }).expect(422)).body.fields.projectMismatchReason).toMatch(/belongs to Welham Boys School/);
    const t2 = (await wo({ projectId: 'PROJ-0002', projectMismatchReason: 'Equipment shared between campuses' }).expect(201)).body;
    expect(t2).toMatchObject({ projectId: 'PROJ-0002', projectMismatchReason: 'Equipment shared between campuses' });
    expect((await wo({ projectId: 'PROJ-0003' }).expect(201)).body.projectId).toBe('PROJ-0003');
    const detail = (await coord.get(`/api/tickets/${t2.id}`).expect(200)).body;
    expect(detail.timeline.some((a: { message: string }) => /Project: PROJ-0002 .*belongs to Welham Boys School; reason: Equipment shared/.test(a.message))).toBe(true);
    // Editing without sending the field keeps the project
    await coord.put(`/api/tickets/${t1.id}`, { ...detail, ...(await coord.get(`/api/tickets/${t1.id}`)).body, projectId: undefined, confirmDuplicate: true }).expect(200);
    expect((await coord.get(`/api/tickets/${t1.id}`)).body.projectId).toBe('PROJ-0001');

    // Work order list: filter and search by project
    expect((await coord.get('/api/tickets?projectId=PROJ-0001&status=all').expect(200)).body.items.map((t: { id: number }) => t.id)).toEqual([t1.id]);
    expect((await coord.get('/api/tickets?projectId=none&status=all').expect(200)).body.items.map((t: { id: number }) => t.id)).toEqual([plain.id]);
    const byName = (await coord.get('/api/tickets?q=Smart%20Classroom&status=all').expect(200)).body.items;
    expect(byName).toEqual([expect.objectContaining({ id: t1.id, projectName: 'Woodstock Smart Classroom' })]);

    // A visit with an engineer, under PROJ-0001 (non-working day still warns with 409; deterministic Monday succeeds)
    const call = (await coord.post('/api/calls', { ticketId: t1.id, callType: 'Complaint' }).expect(201)).body;
    await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: NON_WORKING_DATE, slotStart: '10:00', slotEnd: '12:00', leadEngineerId: rahul.id, helperIds: [], skillOverrideReason: 'Only engineer' }).expect(409);
    await coord.put(`/api/calls/${call.id}/schedule`, { scheduledDate: SCHEDULE_DATE, slotStart: '10:00', slotEnd: '12:00', leadEngineerId: rahul.id, helperIds: [], skillOverrideReason: 'Only engineer' }).expect(200);
    expect((await coord.get(`/api/calls/${call.id}`).expect(200)).body.ticket).toMatchObject({ projectId: 'PROJ-0001', projectName: 'Woodstock Smart Classroom' }); // visit shows the project

    // Project card on the work order
    const card = (await coord.get(`/api/tickets/${t1.id}/project`).expect(200)).body;
    expect(card).toMatchObject({ name: 'PROJ-0001', customerName: 'Woodstock School', stats: { workOrders: 1, completed: 0, pending: 1, visits: 1, engineers: 'Rahul Negi' }, canReport: true });

    // Project 360°
    const pid = p1.id;
    const d = (await coord.get(`/api/projects/${pid}/dashboard?range=all`).expect(200)).body;
    expect(d.header).toMatchObject({ title: 'Woodstock Smart Classroom', code: 'PROJ-0001', typeLabel: 'Project', status: 'Open' });
    expect(d.project.notes).toBe('Phase 1 AV');
    const k = (key: string) => d.kpis.find((x: { key: string }) => x.key === key)?.value;
    expect([k('wo'), k('woAll'), k('woOpen'), k('woPending'), k('visits'), k('engineers')]).toEqual([1, 1, 0, 1, 1, 1]); // scheduled visit: Visit Required = pending
    const eng = (await coord.get(`/api/projects/${pid}/analysis?section=engineers&range=all`).expect(200)).body.rows;
    expect(eng).toEqual([expect.objectContaining({ name: 'Rahul Negi', assigned: 1, completed: 0, pending: 1, visits: 1 })]); // not credited as completed
    const cust = (await coord.get(`/api/projects/${pid}/analysis?section=customers&range=all`).expect(200)).body.rows;
    expect(cust).toEqual([expect.objectContaining({ name: 'Woodstock School', workOrders: 1, completed: 0, pending: 1, visits: 1 })]);
    const wos = (await coord.get(`/api/projects/${pid}/analysis?section=workorders&range=all`).expect(200)).body;
    expect(wos).toMatchObject({ total: 1, rows: [expect.objectContaining({ ticketNo: t1.ticketNo, engineers: 'Rahul Negi', category: 'AV', subcategory: 'Projector' })] });
    const tl = (await coord.get(`/api/projects/${pid}/dashboard/timeline?range=all`).expect(200)).body.events;
    expect(tl.some((e: { title: string; site: string }) => e.title === 'Engineer assigned' && e.site === 'Woodstock School · Hostel')).toBe(true);
    expect(tl.every((e: { ref: string }) => !e.ref || e.ref === t1.ticketNo || e.ref === call.callNo)).toBe(true);
    // Customer dashboard shows the customer's projects
    const cd = (await coord.get(`/api/customers/${customer.id}/dashboard?range=all`).expect(200)).body;
    expect(cd.connections.flatMap((g: { items: unknown[] }) => g.items)).toContainEqual(expect.objectContaining({ key: 'projects', count: 2 }));
    void app;
    } finally {
      vi.useRealTimers();
    }
  });

  it('permissions and the "project required" setting', async () => {
    const { app, coord, wo } = await setup();
    await coord.post('/api/projects/sync').expect(200);
    const pid = (await coord.get('/api/projects?q=PROJ-0001')).body.items[0].id;
    await makeUser('eng', 'test-pass-123', true, 'Engineer');
    const eng = await loggedIn(app, 'eng');
    await eng.post('/api/projects/sync').expect(403);
    await eng.get(`/api/projects/${pid}/dashboard`).expect(403); // no Report on Project
    await eng.get('/api/projects').expect(200); // Read
    // Support Agent may pick their customer's project, not another customer's (needs Write on Project)
    await makeUser('agent', 'test-pass-123', true, 'Support Agent');
    const agent = await loggedIn(app, 'agent');
    const base = (await wo({}).expect(201)).body;
    const body = { source: 'Phone', customerId: base.customerId, siteId: base.siteId, contactId: base.contactId, categoryId: base.categoryId, subcategoryId: base.subcategoryId, subject: 'x', description: 'y', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true };
    expect((await agent.post('/api/tickets', { ...body, projectId: 'PROJ-0002', projectMismatchReason: 'Shared kit' }).expect(422)).body.fields.projectId).toMatch(/needs Write on Project/);
    const mine = (await agent.post('/api/tickets', { ...body, projectId: 'PROJ-0001' }).expect(201)).body;
    // …and may not change it afterwards
    const cur = (await agent.get(`/api/tickets/${mine.id}`)).body;
    expect((await agent.put(`/api/tickets/${mine.id}`, { ...cur, projectId: null, confirmDuplicate: true }).expect(422)).body.fields.projectId).toMatch(/Write on Project/);
    // Admin makes the project required
    await coord.put('/api/settings/projects', { required: true, allowMismatch: true }).expect(403);
    await makeUser('admin', 'test-pass-123', true, 'Admin');
    const admin = await loggedIn(app, 'admin');
    await admin.put('/api/settings/projects', { required: true, allowMismatch: false }).expect(200);
    expect((await wo({}).expect(422)).body.fields.projectId).toMatch(/required/);
    expect((await wo({ projectId: 'PROJ-0002', projectMismatchReason: 'Shared kit' }).expect(422)).body.fields.projectId).toMatch(/belongs to Welham/);
  });
});
