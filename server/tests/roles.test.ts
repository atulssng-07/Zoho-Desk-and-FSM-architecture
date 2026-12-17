/** 1.13 Roles and permissions (ERPNext style): roles, profiles, Role Permission Manager. */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app); // Service Coordinator
  await makeUser('admin', 'test-pass-123', true, 'Admin');
  await makeUser('agent', 'test-pass-123', true, 'Support Agent');
  await makeUser('agent2', 'test-pass-123', true, 'Support Agent');
  await makeUser('eng', 'test-pass-123', true, 'Engineer');
  await makeUser('director', 'test-pass-123', true, 'Director');
  await makeUser('norole', 'test-pass-123', true, '');
  const as = (u: string) => loggedIn(app, u);
  const [admin, agent, agent2, eng, director] = await Promise.all(['admin', 'agent', 'agent2', 'eng', 'director'].map(as));

  const customer = await makeCustomer();
  const contact = await makeContact(customer.id);
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, {
    siteName: 'Main', address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, latitude: 30.3, longitude: 78.0,
  }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 1, resolutionHrs: 4, businessHoursOnly: false, includeSaturday: false, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3' }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'No video', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const ticket = (o: Record<string, unknown> = {}) => ({
    source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id,
    subject: 'No video', description: 'Camera down', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true, ...o,
  });
  const roles = (await admin.get('/api/roles').expect(200)).body as { id: number; name: string }[];
  const roleId = (name: string) => roles.find((x) => x.name === name)!.id;
  const login = async (username: string, password = 'test-pass-123') =>
    request.agent(app).post('/api/auth/login').set('X-Requested-With', 'HelpDeskPro').send({ username, password });
  return { app, coord, admin, agent, agent2, eng, director, customer, site, ticket, roleId, login };
}

describe('starting roles (same rights as before)', () => {
  it('/auth/me gives roles and permissions; a login without a role cannot log in', async () => {
    const { agent, login } = await setup();
    const me = (await agent.get('/api/auth/me').expect(200)).body.user;
    expect(me).toMatchObject({ roles: ['Support Agent'], isAdmin: false });
    expect(me.perms.Ticket).toMatchObject({ read: 'own', create: 'own', write: 'own' });
    expect(me.perms.Contact).toEqual({ read: 'all' });
    expect((await login('norole')).status).toBe(403);
  });

  it('Director reads everything and changes nothing', async () => {
    const { director, coord, ticket, customer } = await setup();
    const t = (await coord.post('/api/tickets', ticket()).expect(201)).body;
    expect((await director.get('/api/tickets').expect(200)).body.total).toBe(1);
    await director.get(`/api/tickets/${t.id}`).expect(200);
    await director.get(`/api/customers/${customer.id}`).expect(200);
    expect((await director.post('/api/tickets', ticket()).expect(403)).body.error).toMatch(/Not permitted: Create on Work Order\. Your roles: Director/);
    await director.post(`/api/tickets/${t.id}/activities`, { message: 'hi' }).expect(403);
  });

  it('Support Agent: own tickets only; no cancel / close; masters read-only', async () => {
    const { agent, agent2, coord, ticket, customer } = await setup();
    const own = (await agent.post('/api/tickets', ticket()).expect(201)).body;
    const other = (await coord.post('/api/tickets', ticket()).expect(201)).body;
    expect((await agent.get('/api/tickets').expect(200)).body.items.map((x: { id: number }) => x.id)).toEqual([own.id]);
    await agent.get(`/api/tickets/${other.id}`).expect(404);
    await agent2.get(`/api/tickets/${own.id}`).expect(404);
    expect((await agent.get(`/api/tickets/${own.id}`)).body.allowedMoves).not.toContain('Cancelled');
    expect((await agent.post(`/api/tickets/${own.id}/status`, { status: 'Cancelled', note: 'Customer withdrew' }).expect(403)).body.error).toMatch(/Not permitted: Cancel/);
    await agent.post(`/api/tickets/${own.id}/status`, { status: 'Resolved', resolutionType: 'Fixed remotely', resolutionNotes: 'Rebooted NVR' }).expect(200);
    await agent.post(`/api/tickets/${own.id}/feedback`, { rating: 5 }).expect(200);
    await agent.post(`/api/tickets/${own.id}/status`, { status: 'Closed' }).expect(403);
    await coord.post(`/api/tickets/${own.id}/status`, { status: 'Closed' }).expect(200);
    expect((await agent.post(`/api/customers/${customer.id}/contacts`, { contactName: 'X', mobile: '9876500099' }).expect(403)).body.error).toMatch(/Create on Contact/);
    await agent.post('/api/sync/erpnext').expect(403);
  });

  it('Engineer: only own tickets; changes status but cannot edit or log tickets', async () => {
    const { eng, coord, ticket } = await setup();
    const assigned = (await coord.post('/api/tickets', ticket({ agentId: eng.user.id })).expect(201)).body;
    await coord.post('/api/tickets', ticket()).expect(201);
    expect((await eng.get('/api/tickets').expect(200)).body.total).toBe(1);
    await eng.post('/api/tickets', ticket()).expect(403);
    await eng.put(`/api/tickets/${assigned.id}`, ticket()).expect(403);
    await eng.post(`/api/tickets/${assigned.id}/activities`, { activityType: 'Note', message: 'Reached site' }).expect(201);
    await eng.post(`/api/tickets/${assigned.id}/status`, { status: 'Resolved', resolutionType: 'Fixed on site', resolutionNotes: 'Replaced adaptor' }).expect(200);
  });
});

