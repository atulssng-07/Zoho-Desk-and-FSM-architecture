/** Service report: engineer drafts, photos, signatures, checklist, submit (visit completes, PDF),
 *  coordinator rejects / approves (work order resolved), close guard, permissions. */
import { deflateSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { attachments, callEngineers, serviceCalls, tickets } from '../src/db/schema.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

/** A real PNG (w×h, a dark diagonal) so the server's checks and the PDF accept it. */
function png(w = 60, h = 30) {
  const crc = (b: Buffer) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (~c >>> 0);
  };
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) {
      const on = Math.abs(x - y * 2) < 2;
      row.writeUInt32BE(on ? 0x14213dff : (x * 7 + y * 13) % 255 << 8 | 0x00000010, 1 + x * 4);
    }
    rows.push(row);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app);
  await makeUser('rahul', 'test-pass-123', true, 'Engineer');
  await makeUser('amit', 'test-pass-123', true, 'Engineer');
  await makeUser('other', 'test-pass-123', true, 'Engineer');
  await makeUser('dir', 'test-pass-123', true, 'Director');
  const rahulApi = await loggedIn(app, 'rahul');
  const otherApi = await loggedIn(app, 'other');
  const dirApi = await loggedIn(app, 'dir');
  const customer = await makeCustomer({ customerName: 'Welham Boys School', gstin: '05AAACW1234A1Z5' });
  const contact = await makeContact(customer.id, { contactName: 'Mr Rawat', mobile: '9876500001' });
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Academic Block', address: 'Circular Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const skill = (await coord.post('/api/skills', { name: 'AV', category: 'AV' }).expect(201)).body;
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'AV', defaultPriority: 'P3', skillId: skill.id }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'Projector', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const mk = async (name: string, emp: string, mobile: string, userId: number) =>
    (await coord.post('/api/engineers', { engineerName: name, erpnextEmployeeId: emp, mobile, baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 2 }], canLead: true, userId }).expect(201)).body;
  const rahul = await mk('Rahul Negi', 'E1', '9000000001', rahulApi.user.id);
  await mk('Other Eng', 'E3', '9000000003', otherApi.user.id);
  const wo = (await coord.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id, subject: 'Projector not starting', description: 'Hall 2 projector shows no picture', priority: 'P2', chargeType: 'Visit charge', serviceCharge: 1500 }).expect(201)).body;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const call = (await coord.post(`/api/tickets/${wo.id}/assign`, { engineerIds: [rahul.id], scheduledDate: day, confirmWarnings: true }).expect(200)).body.call;
  // On site, work started, charge approved (chargeable work needs approval before it starts)
  const reached = new Date(Date.now() - 2 * 3600_000);
  await db.update(callEngineers).set({ onTheWayAt: new Date(reached.getTime() - 30 * 60_000), reachedAt: reached }).where(eq(callEngineers.callId, call.id));
  await db.update(serviceCalls).set({ status: 'In Progress', startedAt: new Date(reached.getTime() + 10 * 60_000), approvalStatus: 'Approved', approvedAmount: 1500 }).where(eq(serviceCalls.id, call.id));
  return { app, coord, rahulApi, otherApi, dirApi, wo, call, rahul };
}

const fill = {
  workPerformed: 'Replaced the projector lamp and cleaned the filter.',
  diagnosis: 'Lamp end of life (4,000 h).',
  testing: 'Projected test pattern for 20 minutes.',
  equipmentStatus: 'Fully Operational',
  rating: 5,
  issueResolved: true,
  equipmentWorking: true,
  wouldRecommend: true,
  feedbackName: 'Mr Rawat',
  feedbackDesignation: 'Estate Officer',
  ackConfirmed: true,
  materials: [{ itemCode: 'LAMP-ELPLP96', itemName: 'Projector lamp', qty: 1, uom: 'Nos', serialNo: 'L-7781' }],
};

