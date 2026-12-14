/** Customer page: Email (SMTP), WhatsApp and Call — permissions, sending, history. */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp } from './helpers.js';
import { users } from '../src/db/schema.js';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');

async function setup() {
  const t = testApp();
  const coord = await loggedIn(t.app);
  const customer = await makeCustomer({ customerName: 'Welham Boys School' });
  const primary = await makeContact(customer.id, { contactName: 'Mr Rawat', mobile: '9876500001', email: 'rawat@welham.test' });
  await makeContact(customer.id, { contactName: 'No Mail', mobile: '9876500002', isPrimary: false });
  const other = await makeCustomer({ customerName: 'Other School' });
  return { ...t, coord, customer, primary, other };
}

describe('email from the customer page', () => {
  it('context: From addresses, contacts with email, files, print formats', async () => {
    const { coord, customer } = await setup();
    const ctx = (await coord.get(`/api/customers/${customer.id}/email`).expect(200)).body;
    expect(ctx).toMatchObject({ configured: true, customerName: 'Welham Boys School', signature: '' });
    expect(ctx.from).toEqual(['Dreamzcraft Service <service@dreamzcraft.test>']);
    expect(ctx.contacts.map((c: { email: string }) => c.email)).toEqual(['rawat@welham.test']);
    expect(ctx.printFormats[0].key).toBe('customer-summary');
  });

  it('checks the form; sends with CC/BCC, copy to me, read receipt, a customer file and the printed PDF; cleans the HTML', async () => {
    const { coord, customer, other, mail } = await setup();
    const from = 'Dreamzcraft Service <service@dreamzcraft.test>';
    const url = `/api/customers/${customer.id}/email`;
    const bad = (await coord.post(url, { from: 'x@y.z', to: ['not-an-email'], subject: '', html: '' }).expect(422)).body.fields;
    expect(Object.keys(bad).sort()).toEqual(['from', 'html', 'subject', 'to']);

    // A file of another customer can't be attached
    const otherFile = (await coord.upload(`/api/attachments?refModule=Customer&refId=${other.id}`, 'other.pdf', PDF).expect(201)).body;
    expect((await coord.post(url, { from, to: ['rawat@welham.test'], subject: 'Hi', html: '<p>Hi</p>', attachmentIds: [otherFile.id] }).expect(422)).body.fields).toHaveProperty('attachments');

    // Copy to me needs my email
    expect((await coord.post(url, { from, to: ['rawat@welham.test'], subject: 'Hi', html: '<p>Hi</p>', sendMeCopy: true }).expect(422)).body.fields).toHaveProperty('sendMeCopy');
    await db.update(users).set({ email: 'coord@dreamzcraft.test' }).where(eq(users.id, coord.user.id));

    const file = (await coord.upload(`/api/attachments?refModule=Customer&refId=${customer.id}`, 'Quotation.pdf', PDF).expect(201)).body;
    const row = (await coord.post(url, {
      from,
      to: ['Rawat@Welham.test'],
      cc: ['principal@welham.test'],
      bcc: ['accounts@dreamzcraft.test'],
      subject: '  AMC renewal  ',
      html: '<p onclick="x()">Dear Sir,<script>alert(1)</script></p><table><tr><td style="color:#ff0000;position:fixed">Rate</td></tr></table><a href="javascript:alert(1)">bad</a>',
      sendMeCopy: true,
      readReceipt: true,
      attachmentIds: [file.id],
      printFormat: 'customer-summary',
    }).expect(201)).body;
    expect(row).toMatchObject({ channel: 'Email', status: 'Sent', toAddress: 'rawat@welham.test', subject: 'AMC renewal', cc: ['principal@welham.test'] });

    const m = mail.sent[0]!;
    expect(m.to).toEqual(['rawat@welham.test']);
    expect(m.bcc).toEqual(['accounts@dreamzcraft.test', 'coord@dreamzcraft.test']);
    expect(m.replyTo).toBe('coord@dreamzcraft.test');
    expect(m.headers?.['Disposition-Notification-To']).toBe('service@dreamzcraft.test');
    expect(m.html).not.toMatch(/script|onclick|javascript|position/);
    expect(m.html).toContain('color:#ff0000');
    expect(m.text).toContain('Dear Sir');
    expect(m.attachments.map((a) => a.filename)).toEqual(['Quotation.pdf', 'Welham Boys School - Summary.pdf']);
    expect(m.attachments[1]!.content.subarray(0, 4).toString()).toBe('%PDF');

    const hist = (await coord.get(`/api/customers/${customer.id}/communications`).expect(200)).body;
    expect(hist[0]).toMatchObject({ channel: 'Email', subject: 'AMC renewal', status: 'Sent', userName: 'Test Coordinator' });
    expect(hist[0].files).toHaveLength(2);
  });

  it('mail server refusing: 502 and kept as Failed', async () => {
    const { coord, customer, mail } = await setup();
    mail.state.fail = 'Invalid login: 535 Username and Password not accepted';
    const res = await coord.post(`/api/customers/${customer.id}/email`, { from: 'Dreamzcraft Service <service@dreamzcraft.test>', to: ['a@b.test'], subject: 'Hi', html: 'Hello' }).expect(502);
    expect(res.body.error).toMatch(/did not accept/);
    const hist = (await coord.get(`/api/customers/${customer.id}/communications`).expect(200)).body;
    expect(hist[0]).toMatchObject({ status: 'Failed', error: expect.stringContaining('535') });
  });
});