describe('Role Permission Manager', () => {
  it('only Admin (Role permission) opens it; Admin rows cannot be changed', async () => {
    const { coord, admin, roleId } = await setup();
    await coord.get('/api/roles').expect(403);
    await coord.get('/api/permissions?doctype=Ticket').expect(403);
    const types = (await admin.get('/api/permissions/doctypes').expect(200)).body;
    expect(types.find((d: { name: string }) => d.name === 'Ticket').actions.map((a: { key: string }) => a.key)).toContain('cancel');
    await admin.put('/api/permissions', { roleId: roleId('Admin'), doctype: 'Ticket', actions: [] }).expect(409);
  });

  it('a new role gets exactly the ticked actions; unticking takes them away at once', async () => {
    const { admin, app, customer, site, roleId } = await setup();
    const store = (await admin.post('/api/roles', { name: 'Store Keeper', description: 'Keeps the asset register' }).expect(201)).body;
    await admin.post('/api/roles', { name: 'store keeper' }).expect(422);
    await admin.post('/api/users', { fullName: 'Mohan', email: 'mohan@x.in', mobile: '9876500031', roleIds: [store.id], password: 'test-pass-123' }).expect(201);
    const mohan = await loggedIn(app, 'mohan@x.in');
    // nothing ticked yet
    await mohan.get(`/api/customers/${customer.id}`).expect(403);

    await admin.put('/api/permissions', { roleId: store.id, doctype: 'Customer', actions: ['read'] }).expect(200);
    const saved = (await admin.put('/api/permissions', { roleId: store.id, doctype: 'Asset', actions: ['create'] }).expect(200)).body;
    expect(saved.actions).toEqual(['read', 'create']); // Read comes with the others
    await admin.put('/api/permissions', { roleId: store.id, doctype: 'Asset', actions: ['bogus'] }).expect(422);
    await mohan.get(`/api/customers/${customer.id}`).expect(200);
    const asset = (await mohan.post(`/api/customers/${customer.id}/assets`, { siteId: site.id, category: 'CCTV', brand: 'Hik', modelNo: 'X', status: 'Active' }).expect(201)).body;
    expect((await mohan.put(`/api/customers/${customer.id}/assets/${asset.id}`, { siteId: site.id, category: 'CCTV', brand: 'Hik', modelNo: 'Y', status: 'Active' }).expect(403)).body.error).toMatch(/Write on Asset\. Your roles: Store Keeper/);

    await admin.put('/api/permissions', { roleId: store.id, doctype: 'Asset', actions: [] }).expect(200);
    await mohan.post(`/api/customers/${customer.id}/assets`, { siteId: site.id, category: 'CCTV', brand: 'Hik', modelNo: 'Z', status: 'Active' }).expect(403);
    const rows = (await admin.get(`/api/permissions?roleId=${store.id}`).expect(200)).body;
    expect(rows.map((x: { doctype: string }) => x.doctype)).toEqual(['Customer']);
    expect(roleId('Admin')).toBeGreaterThan(0);
  });

  it('"Only If Creator" on Ticket; two roles add up', async () => {
    const { admin, coord, agent, ticket, roleId } = await setup();
    await coord.post('/api/tickets', ticket()).expect(201);
    expect((await agent.get('/api/tickets').expect(200)).body.total).toBe(0);
    // Untick "Only If Creator" for Support Agent: all tickets
    await admin.put('/api/permissions', { roleId: roleId('Support Agent'), doctype: 'Ticket', actions: ['read', 'create', 'write', 'status', 'reopen'], onlyIfOwner: false }).expect(200);
    expect((await agent.get('/api/tickets').expect(200)).body.total).toBe(1);
    // Back to own; then add Director as a second role: reads all again
    await admin.put('/api/permissions', { roleId: roleId('Support Agent'), doctype: 'Ticket', actions: ['read', 'create', 'write', 'status', 'reopen'], onlyIfOwner: true }).expect(200);
    expect((await agent.get('/api/tickets').expect(200)).body.total).toBe(0);
    await admin.put(`/api/users/${agent.user.id}`, { fullName: 'Agent', email: 'agent@x.in', mobile: '9876500032', roleIds: [roleId('Support Agent'), roleId('Director')], isActive: true }).expect(200);
    expect((await agent.get('/api/tickets').expect(200)).body.total).toBe(1);
  });

  it('role profile gives its roles; profile in use cannot be deleted', async () => {
    const { admin, app, roleId } = await setup();
    const p = (await admin.post('/api/role-profiles', { name: 'Business Developer', roleIds: [roleId('Support Agent'), roleId('Director')] }).expect(201)).body;
    await admin.post('/api/role-profiles', { name: 'Empty', roleIds: [] }).expect(422);
    await admin.post('/api/users', { fullName: 'Kavya', email: 'kavya@x.in', mobile: '9876500033', roleProfileId: p.id, password: 'test-pass-123' }).expect(201);
    const kavya = await loggedIn(app, 'kavya@x.in');
    expect((await kavya.get('/api/auth/me')).body.user.roles).toEqual(['Director', 'Support Agent']);
    expect((await admin.del(`/api/role-profiles/${p.id}`).expect(409)).body.error).toMatch(/used by 1 user/);
  });

  it('roles: Admin is a system role; a role in use cannot be deleted', async () => {
    const { admin, roleId } = await setup();
    await admin.put(`/api/roles/${roleId('Admin')}`, { name: 'Boss', isActive: true }).expect(422);
    await admin.del(`/api/roles/${roleId('Admin')}`).expect(409);
    expect((await admin.del(`/api/roles/${roleId('Engineer')}`).expect(409)).body.error).toMatch(/1 user/);
    const tmp = (await admin.post('/api/roles', { name: 'Temp' }).expect(201)).body;
    await admin.del(`/api/roles/${tmp.id}`).expect(204);
  });
});