describe('service report', () => {
  it('engineer completes the visit with a report; PDF; coordinator rejects, then verifies and resolves; close guard', async () => {
    const { coord, rahulApi, otherApi, dirApi, wo, call } = await setup();
    // Context and start
    const ctx = (await rahulApi.get(`/api/calls/${call.id}/service-report`).expect(200)).body;
    expect(ctx.report).toBeNull();
    expect(ctx.canStart).toBe(true);
    expect(ctx.context).toMatchObject({ workOrder: { no: wo.ticketNo }, customer: { name: 'Welham Boys School', gstin: '05AAACW1234A1Z5' }, site: { name: 'Academic Block', pincode: '248001' }, contact: { name: 'Mr Rawat' }, charges: { kind: 'Chargeable service', approved: 1500 } });
    const r = (await rahulApi.post(`/api/calls/${call.id}/service-report`).expect(201)).body;
    expect(r.reportNo).toMatch(/^SR-\d{4}-\d{2}-00001$/);
    expect(r).toMatchObject({ status: 'Draft', problemObserved: 'Hall 2 projector shows no picture', technicians: 1, travelMinutes: 30, editable: true, ready: false });
    expect(r.arrivalAt).toBeTruthy();
    // Starting again returns the same report
    expect((await rahulApi.post(`/api/calls/${call.id}/service-report`).expect(201)).body.id).toBe(r.id);
    // An engineer not on the visit cannot see it
    await otherApi.get(`/api/service-reports/${r.id}`).expect(404);

    // Checklist blocks an empty report
    const notReady = await rahulApi.post(`/api/service-reports/${r.id}/submit`, { token: 'tok-12345678' }).expect(422);
    expect(Object.keys(notReady.body.fields)).toEqual(expect.arrayContaining(['summary', 'status', 'photos', 'feedback', 'custsign', 'engsign']));

    // Fill in; not fully operational needs a reason
    const s1 = (await rahulApi.put(`/api/service-reports/${r.id}`, { ...fill, equipmentStatus: 'Partially Operational', workEndAt: new Date().toISOString() }).expect(200)).body;
    expect(s1.checklist.find((i: { key: string }) => i.key === 'status')).toMatchObject({ ok: false });
    await rahulApi.put(`/api/service-reports/${r.id}`, { materials: [{ itemName: 'Lamp', qty: 0 }] }).expect(422);
    await rahulApi.put(`/api/service-reports/${r.id}`, { equipmentStatus: 'Fully Operational' }).expect(200);
    // Photos: wrong type refused; a PNG accepted
    await rahulApi.upload(`/api/service-reports/${r.id}/photos`, 'x.txt', Buffer.from('hello')).set('X-Category', 'After').expect(422);
    const photoReq = (category: string) => rahulApi.upload(`/api/service-reports/${r.id}/photos`, 'p.png', png()).set('X-Category', category).set('X-Caption', `${category} photo`);
    await photoReq('Before').expect(201);
    const after = (await photoReq('After').expect(201)).body;
    expect(after).toMatchObject({ category: 'After', width: 60, height: 30 });
    // Signatures
    const sig = `data:image/png;base64,${png(300, 100).toString('base64')}`;
    await rahulApi.put(`/api/service-reports/${r.id}/signatures/Customer`, { dataUrl: 'data:image/png;base64,AAAA', name: 'Mr Rawat' }).expect(422);
    await rahulApi.put(`/api/service-reports/${r.id}/signatures/Customer`, { dataUrl: sig, name: 'Mr Rawat', designation: 'Estate Officer' }).expect(200);
    await rahulApi.put(`/api/service-reports/${r.id}/signatures/Engineer`, { dataUrl: sig, name: 'Rahul Negi' }).expect(200);
    const ready = (await rahulApi.get(`/api/service-reports/${r.id}`).expect(200)).body.report;
    expect(ready.checklist.filter((i: { ok: boolean }) => !i.ok)).toEqual([]);
    expect(ready.ready).toBe(true);

    // Director can read, not submit
    await dirApi.post(`/api/service-reports/${r.id}/submit`, { token: 'tok-dir-1234' }).expect(403);
    // Submit: visit completes with the approved charge; PDF on the work order; coordinator told
    const sub = (await rahulApi.post(`/api/service-reports/${r.id}/submit`, { token: 'tok-12345678' }).expect(200)).body;
    expect(sub).toMatchObject({ status: 'Submitted', revision: 1, editable: false, pdfError: '' });
    expect(sub.pdf.fileName).toBe(`Service_Report_${wo.ticketNo}_${r.reportNo}.pdf`);
    // Same token again (double tap): same answer, nothing new
    expect((await rahulApi.post(`/api/service-reports/${r.id}/submit`, { token: 'tok-12345678' }).expect(200)).body.revision).toBe(1);
    const v = (await coord.get(`/api/calls/${call.id}`).expect(200)).body;
    expect(v).toMatchObject({ status: 'Completed', actualCharge: 1500, workDone: fill.workPerformed });
    const [pdfRow] = await db.select().from(attachments).where(eq(attachments.id, sub.pdf.id));
    expect(pdfRow).toMatchObject({ refModule: 'Ticket', refId: wo.id, mimeType: 'application/pdf' });
    const pdf = await coord.get(`/api/service-reports/${r.id}/pdf`).buffer(true).parse((res, cb) => {
      const c: Buffer[] = [];
      res.on('data', (x: Buffer) => c.push(x));
      res.on('end', () => cb(null, Buffer.concat(c)));
    }).expect(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.body as Buffer).length).toBeGreaterThan(5000);
    const notes = (await coord.get('/api/notifications').expect(200)).body;
    expect(JSON.stringify(notes)).toMatch(/Service report to verify/);
    // Locked
    await rahulApi.put(`/api/service-reports/${r.id}`, { remarks: 'late change' }).expect(409);

    // Close guard: feedback recorded, but the report is not verified yet
    await db.update(tickets).set({ status: 'Resolved', resolvedAt: new Date(), feedbackAt: new Date(), rating: 5 }).where(eq(tickets.id, wo.id));
    expect((await coord.post(`/api/tickets/${wo.id}/status`, { status: 'Closed' }).expect(409)).body.error).toMatch(/must be verified/);
    await db.update(tickets).set({ status: 'Visit Required', resolvedAt: null, feedbackAt: null, rating: null }).where(eq(tickets.id, wo.id));

    // Reject → engineer corrects → resubmits as revision 2
    await coord.post(`/api/service-reports/${r.id}/reject`, { remarks: 'x' }).expect(422);
    const rej = (await coord.post(`/api/service-reports/${r.id}/reject`, { remarks: 'Add the lamp hours in testing.' }).expect(200)).body;
    expect(rej.status).toBe('Rejected');
    await rahulApi.put(`/api/service-reports/${r.id}`, { testing: 'Projected test pattern for 20 minutes. Lamp hours reset to 0.' }).expect(200);
    const sub2 = (await rahulApi.post(`/api/service-reports/${r.id}/submit`, { token: 'tok-second-99' }).expect(200)).body;
    expect(sub2).toMatchObject({ status: 'Submitted', revision: 2 });
    expect(sub2.revisions.map((x: { revisionNo: number }) => x.revisionNo)).toEqual([1, 2]);
    expect(sub2.history.map((h: { action: string }) => h.action)).toEqual(['Submitted', 'Rejected', 'Submitted']);

    // Engineer cannot verify; coordinator verifies and resolves the work order
    await rahulApi.post(`/api/service-reports/${r.id}/approve`, {}).expect(403);
    const ok = (await coord.post(`/api/service-reports/${r.id}/approve`, { remarks: 'Good report', resolveWorkOrder: true }).expect(200)).body;
    expect(ok).toMatchObject({ status: 'Verified', resolveError: '' });
    const t = (await coord.get(`/api/tickets/${wo.id}`).expect(200)).body;
    expect(t.status).toBe('Resolved');
    expect(t.timeline.some((x: { message: string }) => /service report .* verified/i.test(x.message))).toBe(true);
    // Closing now needs only the customer feedback
    await db.update(tickets).set({ feedbackAt: new Date(), rating: 5 }).where(eq(tickets.id, wo.id));
    await coord.post(`/api/tickets/${wo.id}/status`, { status: 'Closed' }).expect(200);

    // List
    const list = (await coord.get('/api/service-reports?status=Verified').expect(200)).body;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ reportNo: r.reportNo, ticketNo: wo.ticketNo, rating: 5, engineerName: 'Rahul Negi', equipmentStatus: 'Fully Operational' });
    expect((await otherApi.get('/api/service-reports').expect(200)).body.total).toBe(0);
  });

  it('exceptions: customer not available, no completion photo; awaiting material keeps the visit open; close needs an exception note', async () => {
    const { coord, rahulApi, wo, call } = await setup();
    const r = (await rahulApi.post(`/api/calls/${call.id}/service-report`).expect(201)).body;
    const sig = `data:image/png;base64,${png(300, 100).toString('base64')}`;
    await rahulApi.put(`/api/service-reports/${r.id}`, {
      workPerformed: 'Checked the projector board; power supply faulty.',
      equipmentStatus: 'Awaiting Material',
      statusReason: 'Power supply board must be ordered.',
      pendingIssues: 'Replace the power supply board.',
      customerNotAvailable: true,
      notAvailableReason: 'Principal in a meeting',
      workEndAt: new Date().toISOString(),
    }).expect(200);
    await rahulApi.put(`/api/service-reports/${r.id}/signatures/Engineer`, { dataUrl: sig, name: 'Rahul Negi' }).expect(200);
    // Chargeable: a completion photo is needed, or a reason
    let s = (await rahulApi.get(`/api/service-reports/${r.id}`).expect(200)).body.report;
    expect(s.checklist.find((i: { key: string }) => i.key === 'photos').ok).toBe(false);
    s = (await rahulApi.put(`/api/service-reports/${r.id}`, { photoException: 'Camera of the phone is broken today' }).expect(200)).body;
    expect(s.ready).toBe(true);
    expect(s.checklist.filter((i: { exception?: boolean }) => i.exception).map((i: { key: string }) => i.key).sort()).toEqual(['custsign', 'feedback', 'photos']);
    await rahulApi.post(`/api/service-reports/${r.id}/submit`, { token: 'tok-mat-12345' }).expect(200);
    expect((await coord.get(`/api/calls/${call.id}`).expect(200)).body.status).toBe('Awaiting Material');
    const n = JSON.stringify((await coord.get('/api/notifications').expect(200)).body);
    expect(n).toMatch(/customer not available/);
    expect(n).toMatch(/no completion photo/);

    // A completed visit with no verified report: closing needs an exception note
    await db.update(serviceCalls).set({ status: 'Completed', completedAt: new Date() }).where(eq(serviceCalls.id, call.id));
    await coord.post(`/api/service-reports/${r.id}/approve`, {}).expect(200);
    const call2 = (await coord.post(`/api/tickets/${wo.id}/assign`, { engineerIds: [(await coord.get(`/api/calls/${call.id}`)).body.engineers[0].id], scheduledDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), confirmWarnings: true, newVisit: true }).then((x) => x.body));
    void call2;
    await db.update(tickets).set({ status: 'Resolved', resolvedAt: new Date(), feedbackAt: new Date(), rating: 4 }).where(eq(tickets.id, wo.id));
    // Make a second completed visit without a report
    const [extra] = await db.insert(serviceCalls).values({ ...(await db.select().from(serviceCalls).where(eq(serviceCalls.id, call.id)))[0]!, id: undefined, callNo: 'CALL-TEST-9999', status: 'Completed', trackToken: null }).returning();
    const close = await coord.post(`/api/tickets/${wo.id}/status`, { status: 'Closed' }).expect(409);
    expect(close.body.fields).toHaveProperty('exceptionNote');
    expect(close.body.error).toMatch(/CALL-TEST-9999/);
    await coord.post(`/api/tickets/${wo.id}/status`, { status: 'Closed', exceptionNote: 'Second visit was a courtesy check, no work done.' }).expect(200);
    const t = (await coord.get(`/api/tickets/${wo.id}`).expect(200)).body;
    expect(t.timeline.some((x: { message: string }) => /without verified service report/.test(x.message))).toBe(true);
    void extra;
  });

  it('simple form: pending issues needed unless fully operational; three photo categories; photo rules from Settings; further visit from pending issues', async () => {
    const { app, coord, rahulApi, call } = await setup();
    const r = (await rahulApi.post(`/api/calls/${call.id}/service-report`).expect(201)).body;
    const check = async () => (await rahulApi.get(`/api/service-reports/${r.id}`).expect(200)).body.report.checklist as { key: string; ok: boolean; note: string; exception?: boolean }[];
    const item = async (k: string) => (await check()).find((i) => i.key === k)!;
    await rahulApi.put(`/api/service-reports/${r.id}`, { workPerformed: 'Checked the board, replaced the fuse.', equipmentStatus: 'Further Visit Required' }).expect(200);
    expect(await item('status')).toMatchObject({ ok: false, note: expect.stringMatching(/pending issues/i) });
    expect((await check()).some((i) => i.key === 'followup')).toBe(false);
    await rahulApi.put(`/api/service-reports/${r.id}`, { pendingIssues: 'Main board to be replaced on the next visit.' }).expect(200);
    expect((await item('status')).ok).toBe(true);
    // Fully operational: pending issues optional
    await rahulApi.put(`/api/service-reports/${r.id}`, { equipmentStatus: 'Fully Operational', pendingIssues: '' }).expect(200);
    expect((await item('status')).ok).toBe(true);

    // Only Before / After / Equipment accepted for new photos
    const up = (cat: string) => rahulApi.upload(`/api/service-reports/${r.id}/photos`, 'p.png', png()).set('X-Category', cat);
    await up('During').expect(422);
    await up('Additional').expect(422);
    // Default rules: After photo needed once the work is done (an Equipment photo is not enough)
    await up('Equipment').expect(201);
    expect(await item('photos')).toMatchObject({ ok: false, note: expect.stringMatching(/After Service/) });
    await up('After').expect(201);
    expect((await item('photos')).ok).toBe(true);
    // Admin makes Before required; engineers cannot change the rules
    await rahulApi.put('/api/settings/report-photos', { before: true, afterWhenDone: true, afterWhenChargeable: true, equipment: false }).expect(403);
    expect((await rahulApi.get('/api/settings/report-photos').expect(200)).body).toEqual({ before: false, afterWhenDone: true, afterWhenChargeable: true, equipment: false });
    await coord.put('/api/settings/report-photos', { before: true, afterWhenDone: true, afterWhenChargeable: true, equipment: false }).expect(403);
    await makeUser('admin', 'test-pass-123', true, 'Admin');
    await (await loggedIn(app, 'admin')).put('/api/settings/report-photos', { before: true, afterWhenDone: true, afterWhenChargeable: true, equipment: false }).expect(200);
    expect(await item('photos')).toMatchObject({ ok: false, note: expect.stringMatching(/Before Service/) });
    // A reason lets it through as an exception
    await rahulApi.put(`/api/service-reports/${r.id}`, { photoException: 'Server room: photography not allowed' }).expect(200);
    expect(await item('photos')).toMatchObject({ ok: true, exception: true });

    // Not resolved: submitting turns the pending issues into the further-visit note
    const sig = `data:image/png;base64,${png(300, 100).toString('base64')}`;
    await rahulApi.put(`/api/service-reports/${r.id}`, { equipmentStatus: 'Not Resolved', pendingIssues: 'Main board to be replaced on the next visit.', customerNotAvailable: true, notAvailableReason: 'Office closed', workEndAt: new Date().toISOString() }).expect(200);
    await rahulApi.put(`/api/service-reports/${r.id}/signatures/Engineer`, { dataUrl: sig, name: 'Rahul Negi' }).expect(200);
    const done = (await rahulApi.post(`/api/service-reports/${r.id}/submit`, { token: 'tok-simple-123' }).expect(200)).body;
    expect(done).toMatchObject({ status: 'Submitted', followUpRequired: true, followUpNote: 'Main board to be replaced on the next visit.' });
  });
});