describe('WhatsApp / Call and permissions', () => {
  it('logs WhatsApp and calls; Role Permissions decide who may use each', async () => {
    const { app, coord, customer, primary } = await setup();
    await coord.post(`/api/customers/${customer.id}/contact-log`, { channel: 'Call', mobile: '123' }).expect(422);
    await coord.post(`/api/customers/${customer.id}/contact-log`, { channel: 'WhatsApp', mobile: '+91 98765 00001', contactId: primary.id, message: 'Namaste' }).expect(201);
    await coord.post(`/api/customers/${customer.id}/contact-log`, { channel: 'Call', mobile: '9876500001', contactId: primary.id }).expect(201);
    const hist = (await coord.get(`/api/customers/${customer.id}/communications`).expect(200)).body;
    expect(hist.map((h: { channel: string; toAddress: string; contactName: string }) => [h.channel, h.toAddress, h.contactName])).toEqual([
      ['Call', '9876500001', 'Mr Rawat'],
      ['WhatsApp', '9876500001', 'Mr Rawat'],
    ]);
    expect((await coord.get(`/api/customers/${customer.id}/communications?channel=Call`).expect(200)).body).toHaveLength(1);

    // Director: history only
    await makeUser('dir', 'test-pass-123', true, 'Director');
    const dir = await loggedIn(app, 'dir');
    await dir.get(`/api/customers/${customer.id}/communications`).expect(200);
    expect((await dir.get(`/api/customers/${customer.id}/email`).expect(403)).body.error).toMatch(/Role Permissions → Communication/);
    await dir.post(`/api/customers/${customer.id}/contact-log`, { channel: 'WhatsApp', mobile: '9876500001' }).expect(403);
    // Engineer: call only
    await makeUser('eng', 'test-pass-123', true, 'Engineer');
    const eng = await loggedIn(app, 'eng');
    expect((await eng.get('/api/auth/me').expect(200)).body.user.perms.Communication).toEqual({ call: 'all' });

    // Signature
    await coord.put('/api/my/signature', { signature: '<p><b>Nitin Jain</b><script>x</script></p>' }).expect(200);
    expect((await coord.get('/api/my/signature').expect(200)).body.signature).toBe('<p><b>Nitin Jain</b></p>');
  });
});
