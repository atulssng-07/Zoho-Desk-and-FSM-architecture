/** 1.1 Customer: read-only list and detail. */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { contacts, db, loggedIn, makeContact, makeCustomer, testApp } from './helpers.js';

describe('customer list', () => {
  it('shows customers sorted A-Z with primary contact and contact count', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const zeta = await makeCustomer({ customerName: 'Zeta Hotel' });
    await makeCustomer({ customerName: 'Alpha School' });
    await makeContact(zeta.id, { contactName: 'Rakesh Kumar', mobile: '9876543210', isPrimary: true });
    await makeContact(zeta.id);

    const res = await api.get('/api/customers').expect(200);
    expect(res.body.items.map((c: { customerName: string }) => c.customerName)).toEqual(['Alpha School', 'Zeta Hotel']);
    const z = res.body.items[1];
    expect(z.primaryContact).toEqual({ name: 'Rakesh Kumar', mobile: '9876543210' });
    expect(z.contactsCount).toBe(2);
    expect(res.body.total).toBe(2);
  });

  it("shows each customer's own primary contact and count (not another customer's)", async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const a = await makeCustomer({ customerName: 'A Customer' });
    const b = await makeCustomer({ customerName: 'B Customer' });
    await makeContact(a.id, { contactName: 'Person of A', isPrimary: true });
    await makeContact(b.id, { contactName: 'Person of B', isPrimary: true });
    await makeContact(b.id);
    await makeContact(b.id);

    const res = await api.get('/api/customers').expect(200);
    const [ra, rb] = res.body.items;
    expect([ra.primaryContact.name, ra.contactsCount]).toEqual(['Person of A', 1]);
    expect([rb.primaryContact.name, rb.contactsCount]).toEqual(['Person of B', 3]);
  });

  it('does not count removed contacts', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    await makeContact(c.id);
    const removed = await makeContact(c.id);
    await db.update(contacts).set({ deletedAt: new Date() }).where(eq(contacts.id, removed.id));

    const res = await api.get('/api/customers').expect(200);
    expect(res.body.items[0].contactsCount).toBe(1);
  });

  it('searches by name, ERPNext ID, GSTIN and contact mobile', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const iit = await makeCustomer({ customerName: 'IIT Roorkee', erpnextId: 'CUST-IITR', gstin: '05AAACI1234A1Z5' });
    await makeCustomer({ customerName: 'Welham Boys School' });
    await makeContact(iit.id, { mobile: '9123456789' });

    for (const q of ['roorkee', 'CUST-IITR', '05AAACI', '9123456789']) {
      const res = await api.get(`/api/customers?q=${encodeURIComponent(q)}`).expect(200);
      expect(res.body.items.map((c: { customerName: string }) => c.customerName), q).toEqual(['IIT Roorkee']);
    }
  });

  it('treats % and _ in a search as plain text', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    await makeCustomer({ customerName: 'Plain Name' });
    const res = await api.get('/api/customers?q=%25').expect(200);
    expect(res.body.items).toEqual([]);
  });

  it('filters by status and rejects an unknown status', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    await makeCustomer({ customerName: 'Active One' });
    await makeCustomer({ customerName: 'Blocked One', status: 'Blocked' });

    const res = await api.get('/api/customers?status=Blocked').expect(200);
    expect(res.body.items.map((c: { customerName: string }) => c.customerName)).toEqual(['Blocked One']);

    const bad = await api.get('/api/customers?status=Whatever').expect(422);
    expect(bad.body.fields.status).toBeTruthy();
  });

  it('pages 25 at a time', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    for (let i = 0; i < 27; i++) await makeCustomer({ customerName: `Customer ${String(i).padStart(2, '0')}` });

    const p2 = await api.get('/api/customers?page=2').expect(200);
    expect(p2.body.items).toHaveLength(2);
    expect(p2.body.pages).toBe(2);
  });

  it('hides removed customers', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    await makeCustomer({ customerName: 'Gone', deletedAt: new Date() });
    const res = await api.get('/api/customers').expect(200);
    expect(res.body.total).toBe(0);
  });
});

describe('customer detail', () => {
  it('shows the customer and its contacts, primary first', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer({ customerName: 'ONGC Dehradun', gstin: '05AAACO1598A1ZB' });
    await makeContact(c.id, { contactName: 'Zubin' });
    await makeContact(c.id, { contactName: 'Anita Rawat', isPrimary: true });

    const res = await api.get(`/api/customers/${c.id}`).expect(200);
    expect(res.body.customer.customerName).toBe('ONGC Dehradun');
    expect(res.body.customer.gstin).toBe('05AAACO1598A1ZB');
    expect(res.body.contacts.map((x: { contactName: string }) => x.contactName)).toEqual(['Anita Rawat', 'Zubin']);
  });

  it('gives 404 for an unknown, removed or malformed id', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const gone = await makeCustomer({ deletedAt: new Date() });
    await api.get('/api/customers/999999').expect(404);
    await api.get(`/api/customers/${gone.id}`).expect(404);
    await api.get('/api/customers/abc').expect(404);
  });

  it('has no API to create, edit or delete customers', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    await api.post('/api/customers', { customerName: 'New' }).expect(404);
    await api.put(`/api/customers/${c.id}`, { customerName: 'Changed' }).expect(404);
    await api.del(`/api/customers/${c.id}`).expect(404);
  });
});
