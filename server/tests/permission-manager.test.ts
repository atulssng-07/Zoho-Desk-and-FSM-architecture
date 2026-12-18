/**
 * Role Permissions Manager, stage 1: rules by level, Add A New Rule, field-level security (read and write),
 * Print / Export / Report, safeguards, audit log, Restore Original Permissions and roll-back.
 */
import { describe, expect, it } from 'vitest';
import { loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app); // Service Coordinator
  await makeUser('admin', 'test-pass-123', true, 'Admin');
  await makeUser('viewer', 'test-pass-123', true, 'Read Only');
  await makeUser('agent', 'test-pass-123', true, 'Support Agent');
  const [admin, viewer, agent] = await Promise.all(['admin', 'viewer', 'agent'].map((u) => loggedIn(app, u)));
  const customer = await makeCustomer();
  const contact = await makeContact(customer.id);
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Main', address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 1, resolutionHrs: 4, businessHoursOnly: false, includeSaturday: false, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3' }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'No video', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const body = (o: Record<string, unknown> = {}) => ({ source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id, subject: 'No video', description: 'Camera down', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 750, confirmDuplicate: true, ...o });
  const ticket = (await coord.post('/api/tickets', body()).expect(201)).body;
  await admin.post('/api/roles', { name: 'Store Keeper' }).expect(201); // a role with no rules yet
  const roles = (await admin.get('/api/roles').expect(200)).body as { id: number; name: string }[];
  const roleId = (name: string) => roles.find((x) => x.name === name)!.id;
  /** A new role + user with exactly these rules. */
  const withRole = async (name: string, rules: { doctype: string; permlevel?: number; actions: string[] }[]) => {
    const role = (await admin.post('/api/roles', { name }).expect(201)).body;
    for (const x of rules) await admin.post('/api/permissions/rules', { roleId: role.id, permlevel: 0, ...x }).expect(201);
    const username = name.toLowerCase().replace(/\W+/g, '');
    await makeUser(username, 'test-pass-123', true, name);
    return { role, api: await loggedIn(app, username) };
  };
  return { app, coord, admin, viewer, agent, ticket, body, roleId, withRole, customer };
}

