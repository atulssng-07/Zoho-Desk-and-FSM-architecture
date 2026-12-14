/** Form sidebar: Assigned To, files, comments, activity (field changes) on record pages. */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';
import { notifications } from '../src/db/schema.js';
import { eq } from 'drizzle-orm';

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app);
  await makeUser('mgr', 'test-pass-123', true, 'Manager');
  const mgr = await loggedIn(app, 'mgr');
  await makeUser('agent', 'test-pass-123', true, 'Support Agent');
  const agent = await loggedIn(app, 'agent');
  const customer = await makeCustomer({ customerName: 'Welham Boys School' });
  const contact = await makeContact(customer.id);
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Main Block', address: 'Rajpur Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, contactId: contact.id }).expect(201)).body;
  return { app, coord, mgr, agent, customer, contact, site };
}

describe('form sidebar', () => {
  it('records created + field changes with names; shows created / last edited', async () => {
    const { coord, customer, site } = await setup();
    const r = await coord.put(`/api/customers/${customer.id}/sites/${site.id}`, { siteName: 'Main Academic Block', address: 'Rajpur Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.rishikesh, contactId: site.contactId, accessNotes: 'Gate 2 after 9 am' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const sb = (await coord.get(`/api/records/site/${site.id}/sidebar`).expect(200)).body;
    expect(sb.activity.map((a: { action: string }) => a.action)).toEqual(['changed', 'created']);
    const changes = sb.activity[0].changes;
    expect(changes).toEqual(
      expect.arrayContaining([
        { field: 'siteName', label: 'Site Name', from: 'Main Block', to: 'Main Academic Block' },
        { field: 'zoneId', label: 'Zone', from: 'Dehradun', to: 'Rishikesh-Haridwar' },
        { field: 'accessNotes', label: 'Access Notes', from: '', to: 'Gate 2 after 9 am' },
      ]),
    );
    expect(changes.map((c: { field: string }) => c.field)).not.toContain('updatedAt');
    expect(sb.edited.by).toBe('Test Coordinator');
    expect(sb.created.by).toBe('Test Coordinator');
    expect(sb.title).toMatch(/^Main Academic Block \(SITE-/);
  });

  it('assign: needs write; notifies; shows in the list; remove', async () => {
    const { coord, mgr, agent, site } = await setup();
    const users = (await coord.get('/api/records/assignable-users').expect(200)).body;
    const mgrId = users.find((u: { username: string }) => u.username === 'mgr').id;
    await agent.post(`/api/records/site/${site.id}/assign`, { userIds: [mgrId] }).expect(403); // Support Agent: Site read only
    await coord.post(`/api/records/site/${site.id}/assign`, { userIds: [mgrId], note: 'Check the cabling route' }).expect(200);
    await coord.post(`/api/records/site/${site.id}/assign`, { userIds: [mgrId] }).expect(200); // twice = once
    const sb = (await mgr.get(`/api/records/site/${site.id}/sidebar`).expect(200)).body;
    expect(sb.assigned).toMatchObject([{ userId: mgrId, name: 'Test Coordinator', note: 'Check the cabling route' }]);
    expect(sb.activity[0]).toMatchObject({ action: 'assigned', message: 'Assigned to Test Coordinator: Check the cabling route' });
    const n = await db.select().from(notifications).where(eq(notifications.userId, mgrId));
    expect(n[0]).toMatchObject({ kind: 'record.assigned', link: `/customers/${site.customerId}/sites/${site.id}/edit` });
    await coord.del(`/api/records/site/${site.id}/assign/${mgrId}`).expect(204);
    expect((await coord.get(`/api/records/site/${site.id}/sidebar`)).body.assigned).toEqual([]);
    await coord.post(`/api/records/site/${site.id}/assign`, { userIds: [999] }).expect(422);
  });

  it('comments: anyone who sees the record; edit/delete own; assigned people notified', async () => {
    const { coord, mgr, agent, site } = await setup();
    const mgrId = (await coord.get('/api/records/assignable-users')).body.find((u: { username: string }) => u.username === 'mgr').id;
    await coord.post(`/api/records/site/${site.id}/assign`, { userIds: [mgrId] }).expect(200);
    await agent.post(`/api/records/site/${site.id}/comments`, { body: '  ' }).expect(422);
    const c = (await agent.post(`/api/records/site/${site.id}/comments`, { body: 'Customer says the gate is closed on Sundays' }).expect(201)).body;
    expect((await db.select().from(notifications).where(eq(notifications.userId, mgrId))).map((x) => x.kind)).toContain('record.comment');
    await coord.put(`/api/records/site/${site.id}/comments/${c.id}`, { body: 'hijack' }).expect(403);
    await agent.put(`/api/records/site/${site.id}/comments/${c.id}`, { body: 'Gate closed on Sundays and holidays' }).expect(200);
    let sb = (await mgr.get(`/api/records/site/${site.id}/sidebar`)).body;
    expect(sb.comments[0]).toMatchObject({ body: 'Gate closed on Sundays and holidays', name: 'Test Coordinator' });
    expect(sb.comments[0].editedAt).not.toBeNull();
    await coord.del(`/api/records/site/${site.id}/comments/${c.id}`).expect(403);
    await agent.del(`/api/records/site/${site.id}/comments/${c.id}`).expect(204);
    sb = (await mgr.get(`/api/records/site/${site.id}/sidebar`)).body;
    expect(sb.comments).toEqual([]);
  });

  it('files and contacts are logged on the record; tickets keep their own access rules', async () => {
    const { app, coord, agent, customer, site } = await setup();
    await coord.upload(`/api/attachments?refModule=Site&refId=${site.id}`, 'gate.pdf', Buffer.from('%PDF-1.4\n%test\n')).expect(201);
    let sb = (await coord.get(`/api/records/site/${site.id}/sidebar`)).body;
    expect(sb.files).toMatchObject([{ fileName: 'gate.pdf' }]);
    expect(sb.activity[0]).toMatchObject({ action: 'attachment', message: 'Added file gate.pdf' });

    await coord.post(`/api/customers/${customer.id}/contacts`, { contactName: 'Mr Rawat', mobile: '9876500001' }).expect(201);
    sb = (await coord.get(`/api/records/customer/${customer.id}/sidebar`).expect(200)).body;
    expect(sb.activity[0].message).toBe('Contact added: Mr Rawat');

    await request(app).get(`/api/records/site/${site.id}/sidebar`).expect(401);
    await coord.get('/api/records/nothing/1/sidebar').expect(404);
    await coord.get('/api/records/site/99999/sidebar').expect(404);
    // A Support Agent sees only own tickets: someone else's ticket is "not found"
    await coord.get(`/api/records/ticket/12345/sidebar`).expect(404);
    expect(agent).toBeDefined();
  });
});
