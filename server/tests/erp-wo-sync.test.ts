/**
 * ERPNext two-way work order sync — Phase 1 (HelpDesk Pro → ERPNext Maintenance Visit):
 * prepare, create, update, no duplicates (retry, lost answer, double run), submit on resolve,
 * Closed after submit, conflicts kept for review, ERPNext down + retry, skipped / failed rules,
 * initial sync preview + confirm, permissions.
 */
import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const MV = 'Maintenance Visit';

async function setup() {
  const { app, erp } = testApp();
  await makeUser('admin', 'test-pass-123', true, 'Admin');
  const admin = await loggedIn(app, 'admin');
  const coord = await loggedIn(app); // Service Coordinator: Sync Log read only
  const customer = await makeCustomer({ customerName: 'ABC School' });
  erp.state.docs.Customer = { [customer.erpnextId!]: { customer_name: 'ABC School' } };
  erp.state.customers.push({ name: customer.erpnextId!, customer_name: 'ABC School', disabled: 0 });
  const contact = await makeContact(customer.id, { contactName: 'Rakesh Kumar', mobile: '9876500001' });
  const site = (await admin.post(`/api/customers/${customer.id}/sites`, { siteName: 'Main Campus', address: 'Rajpur Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: admin.user.id, escalateL2UserId: admin.user.id });
  await admin.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const skill = (await admin.post('/api/skills', { name: 'CCTV', category: 'CCTV' }).expect(201)).body;
  const cat = (await admin.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const sub = (await admin.post('/api/ticket-categories', { categoryName: 'Camera offline', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const rahul = (await admin.post('/api/engineers', { engineerName: 'Rahul Negi', erpnextEmployeeId: 'HR-EMP-0001', mobile: '9000000001', baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 3 }], maxJobsPerDay: 3, canLead: true }).expect(201)).body;
  erp.state.docs['Sales Person'] = { 'Rahul Negi SP': { employee: 'HR-EMP-0001', enabled: 1, is_group: 0 }, 'Service Team': { employee: '', enabled: 1, is_group: 0 } };
  erp.state.docs.Company = { 'Dreamzcraft Infomatics Pvt. Ltd.': {} };
  erp.state.docs[MV] = {};
  const wo = (extra: Record<string, unknown> = {}) =>
    admin.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id, subject: 'Camera 4 offline', description: 'No video since morning', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true, ...extra });
  /** A work order for another customer (its own site and contact). */
  const woFor = async (cust: { id: number }, subject: string) => {
    const ct = await makeContact(cust.id, { contactName: `Guest ${subject}` });
    const st = (await admin.post(`/api/customers/${cust.id}/sites`, { siteName: `Site ${subject}`, address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
    return (await wo({ customerId: cust.id, siteId: st.id, contactId: ct.id, subject }).expect(201)).body;
  };
  const visits = () => Object.entries(erp.state.docs[MV] ?? {}).map(([name, d]) => ({ name, ...d }) as Record<string, unknown>);
  const run = async () => (await admin.post('/api/erp-wo-sync/run').expect(200)).body;
  const info = async (id: number) => (await admin.get(`/api/tickets/${id}/erp-sync`).expect(200)).body;
  const enable = async () => {
    await admin.post('/api/erp-wo-sync/prepare').expect(200);
    await admin.put('/api/erp-wo-sync/settings', { company: 'Dreamzcraft Infomatics Pvt. Ltd.', salesPerson: 'Service Team', maintenanceType: 'Breakdown', enabled: true }).expect(200);
  };
  return { app, erp, admin, coord, customer, contact, site, cat, sub, rahul, wo, woFor, visits, run, info, enable };
}

describe('ERPNext work order sync — HelpDesk Pro → ERPNext', () => {
  it('prepares ERPNext, creates and updates one visit per work order, submits on resolve, never duplicates', async () => {
    const { erp, admin, rahul, wo, visits, run, info, enable } = await setup();

    // Cannot switch on before ERPNext is prepared
    expect((await admin.put('/api/erp-wo-sync/settings', { company: 'X', salesPerson: 'Y', enabled: true }).expect(400)).body.error).toMatch(/prepare ERPNext/);
    const prep = (await admin.get('/api/erp-wo-sync/prepare').expect(200)).body;
    expect(prep.missing).toBeGreaterThan(20);
    expect(prep.companies).toEqual(['Dreamzcraft Infomatics Pvt. Ltd.']);
    expect(prep.salesPersons.map((s: { name: string }) => s.name)).toEqual(['Rahul Negi SP', 'Service Team']);

    const old = (await wo({ subject: 'Old complaint' }).expect(201)).body; // before the sync starts
    await new Promise((r) => setTimeout(r, 30));
    await enable();
    const cf = Object.values(erp.state.docs['Custom Field'] ?? {});
    expect(cf.length).toBe(prep.missing);
    expect(cf.find((f) => f.fieldname === 'custom_hdp_status')).toMatchObject({ dt: MV, fieldtype: 'Select', allow_on_submit: 1 });
    expect(cf.find((f) => f.fieldname === 'custom_hdp_section')).not.toHaveProperty('allow_on_submit');
    expect((await admin.post('/api/erp-wo-sync/prepare').expect(200)).body.created).toEqual([]); // repeat: nothing added twice

    // A new work order → one Draft Maintenance Visit
    const t = (await wo().expect(201)).body;
    let r = await run();
    expect(r).toMatchObject({ processed: 1, created: 1, failed: 0 });
    expect(visits()).toHaveLength(1);
    const v = visits()[0]!;
    expect(v).toMatchObject({
      customer: expect.stringMatching(/^CUST-/), company: 'Dreamzcraft Infomatics Pvt. Ltd.', maintenance_type: 'Breakdown', completion_status: 'Partially Completed', docstatus: 0,
      custom_hdp_work_order: t.ticketNo, custom_hdp_status: 'New', custom_hdp_priority: 'P3', custom_hdp_subject: 'Camera 4 offline', custom_hdp_category: 'CCTV', custom_hdp_subcategory: 'Camera offline',
      custom_hdp_site: 'Main Campus', custom_hdp_source: 'HelpDesk Pro', mntc_date: TODAY, contact_mobile: '9876500001',
    });
    expect((v.purposes as Record<string, unknown>[])[0]).toMatchObject({ service_person: 'Service Team', work_done: expect.stringContaining(t.ticketNo) });
    expect(await info(t.id)).toMatchObject({ status: 'synced', mvName: v.name, url: expect.stringContaining(`/app/maintenance-visit/${v.name as string}`) });
    expect(await info(old.id)).toMatchObject({ status: 'not-synced', mvName: null }); // older work orders wait for the initial sync

    // Nothing changed → nothing sent; a change → the same visit is updated
    expect((await run()).processed).toBe(0);
    await admin.post(`/api/tickets/${t.id}/status`, { status: 'Acknowledged' }).expect(200);
    const call = (await admin.post('/api/calls', { ticketId: t.id, callType: 'Complaint' }).expect(201)).body;
    await admin.put(`/api/calls/${call.id}/schedule`, { scheduledDate: TODAY, slotStart: '10:00', slotEnd: '12:00', leadEngineerId: rahul.id, helperIds: [], skillOverrideReason: 'Only engineer', confirmWarnings: true }).expect(200);
    r = await run();
    expect(r).toMatchObject({ processed: 1, updated: 1, created: 0 });
    expect(visits()).toHaveLength(1);
    expect(visits()[0]).toMatchObject({ custom_hdp_status: 'Visit Required', custom_hdp_engineer: 'Rahul Negi', custom_hdp_visit_date: TODAY });
    expect((visits()[0]!.purposes as Record<string, unknown>[])[0]).toMatchObject({ service_person: 'Rahul Negi SP', name: expect.any(String) }); // the engineer's Sales Person, same row

    // Resolved → submitted, Fully Completed; Closed after submit → only our fields change
    await admin.post(`/api/tickets/${t.id}/status`, { status: 'Resolved', resolutionType: 'Fixed remotely', resolutionNotes: 'Rebooted the NVR and re-added camera 4' }).expect(200);
    expect((await run()).failed).toBe(0);
    expect(visits()[0]).toMatchObject({ docstatus: 1, completion_status: 'Fully Completed', custom_hdp_status: 'Resolved', custom_hdp_resolution: 'Rebooted the NVR and re-added camera 4' });
    expect((visits()[0]!.purposes as Record<string, unknown>[])[0]).toMatchObject({ work_done: 'Rebooted the NVR and re-added camera 4' });
    await admin.post(`/api/tickets/${t.id}/feedback`, { rating: 5, comment: 'Quick fix, thanks' }).expect(200);
    await admin.post(`/api/tickets/${t.id}/status`, { status: 'Closed' }).expect(200);
    expect((await run())).toMatchObject({ updated: 1, failed: 0 });
    expect(visits()[0]).toMatchObject({ docstatus: 1, custom_hdp_status: 'Closed', custom_hdp_remarks: 'Quick fix, thanks' });
    expect(await info(t.id)).toMatchObject({ status: 'synced', submitted: true });
    expect(visits()).toHaveLength(1);

    // Lost answer / crash after ERPNext created the visit: the next run links it, never a second one
    const t2 = (await wo({ subject: 'NVR beeping' }).expect(201)).body;
    erp.state.docs[MV]!['MAT-MVS-2026-09999'] = { customer: 'CUST-X', custom_hdp_work_order: t2.ticketNo, docstatus: 0, purposes: [{ name: 'p1', service_person: 'Service Team', work_done: 'x' }] };
    r = await run();
    expect(r).toMatchObject({ linked: 1, created: 0 });
    expect(visits().filter((d) => d.custom_hdp_work_order === t2.ticketNo)).toHaveLength(1);
    expect((await info(t2.id)).mvName).toBe('MAT-MVS-2026-09999');
    // Two visits carrying one work order: nothing is changed, flagged for review
    const t3 = (await wo({ subject: 'DVR' }).expect(201)).body;
    erp.state.docs[MV]!.A = { custom_hdp_work_order: t3.ticketNo, docstatus: 0 };
    erp.state.docs[MV]!.B = { custom_hdp_work_order: t3.ticketNo, docstatus: 0 };
    r = await run();
    expect(r.conflicts).toBe(1);
    expect(await info(t3.id)).toMatchObject({ status: 'conflict', mvName: null, error: expect.stringMatching(/Several ERPNext visits carry/) });
    expect((await run()).processed).toBe(0); // not repeated every pass

    // Health page counts
    const h = (await admin.get('/api/erp-wo-sync').expect(200)).body;
    expect(h.counts).toMatchObject({ synced: 2, created: 1, blocked: 1, duplicates_prevented: 1 });
    expect(h.state.lastSuccessAt).toBeTruthy();
  });

  it('keeps ERPNext edits for review, survives ERPNext being down, skips customers without an ERPNext ID, waits on data errors', async () => {
    const { erp, admin, coord, wo, woFor, visits, run, info, enable, contact } = await setup();
    await enable();
    const t = (await wo().expect(201)).body;
    await run();
    const name = visits()[0]!.name as string;

    // Someone edits our field in ERPNext; HelpDesk Pro changes it too → HelpDesk value applied, ERPNext value kept, flagged
    erp.state.docs[MV]![name]!.custom_hdp_priority = 'P1';
    const full = (await admin.get(`/api/tickets/${t.id}`).expect(200)).body;
    await admin.put(`/api/tickets/${t.id}`, { ...full, contactId: contact.id, priority: 'P2', confirmDuplicate: true }).expect(200);
    await run();
    expect(erp.state.docs[MV]![name]).toMatchObject({ custom_hdp_priority: 'P2' });
    const conflicts = (await admin.get('/api/erp-wo-sync/log?status=open-conflict').expect(200)).body.items;
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ previous: { custom_hdp_priority: 'P1' }, sent: { custom_hdp_priority: 'P2' }, reviewedAt: null });
    await admin.post(`/api/erp-wo-sync/log/${conflicts[0].id}/review`).expect(200);
    expect((await admin.get('/api/erp-wo-sync/log?status=open-conflict').expect(200)).body.items).toHaveLength(0);

    // ERPNext down: work goes on here, the sync waits and retries; no duplicate when it is back
    erp.state.down = true;
    const t2 = (await wo({ subject: 'PoE switch dead' }).expect(201)).body;
    const r = await run();
    expect(r.failed).toBe(1);
    expect(r.stoppedBy).toMatch(/Could not reach ERPNext/);
    expect(await info(t2.id)).toMatchObject({ status: 'failed', nextRetryAt: expect.any(String), error: expect.stringMatching(/Could not reach/) });
    expect((await admin.get('/api/erp-wo-sync').expect(200)).body.state).toMatchObject({ connectionOk: false });
    erp.state.down = false;
    expect((await run()).processed).toBe(0); // waits for its retry time…
    await admin.post(`/api/erp-wo-sync/tickets/${t2.id}/retry`).expect(200); // …or a manual retry
    expect(visits().filter((d) => d.custom_hdp_work_order === t2.ticketNo)).toHaveLength(1);
    await admin.post(`/api/erp-wo-sync/tickets/${t2.id}/retry`).expect(200); // retry again: still one
    expect(visits().filter((d) => d.custom_hdp_work_order === t2.ticketNo)).toHaveLength(1);

    // A customer without an ERPNext ID is skipped (never created in ERPNext)
    const local = await makeCustomer({ customerName: 'Walk-in', erpnextId: '' });
    const t3 = await woFor(local, 'Wi-Fi');
    await run();
    expect(await info(t3.id)).toMatchObject({ status: 'skipped', error: expect.stringMatching(/no ERPNext Customer ID/) });
    expect(visits().some((d) => d.custom_hdp_work_order === t3.ticketNo)).toBe(false);

    // A customer ID that ERPNext does not know: ERPNext's own error is shown; nothing is created
    const gone = await makeCustomer({ customerName: 'Renamed in ERPNext', erpnextId: 'CUST-GONE' });
    const t5 = await woFor(gone, 'UPS');
    await run();
    expect(await info(t5.id)).toMatchObject({ status: 'failed', nextRetryAt: null, error: expect.stringMatching(/Could not find Customer: CUST-GONE/) });

    // A data error (no Sales Person) fails once and waits for a fix — not resent every pass
    await admin.put('/api/erp-wo-sync/settings', { salesPerson: '' }).expect(200);
    const t4 = (await wo({ subject: 'Monitor' }).expect(201)).body;
    expect((await run()).failed).toBe(1);
    expect((await run()).processed).toBe(0);
    expect(await info(t4.id)).toMatchObject({ status: 'failed', nextRetryAt: null, error: expect.stringMatching(/default Sales Person/) });
    await admin.put('/api/erp-wo-sync/settings', { salesPerson: 'Service Team' }).expect(200);
    await admin.post('/api/erp-wo-sync/retry-failed').expect(200);
    expect(await info(t4.id)).toMatchObject({ status: 'synced' });

    // ERPNext refuses to submit: the work order is still resolved here; the reason is shown
    erp.state.refuseSubmit = 'Serial No CAM-9 does not exist';
    await admin.post(`/api/tickets/${t4.id}/status`, { status: 'Resolved', resolutionType: 'Fixed remotely', resolutionNotes: 'Re-plugged' }).expect(200);
    await run();
    expect(await info(t4.id)).toMatchObject({ status: 'failed', submitted: false, error: expect.stringMatching(/refused to submit.*CAM-9/) });
    expect((await admin.get(`/api/tickets/${t4.id}`).expect(200)).body.status).toBe('Resolved');

    // Permissions: a coordinator sees the sync but cannot run it or change settings
    expect((await coord.get('/api/erp-wo-sync').expect(200)).body.counts).toBeTruthy();
    expect((await coord.get(`/api/tickets/${t.id}/erp-sync`).expect(200)).body).toMatchObject({ status: 'synced', canRetry: false });
    await coord.post('/api/erp-wo-sync/run').expect(403);
    await coord.put('/api/erp-wo-sync/settings', { enabled: false }).expect(403);
    await coord.get('/api/erp-wo-sync/initial/preview').expect(403);
  });

  it('initial sync: full preview (create, link, missing / invalid customers, unmatched, duplicates), CSV, confirm, no duplicates', async () => {
    const { erp, admin, wo, woFor, visits, run, info, enable, customer } = await setup();
    const a = (await wo({ subject: 'Old A' }).expect(201)).body;
    const b = (await wo({ subject: 'Old B' }).expect(201)).body;
    const local = await makeCustomer({ customerName: 'No ERP', erpnextId: '' });
    await woFor(local, 'Old C');
    const gone = await makeCustomer({ customerName: 'Renamed in ERPNext', erpnextId: 'CUST-GONE' });
    const d = await woFor(gone, 'Old D');
    await new Promise((r) => setTimeout(r, 30));
    await enable();
    erp.state.docs[MV]!['MAT-MVS-2025-00001'] = { custom_hdp_work_order: b.ticketNo, docstatus: 1, customer: customer.erpnextId };
    erp.state.docs[MV]!['MAT-MVS-2025-00002'] = { custom_hdp_work_order: '', docstatus: 1, customer: customer.erpnextId }; // made in ERPNext (Phase 2)
    erp.state.docs[MV]!['MAT-MVS-2025-00003'] = { custom_hdp_work_order: 'TKT-0000-9999', docstatus: 1, customer: customer.erpnextId }; // number unknown here

    const p = (await admin.get('/api/erp-wo-sync/initial/preview').expect(200)).body;
    expect(p.metrics).toEqual({
      totalWorkOrders: 4, alreadyLinked: 0, inScope: 4, existingErpRecords: 3, matching: 1, toCreate: 1, toUpdate: 1,
      unmatchedErp: 2, duplicateCandidates: 0, missingCustomers: 1, invalidMappings: 1, validationErrors: 0, withWarnings: 4, // test contacts are not from ERPNext
    });
    expect(p.samples.link).toEqual([expect.objectContaining({ workOrder: b.ticketNo, visit: 'MAT-MVS-2025-00001', action: 'link' })]);
    expect(p.samples.create).toEqual([expect.objectContaining({ workOrder: a.ticketNo, action: 'create' })]);
    expect(p.samples.invalidMapping).toEqual([expect.objectContaining({ workOrder: d.ticketNo, note: expect.stringMatching(/no Customer "CUST-GONE"/) })]);
    expect(p.erpnext.orphans).toEqual([{ workOrder: 'TKT-0000-9999', visits: ['MAT-MVS-2025-00003'] }]);
    expect(p).not.toHaveProperty('plan');
    // CSV: totals + one row per work order
    const csv = (await admin.get('/api/erp-wo-sync/initial/preview.csv').expect(200)).text;
    expect(csv).toContain('Records to create,1');
    const lines = csv.split('\r\n');
    for (const t of [a, b, d]) expect(lines.filter((l) => l.startsWith(`${t.ticketNo as string},`))).toHaveLength(1);
    expect(lines.filter((l) => /,(create|link|skip|blocked),/.test(l))).toHaveLength(4);
    // Preview writes nothing
    expect(visits()).toHaveLength(3);
    expect((await run()).processed).toBe(0);

    expect((await admin.post('/api/erp-wo-sync/initial/confirm', {}).expect(200)).body.approved).toBe(4);
    const r = await run();
    expect(r).toMatchObject({ created: 1, linked: 1, skipped: 1, failed: 1 });
    expect(await info(a.id)).toMatchObject({ status: 'synced' });
    expect(await info(b.id)).toMatchObject({ status: 'synced', mvName: 'MAT-MVS-2025-00001' });
    expect(await info(d.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/CUST-GONE/) });
    expect(visits().filter((x) => x.custom_hdp_work_order === b.ticketNo)).toHaveLength(1);
    // Confirming again approves nothing new
    expect((await admin.post('/api/erp-wo-sync/initial/confirm', {}).expect(200)).body.approved).toBe(0);
    const rows = await db.execute(sql`select count(*)::int as n from erp_wo_sync_log where operation = 'initial'`);
    expect((rows.rows[0] as { n: number }).n).toBe(2);
  });

  it('Check ERPNext shows the API user and read access per DocType', async () => {
    const { erp, admin } = await setup();
    erp.state.forbidden.push('Sales Person');
    const c = (await admin.get('/api/erp-wo-sync/prepare').expect(200)).body;
    expect(c.connection).toMatchObject({ url: expect.stringMatching(/^https?:/), apiUser: expect.any(String) });
    expect(c.checks.find((x: { doctype: string }) => x.doctype === 'Maintenance Visit')).toMatchObject({ ok: true });
    expect(c.checks.find((x: { doctype: string }) => x.doctype === 'Sales Person')).toMatchObject({ ok: false });
    expect(JSON.stringify(c)).not.toMatch(/api[_-]?secret|token /i);
  });
});
