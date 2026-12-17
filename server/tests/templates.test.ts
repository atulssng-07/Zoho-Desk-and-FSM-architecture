/** Email templates: standard + own; fill values; who may change them. */
import { describe, expect, it } from 'vitest';
import { loggedIn, makeContact, makeCustomer, makeUser, testApp } from './helpers.js';

describe('email templates', () => {
  it('standard templates; make shared and personal ones; only owner or Admin changes; values for the fields', async () => {
    const { app } = testApp();
    const coord = await loggedIn(app);
    const list = (await coord.get('/api/email-templates').expect(200)).body;
    expect(list.map((t: { name: string }) => t.name)).toEqual(['AMC renewal reminder', 'Payment reminder', 'Quotation follow-up', 'Service visit scheduled', 'Work order resolved']);
    expect(list[0]).toMatchObject({ isShared: true, canEdit: false, subject: 'AMC renewal – {{customer_name}}' });
    // Standard ones: Admin only
    expect((await coord.put(`/api/email-templates/${list[0].id}`, { name: 'x', subject: 'y' }).expect(403)).body.error).toMatch(/Only an Admin/);

    await coord.post('/api/email-templates', { name: ' ', subject: '' }).expect(422);
    expect((await coord.post('/api/email-templates', { name: 'Payment reminder', subject: 'x' }).expect(422)).body.fields).toHaveProperty('name');
    const mine = (await coord.post('/api/email-templates', { name: 'Site survey', subject: 'Site survey – {{customer_name}}', body: '<p>Dear {{contact_name}},<script>x</script></p>', isShared: false }).expect(201)).body;
    expect(mine).toMatchObject({ body: '<p>Dear {{contact_name}},</p>', isShared: false, canEdit: true });
    const shared = (await coord.post('/api/email-templates', { name: 'Holiday notice', subject: 'Office closed', body: '<p>Closed on {{today}}</p>' }).expect(201)).body;

    await makeUser('agent', 'test-pass-123', true, 'Support Agent');
    const agent = await loggedIn(app, 'agent');
    const seen = (await agent.get('/api/email-templates').expect(200)).body.map((t: { name: string }) => t.name);
    expect(seen).toContain('Holiday notice');
    expect(seen).not.toContain('Site survey'); // personal
    await agent.put(`/api/email-templates/${shared.id}`, { name: 'Holiday notice', subject: 'Changed' }).expect(403);
    await agent.put(`/api/email-templates/${mine.id}`, { name: 'x', subject: 'y' }).expect(404);
    await coord.put(`/api/email-templates/${shared.id}`, { name: 'Holiday notice', subject: 'Office closed on Friday', body: '' }).expect(200);
    await coord.del(`/api/email-templates/${mine.id}`).expect(200);

    // Director (no email right): refused
    await makeUser('dir', 'test-pass-123', true, 'Director');
    await (await loggedIn(app, 'dir')).get('/api/email-templates').expect(403);

    // Values for {{…}}
    const customer = await makeCustomer({ customerName: 'Welham Boys School' });
    await makeContact(customer.id, { contactName: 'Mr Rawat', email: 'rawat@welham.test' });
    const ctx = (await coord.get(`/api/customers/${customer.id}/email`).expect(200)).body;
    expect(ctx.vars).toMatchObject({ customer_name: 'Welham Boys School', contact_name: 'Mr Rawat', my_name: 'Test Coordinator', ticket_no: '' });
  });
});