describe('users screen', () => {
  it('needs User permission; checks fields and duplicates', async () => {
    const { admin, coord, roleId } = await setup();
    await coord.get('/api/users').expect(403);
    const bad = await admin.post('/api/users', { fullName: 'A', email: 'nope', mobile: '123', roleIds: [], password: 'short', telegramChatId: 'abc' }).expect(422);
    expect(Object.keys(bad.body.fields).sort()).toEqual(['email', 'fullName', 'mobile', 'password', 'roleIds', 'telegramChatId']);
    await admin.post('/api/users', { fullName: 'Ravi', email: 'ravi@x.in', mobile: '9876500012', roleIds: [roleId('Support Agent')], password: 'agent-pass-1' }).expect(201);
    expect((await admin.post('/api/users', { fullName: 'Ravi 2', email: 'RAVI@x.in', mobile: '9876500013', roleIds: [roleId('Support Agent')], password: 'agent-pass-1' }).expect(422)).body.fields.email).toMatch(/Already used by Ravi/);
  });

  it('never without an active Admin; cannot lock yourself out', async () => {
    const { admin, roleId } = await setup();
    const body = { fullName: 'Admin', email: 'admin@x.in', mobile: '9876500014', roleIds: [roleId('Manager')], isActive: true };
    expect((await admin.put(`/api/users/${admin.user.id}`, body).expect(422)).body.fields.roleIds).toMatch(/own Admin role/);
    expect((await admin.put(`/api/users/${admin.user.id}`, { ...body, roleIds: [roleId('Admin')], isActive: false }).expect(422)).body.fields.isActive).toMatch(/own login/);
    await admin.put(`/api/users/${admin.user.id}`, { ...body, roleIds: [roleId('Admin'), roleId('Manager')] }).expect(200);
  });

  it('links an engineer; resets a password; user changes own password', async () => {
    const { admin, coord, eng, login, roleId } = await setup();
    const e = (await coord.post('/api/engineers', {
      engineerName: 'Rahul', erpnextEmployeeId: 'HR-EMP-1', mobile: '9876500020', baseZoneId: ZONE.dehradun, status: 'On leave', skills: [],
    }).expect(201)).body;
    const body = { fullName: 'Rahul', email: 'rahul@x.in', mobile: '9876500020', roleIds: [roleId('Engineer')], engineerId: e.id, isActive: true };
    await admin.put(`/api/users/${eng.user.id}`, body).expect(200);
    const users = (await admin.get('/api/users').expect(200)).body;
    expect(users.find((u: { id: number }) => u.id === eng.user.id)).toMatchObject({ engineerName: 'Rahul', roles: ['Engineer'] });
    expect((await admin.put(`/api/users/${coord.user.id}`, { ...body, email: 'c@x.in', roleIds: [roleId('Service Coordinator')] }).expect(422)).body.fields.engineerId).toMatch(/already linked/);

    await admin.post(`/api/users/${eng.user.id}/password`, { password: 'short' }).expect(422);
    await admin.post(`/api/users/${eng.user.id}/password`, { password: 'new-pass-2026' }).expect(200);
    expect((await login('rahul@x.in', 'new-pass-2026')).status).toBe(200);
    expect((await coord.post('/api/auth/password', { currentPassword: 'wrong', newPassword: 'another-pass-9' }).expect(422)).body.fields.currentPassword).toBeDefined();
    await coord.post('/api/auth/password', { currentPassword: 'test-pass-123', newPassword: 'another-pass-9' }).expect(200);
  });
});