describe('Role Permissions Manager', () => {
  it('rules: add (with checks), edit, delete, and every change is audited', async () => {
    const { admin, coord, roleId } = await setup();
    const meta = (await admin.get('/api/permissions/meta').expect(200)).body;
    const wo = meta.doctypes.find((d: { name: string }) => d.name === 'Ticket');
    expect(wo.standard).toEqual(['read', 'write', 'create', 'cancel', 'print', 'report', 'export']);
    expect(wo.workflow.map((w: { key: string }) => w.key)).toEqual(['status', 'close', 'reopen']);
    expect(wo.levels).toEqual([{ level: 1, name: 'Commercial', description: 'Service charge of the work order' }]);
    expect(meta.columns.find((c: { key: string }) => c.key === 'share').notYet).toBeTruthy();

    const store = roleId('Store Keeper');
    await admin.post('/api/permissions/rules', { roleId: roleId('Admin'), doctype: 'Ticket', actions: ['read'] }).expect(409);
    expect((await admin.post('/api/permissions/rules', { roleId: store, doctype: 'Ticket', actions: ['share'] }).expect(422)).body.fields.actions).toMatch(/sharing/);
    expect((await admin.post('/api/permissions/rules', { roleId: store, doctype: 'Ticket', permlevel: 1, actions: ['create'] }).expect(422)).body.fields.actions).toMatch(/Read and Write/);
    expect((await admin.post('/api/permissions/rules', { roleId: store, doctype: 'Zone', permlevel: 1, actions: ['read'] }).expect(422)).body.fields.permlevel).toMatch(/no protected fields/);
    const rule = (await admin.post('/api/permissions/rules', { roleId: store, doctype: 'Ticket', actions: ['export'], remarks: 'store needs lists' }).expect(201)).body;
    expect(rule).toMatchObject({ roleName: 'Store Keeper', permlevel: 0, actions: ['read', 'export'], isCustom: true, isEnabled: true }); // Read comes with it
    expect((await admin.post('/api/permissions/rules', { roleId: store, doctype: 'Ticket', actions: ['read'] }).expect(422)).body.fields.permlevel).toMatch(/already has a rule/);
    const l1 = (await admin.post('/api/permissions/rules', { roleId: store, doctype: 'Ticket', permlevel: 1, actions: ['read'] }).expect(201)).body;
    expect(l1.permlevel).toBe(1);
    const edited = (await admin.put(`/api/permissions/rules/${rule.id}`, { actions: ['read', 'export', 'print'], isEnabled: false }).expect(200)).body;
    expect(edited).toMatchObject({ actions: ['read', 'print', 'export'], isEnabled: false });
    await admin.del(`/api/permissions/rules/${l1.id}`).expect(204);
    // Coordinator can't manage permissions at all
    await coord.get('/api/permissions/meta').expect(403);
    await coord.post('/api/permissions/rules', { roleId: store, doctype: 'Asset', actions: ['read'] }).expect(403);

    const log = (await admin.get('/api/permissions/audit').expect(200)).body.items;
    expect(log.map((a: { action: string }) => a.action).slice(0, 4)).toEqual(['Rule deleted', 'Rule modified', 'Rule created', 'Rule created']);
    expect(log[1]).toMatchObject({ target: 'Store Keeper · Ticket · level 0', previous: { actions: ['read', 'export'], isEnabled: true }, next: { actions: ['read', 'print', 'export'], isEnabled: false } });
    expect(log.find((a: { remarks: string }) => a.remarks === 'store needs lists')).toBeTruthy();
    expect(log[0].by).toBeTruthy();
  });

  it('disabled rules give nothing; a permission manager who is not Admin cannot raise their own role or touch Role / User', async () => {
    const { admin, withRole, roleId } = await setup();
    const { role, api } = await withRole('Perm Officer', [{ doctype: 'Role', actions: ['read', 'write'] }, { doctype: 'Asset', actions: ['read'] }]);
    await api.get('/api/permissions').expect(200);
    expect((await api.post('/api/permissions/rules', { roleId: role.id, doctype: 'Ticket', actions: ['read'] }).expect(403)).body.error).toMatch(/You have the Perm Officer role/);
    expect((await api.post('/api/permissions/rules', { roleId: roleId('Store Keeper'), doctype: 'User', actions: ['read'] }).expect(403)).body.error).toMatch(/Only an Admin/);
    await api.post('/api/permissions/rules', { roleId: roleId('Store Keeper'), doctype: 'Asset', actions: ['read'] }).expect(201);
    await api.post('/api/permissions/restore', { confirm: true }).expect(403);
    // Switch off the Asset rule: the officer loses Assets at once
    const rules = (await admin.get(`/api/permissions?roleId=${role.id}&doctype=Asset`).expect(200)).body;
    await api.get('/api/assets').expect(200);
    await admin.put(`/api/permissions/rules/${rules[0].id}`, { actions: ['read'], isEnabled: false }).expect(200);
    await api.get('/api/assets').expect(403);
  });

  it('permission levels: figures are blanked for users without the level, in lists, detail, sort and export; moving the field to level 0 shows it', async () => {
    const { admin, coord, viewer, ticket } = await setup();
    expect((await coord.get(`/api/tickets/${ticket.id}`).expect(200)).body.serviceCharge).toBe(750);
    const me = (await viewer.get('/api/auth/me').expect(200)).body.user;
    expect(me.noRead.Ticket).toEqual(['serviceCharge']);
    expect(me.noRead['Service Call']).toEqual(['estimate', 'approvalAmount', 'billing']);
    expect((await viewer.get(`/api/tickets/${ticket.id}`).expect(200)).body).toMatchObject({ serviceCharge: null, chargeType: 'Visit charge' });
    expect((await viewer.get('/api/tickets').expect(200)).body.items[0].serviceCharge).toBeNull();
    await viewer.get('/api/tickets?sort=serviceCharge').expect(403);
    // Read Only: no export
    await viewer.get('/api/tickets/export.xlsx').expect(403);
    // Level 0: visible to every reader
    await admin.put('/api/permissions/fields', { doctype: 'Ticket', field: 'serviceCharge', level: 0 }).expect(200);
    expect((await viewer.get(`/api/tickets/${ticket.id}`).expect(200)).body.serviceCharge).toBe(750);
    await admin.put('/api/permissions/fields', { doctype: 'Ticket', field: 'serviceCharge', level: 2 }).expect(422); // level 2 has no name yet
    await admin.put('/api/permissions/levels', { doctype: 'Ticket', level: 2, name: 'Management' }).expect(200);
    await admin.put('/api/permissions/fields', { doctype: 'Ticket', field: 'serviceCharge', level: 2 }).expect(200);
    // Now even the coordinator (who has level 1 only) does not see it, and can't export it
    expect((await coord.get(`/api/tickets/${ticket.id}`).expect(200)).body.serviceCharge).toBeNull();
    const xl = await coord.get('/api/tickets/export.xlsx').buffer(true).parse((res, cb) => {
      const c: Buffer[] = [];
      res.on('data', (x: Buffer) => c.push(x));
      res.on('end', () => cb(null, Buffer.concat(c)));
    }).expect(200);
    const { default: ExcelJS } = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xl.body as Buffer);
    const header = (wb.worksheets[0]!.getRow(4).values as unknown[]).filter(Boolean);
    expect(header).not.toContain('Service charge (₹)');
    expect(header).toContain('Charge type');
    const audit = (await admin.get('/api/permissions/audit').expect(200)).body.items.map((a: { action: string }) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['Field level changed', 'Level created']));
  });

  it('permission levels: changes to a field on a level you cannot write are refused; blanks you could not see keep the stored value', async () => {
    const { withRole, ticket, body } = await setup();
    // Reads the figure, can't change it
    const { api: reader } = await withRole('Desk Reader', [
      { doctype: 'Ticket', actions: ['read', 'write', 'create'] },
      { doctype: 'Ticket', permlevel: 1, actions: ['read'] },
    ]);
    const t = (await reader.get(`/api/tickets/${ticket.id}`).expect(200)).body;
    expect(t.serviceCharge).toBe(750);
    const put = (api: typeof reader, o: Record<string, unknown>) => api.put(`/api/tickets/${ticket.id}`, body({ ...o }));
    expect((await put(reader, { serviceCharge: 999 }).expect(403)).body.error).toMatch(/change "Service charge"/);
    await put(reader, { serviceCharge: 750, subject: 'No video at gate' }).expect(200);
    // Can't even see it: the blank sent back keeps 750
    const { api: blind } = await withRole('Desk Blind', [{ doctype: 'Ticket', actions: ['read', 'write', 'create'] }]);
    expect((await blind.get(`/api/tickets/${ticket.id}`).expect(200)).body.serviceCharge).toBeNull();
    await put(blind, { serviceCharge: null, subject: 'No video at gate 2' }).expect(200);
    await put(blind, { serviceCharge: 1 }).expect(403);
    expect((await reader.get(`/api/tickets/${ticket.id}`).expect(200)).body).toMatchObject({ serviceCharge: 750, subject: 'No video at gate 2' });
    // New work order with a charge: refused for both
    await reader.post('/api/tickets', body({ serviceCharge: 500 })).expect(403);
  });

  it('service call charges need the Commercial level; Print, Export and Report are separate rights', async () => {
    const { admin, coord, withRole, ticket, roleId } = await setup();
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const skill = (await coord.post('/api/skills', { name: 'CCTV service', category: 'CCTV' }).expect(201)).body;
    const eng = (await coord.post('/api/engineers', { engineerName: 'Ravi', erpnextEmployeeId: 'E9', mobile: '9000000009', baseZoneId: ZONE.dehradun, status: 'Active', skills: [{ skillId: skill.id, level: 3 }], canLead: true }).expect(201)).body;
    const call = (await coord.post(`/api/tickets/${ticket.id}/assign`, { engineerIds: [eng.id], scheduledDate: day, confirmWarnings: true }).expect(200)).body.call;
    expect((await coord.get(`/api/calls/${call.id}`).expect(200)).body.estimatedTotal).toBeGreaterThan(0);
    // Charges right on the document but not the Commercial level: refused
    const { api } = await withRole('Call Desk', [{ doctype: 'Service Call', actions: ['read', 'charges', 'report'] }]);
    const detail = (await api.get(`/api/calls/${call.id}`).expect(200)).body;
    expect(detail).toMatchObject({ estimatedTotal: null, lines: null, totals: null, approvedAmount: null });
    expect((await api.put(`/api/calls/${call.id}/charges`, { coverage: 'Chargeable', taxRate: 18, lines: [] }).expect(403)).body.error).toMatch(/Estimate/);
    // Report = dashboards
    expect((await api.get('/api/dashboard').expect(200)).body.dashboards.map((d: { key: string }) => d.key)).toEqual(['home', 'calls']);
    const { api: noReport } = await withRole('Call Viewer', [{ doctype: 'Service Call', actions: ['read'] }]);
    expect((await noReport.get('/api/dashboard').expect(200)).body.dashboards).toEqual([]);
    await noReport.get('/api/dashboard-command').expect(403);
    // Print: list "PDF (print)"
    await noReport.get('/api/calls').expect(200);
    const { api: woReader } = await withRole('WO Reader', [{ doctype: 'Ticket', actions: ['read'] }]);
    await woReader.get('/api/tickets?print=1').expect(403);
    await woReader.get('/api/tickets/export.xlsx').expect(403);
    await woReader.get('/api/tickets').expect(200);
    await coord.get('/api/tickets?print=1').expect(200);
    // Admin sees everything
    expect((await admin.get(`/api/calls/${call.id}`).expect(200)).body.estimatedTotal).toBeGreaterThan(0);
    void roleId;
  });

  it('Restore Original Permissions: preview, confirm, snapshot, audit; roll back brings the custom rules back', async () => {
    const { admin, agent, roleId } = await setup();
    const agentRules = (await admin.get(`/api/permissions?roleId=${roleId('Support Agent')}&doctype=Ticket`).expect(200)).body;
    const l0 = agentRules.find((r: { permlevel: number }) => r.permlevel === 0);
    await admin.put(`/api/permissions/rules/${l0.id}`, { actions: ['read'], onlyIfOwner: true }).expect(200);
    await admin.post('/api/permissions/rules', { roleId: roleId('Store Keeper'), doctype: 'Ticket', actions: ['read'] }).expect(201);
    await agent.post('/api/tickets', {}).expect(403); // create taken away

    const prev = (await admin.get('/api/permissions/restore-preview?doctype=Ticket').expect(200)).body;
    expect(prev.customRemoved).toBe(1);
    expect(prev.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'change', role: 'Support Agent', doctype: 'Ticket', permlevel: 0, from: ['read'] }),
        expect.objectContaining({ kind: 'remove', role: 'Store Keeper', doctype: 'Ticket', custom: true }),
      ]),
    );
    expect(prev.changes.every((c: { doctype: string }) => c.doctype === 'Ticket')).toBe(true);
    await admin.post('/api/permissions/restore', { doctype: 'Ticket' }).expect(422); // no confirm
    const done = (await admin.post('/api/permissions/restore', { doctype: 'Ticket', confirm: true, remarks: 'undo test' }).expect(200)).body;
    expect(done.changes).toHaveLength(prev.changes.length);
    expect((await admin.get('/api/permissions/restore-preview?doctype=Ticket').expect(200)).body.changes).toEqual([]);
    expect((await agent.get('/api/auth/me').expect(200)).body.user.perms.Ticket).toMatchObject({ create: 'own', write: 'own' });

    // Roll back to the snapshot taken before the restore
    const snaps = (await admin.get('/api/permissions/snapshots').expect(200)).body;
    expect(snaps[0]).toMatchObject({ id: done.snapshotId, reason: 'Before Original permissions restored (Ticket)' });
    const rb = (await admin.get(`/api/permissions/snapshots/${done.snapshotId}/preview`).expect(200)).body;
    expect(rb.changes.length).toBe(prev.changes.length);
    await admin.post(`/api/permissions/snapshots/${done.snapshotId}/rollback`, { confirm: true }).expect(200);
    const storeTicket = (await admin.get(`/api/permissions?roleId=${roleId('Store Keeper')}&doctype=Ticket`).expect(200)).body;
    expect(storeTicket).toEqual([expect.objectContaining({ actions: ['read'], isCustom: true })]);
    const audit = (await admin.get('/api/permissions/audit').expect(200)).body.items;
    expect(audit[0].action).toBe(`Rolled back to snapshot #${done.snapshotId}`);
    expect(audit.find((a: { action: string }) => a.action === 'Original permissions restored')).toMatchObject({ target: 'Ticket', remarks: 'undo test' });

    // Restore all: Admin keeps everything (Admin has no rules to lose)
    await admin.post('/api/permissions/restore', { confirm: true }).expect(200);
    await admin.get('/api/permissions/meta').expect(200);
  });

  it('Read Only role: looks, never changes; role and user-access changes are audited', async () => {
    const { admin, viewer, ticket, customer, roleId } = await setup();
    await viewer.get(`/api/tickets/${ticket.id}`).expect(200);
    await viewer.get(`/api/customers/${customer.id}`).expect(200);
    await viewer.post('/api/tickets', {}).expect(403);
    await viewer.put(`/api/tickets/${ticket.id}`, {}).expect(403);
    await viewer.get('/api/users').expect(403);
    // User access change audited
    const users = (await admin.get('/api/users').expect(200)).body as { id: number; username: string; fullName: string }[];
    const v = users.find((u) => u.username === 'viewer')!;
    await admin.put(`/api/users/${v.id}`, { fullName: 'Viewer', email: 'viewer@x.in', mobile: '9876500099', roleIds: [roleId('Director')], isActive: true }).expect(200);
    const a = (await admin.get('/api/permissions/audit').expect(200)).body.items[0];
    expect(a).toMatchObject({ action: 'User access changed', target: 'viewer', previous: { roles: ['Read Only'] }, next: { roles: ['Director'] } });
    const role = (await admin.post('/api/roles', { name: 'Auditor' }).expect(201)).body;
    await admin.del(`/api/roles/${role.id}`).expect(204);
    expect((await admin.get('/api/permissions/audit').expect(200)).body.items.slice(0, 2).map((x: { action: string }) => x.action)).toEqual(['Role deleted', 'Role created']);
  });
});
