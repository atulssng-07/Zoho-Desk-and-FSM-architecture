/** 1.13 Users and roles: what each role can and cannot do. */
import { describe, expect, it } from 'vitest';
import { loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app); // Service Coordinator
  await makeUser('admin', 'test-pass-123', true, 'Admin');
  await makeUser('agent', 'test-pass-123', true, 'Support Agent');
  await makeUser('agent2', 'test-pass-123', true, 'Support Agent');
  await makeUser('eng', 'test-pass-123', true, 'Engineer');
  await makeUser('director', 'test-pass-123', true, 'Director');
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
  return { app, coord, admin, agent, agent2, eng, director, customer, site, ticket };
}

describe('roles', () => {
  it('login with email too; /auth/me gives role and permissions', async () => {
    const { admin, app } = await setup();
    const u = (await admin.post('/api/users', { fullName: 'Saniya', email: 'Saniya@Dreamzcraft.net', mobile: '9876500011', role: 'Service Coordinator', password: 'service-2026' }).expect(201)).body;
    expect(u).toMatchObject({ username: 'saniya@dreamzcraft.net', role: 'Service Coordinator' });
    expect(u.passwordHash).toBeUndefined();
    const { default: request } = await import('supertest');
    const me = request.agent(app);
    await me.post('/api/auth/login').set('X-Requested-With', 'HelpDeskPro').send({ username: 'SANIYA@dreamzcraft.net', password: 'service-2026' }).expect(200);
    const body = (await me.get('/api/auth/me').expect(200)).body.user;
    expect(body).toMatchObject({ role: 'Service Coordinator', isAdmin: false });
    expect(body.permissions).toEqual(expect.arrayContaining(['editMasters', 'createTicket', 'seeAllTickets']));
    expect(body.permissions).not.toContain('manageUsers');
  });

  it('Director reads everything and changes nothing', async () => {
    const { director, coord, ticket, customer } = await setup();
    const t = (await coord.post('/api/tickets', ticket()).expect(201)).body;
    expect((await director.get('/api/tickets').expect(200)).body.total).toBe(1);
    await director.get(`/api/tickets/${t.id}`).expect(200);
    await director.get(`/api/customers/${customer.id}`).expect(200);
    expect((await director.post('/api/tickets', ticket()).expect(403)).body.error).toMatch(/Director/);
    await director.post(`/api/tickets/${t.id}/activities`, { message: 'hi' }).expect(403);
  });

  it('Support Agent: logs tickets, sees only own, cannot change masters, cancel or close', async () => {
    const { agent, agent2, coord, ticket, customer } = await setup();
    const own = (await agent.post('/api/tickets', ticket()).expect(201)).body;
    const other = (await coord.post('/api/tickets', ticket()).expect(201)).body;
    const list = (await agent.get('/api/tickets').expect(200)).body;
    expect(list.items.map((x: { id: number }) => x.id)).toEqual([own.id]);
    await agent.get(`/api/tickets/${other.id}`).expect(404);
    await agent2.get(`/api/tickets/${own.id}`).expect(404);

    const detail = (await agent.get(`/api/tickets/${own.id}`).expect(200)).body;
    expect(detail.allowedMoves).not.toContain('Cancelled');
    expect((await agent.post(`/api/tickets/${own.id}/status`, { status: 'Cancelled', note: 'Customer withdrew' }).expect(403)).body.error).toMatch(/Only a Service Coordinator or Manager can cancel/);
    await agent.post(`/api/tickets/${own.id}/status`, { status: 'Resolved', resolutionType: 'Fixed remotely', resolutionNotes: 'Rebooted NVR' }).expect(200);
    await agent.post(`/api/tickets/${own.id}/feedback`, { rating: 5 }).expect(200);
    expect((await agent.post(`/api/tickets/${own.id}/status`, { status: 'Closed' }).expect(403)).body.error).toMatch(/close/);
    await coord.post(`/api/tickets/${own.id}/status`, { status: 'Closed' }).expect(200);

    expect((await agent.post(`/api/customers/${customer.id}/contacts`, { contactName: 'X', mobile: '9876500099' }).expect(403)).body.error).toMatch(/can view this but not change it/);
    await agent.get(`/api/customers/${customer.id}`).expect(200);
    await agent.post('/api/sync/erpnext').expect(403);
  });

  it('Engineer: only assigned tickets; reports work but cannot edit or log tickets', async () => {
    const { eng, coord, ticket, site } = await setup();
    const assigned = (await coord.post('/api/tickets', ticket({ agentId: eng.user.id })).expect(201)).body;
    await coord.post('/api/tickets', ticket()).expect(201);
    expect((await eng.get('/api/tickets').expect(200)).body.total).toBe(1);
    await eng.post('/api/tickets', ticket()).expect(403);
    await eng.put(`/api/tickets/${assigned.id}`, ticket()).expect(403);
    await eng.post(`/api/tickets/${assigned.id}/activities`, { activityType: 'Note', message: 'Reached site' }).expect(201);
    await eng.post(`/api/tickets/${assigned.id}/status`, { status: 'In Progress' }).expect(200);
    await eng.post(`/api/tickets/${assigned.id}/status`, { status: 'On Hold: Customer' }).expect(403);
    await eng.post(`/api/tickets/${assigned.id}/status`, { status: 'Resolved', resolutionType: 'Fixed on site', resolutionNotes: 'Replaced adaptor' }).expect(200);
    await eng.post(`/api/attachments?refModule=Site&refId=${site.id}`).expect(403);
  });
});

describe('users screen (Admin only)', () => {
  it('only Admin; checks fields and duplicates', async () => {
    const { admin, coord } = await setup();
    await coord.get('/api/users').expect(403);
    const bad = await admin.post('/api/users', { fullName: 'A', email: 'nope', mobile: '123', role: 'Boss', password: 'short', telegramChatId: 'abc' }).expect(422);
    expect(Object.keys(bad.body.fields).sort()).toEqual(['email', 'fullName', 'mobile', 'password', 'role', 'telegramChatId']);
    await admin.post('/api/users', { fullName: 'Ravi', email: 'ravi@x.in', mobile: '9876500012', role: 'Support Agent', password: 'agent-pass-1' }).expect(201);
    expect((await admin.post('/api/users', { fullName: 'Ravi 2', email: 'RAVI@x.in', mobile: '9876500013', role: 'Support Agent', password: 'agent-pass-1' }).expect(422)).body.fields.email).toMatch(/Already used by Ravi/);
  });

  it('never without an active Admin; cannot lock yourself out', async () => {
    const { admin } = await setup();
    const me = admin.user;
    const body = { fullName: 'Admin', email: 'admin@x.in', mobile: '9876500014', role: 'Manager', isActive: true };
    expect((await admin.put(`/api/users/${me.id}`, body).expect(422)).body.fields.role).toMatch(/own Admin role/);
    expect((await admin.put(`/api/users/${me.id}`, { ...body, role: 'Admin', isActive: false }).expect(422)).body.fields.isActive).toMatch(/own login/);
    await admin.put(`/api/users/${me.id}`, { ...body, role: 'Admin' }).expect(200);
  });

  it('links an engineer; resets a password; user changes own password', async () => {
    const { admin, coord, eng, app } = await setup();
    const e = (await coord.post('/api/engineers', {
      engineerName: 'Rahul', erpnextEmployeeId: 'HR-EMP-1', mobile: '9876500020', baseZoneId: ZONE.dehradun, status: 'On leave', skills: [],
    }).expect(201)).body;
    const body = { fullName: 'Rahul', email: 'rahul@x.in', mobile: '9876500020', role: 'Engineer', engineerId: e.id, isActive: true };
    await admin.put(`/api/users/${eng.user.id}`, body).expect(200);
    const users = (await admin.get('/api/users').expect(200)).body;
    expect(users.find((u: { id: number }) => u.id === eng.user.id).engineerName).toBe('Rahul');
    expect((await admin.put(`/api/users/${coord.user.id}`, { ...body, email: 'c@x.in', role: 'Service Coordinator' }).expect(422)).body.fields.engineerId).toMatch(/already linked/);

    await admin.post(`/api/users/${eng.user.id}/password`, { password: 'short' }).expect(422);
    await admin.post(`/api/users/${eng.user.id}/password`, { password: 'new-pass-2026' }).expect(200);
    const { default: request } = await import('supertest');
    const a = request.agent(app);
    await a.post('/api/auth/login').set('X-Requested-With', 'HelpDeskPro').send({ username: 'rahul@x.in', password: 'new-pass-2026' }).expect(200);

    expect((await coord.post('/api/auth/password', { currentPassword: 'wrong', newPassword: 'another-pass-9' }).expect(422)).body.fields.currentPassword).toBeDefined();
    await coord.post('/api/auth/password', { currentPassword: 'test-pass-123', newPassword: 'another-pass-9' }).expect(200);
  });
});
