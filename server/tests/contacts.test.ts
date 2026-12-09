/** 1.2 Contact: added, edited and removed inside its customer. */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { contacts, db, loggedIn, makeContact, makeCustomer, testApp } from './helpers.js';

const valid = (overrides: Record<string, unknown> = {}) => ({
  contactName: 'Rakesh Kumar',
  designation: 'Estate Officer',
  mobile: '+91 98765 43210',
  whatsapp: '',
  email: 'Rakesh@Example.COM',
  isPrimary: false,
  ...overrides,
});

const get = async (id: number) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0]!;

describe('add contact', () => {
  it('saves clean numbers and email, defaults WhatsApp, records who added it', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();

    const res = await api.post(`/api/customers/${c.id}/contacts`, valid()).expect(201);
    expect(res.body.mobile).toBe('9876543210');
    expect(res.body.whatsapp).toBe('9876543210');
    expect(res.body.email).toBe('rakesh@example.com');
    expect(res.body.erpnextId).toBeNull();
    expect(res.body.createdBy).toBe(api.user.id);
    expect(res.body.updatedBy).toBe(api.user.id);
  });

  it('rejects missing name and bad mobile, WhatsApp and email, field by field', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();

    const res = await api
      .post(`/api/customers/${c.id}/contacts`, valid({ contactName: '  ', mobile: '12345', whatsapp: '555', email: 'not-an-email' }))
      .expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(['contactName', 'email', 'mobile', 'whatsapp']);
    expect(res.body.fields.mobile).toBe('Enter a valid 10-digit Indian mobile number.');
    expect(await db.select().from(contacts)).toHaveLength(0);
  });

  it('refuses the same mobile twice for one customer but allows it for another', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const other = await makeCustomer();
    await makeContact(c.id, { mobile: '9876543210' });

    const dup = await api.post(`/api/customers/${c.id}/contacts`, valid({ mobile: '09876543210' })).expect(422);
    expect(dup.body.fields.mobile).toBe('This customer already has a contact with this mobile number.');
    await api.post(`/api/customers/${other.id}/contacts`, valid({ mobile: '9876543210' })).expect(201);
  });

  it("allows a removed contact's mobile again", async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const old = await makeContact(c.id, { mobile: '9876543210' });
    await db.update(contacts).set({ deletedAt: new Date() }).where(eq(contacts.id, old.id));

    await api.post(`/api/customers/${c.id}/contacts`, valid({ mobile: '9876543210' })).expect(201);
  });

  it('gives 404 for an unknown customer', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    await api.post('/api/customers/999999/contacts', valid()).expect(404);
  });
});

describe('primary contact', () => {
  it('a new primary contact replaces the old one', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const old = await makeContact(c.id, { isPrimary: true });

    await api.post(`/api/customers/${c.id}/contacts`, valid({ isPrimary: true })).expect(201);

    expect((await get(old.id)).isPrimary).toBe(false);
    const primaries = await db.select().from(contacts).where(eq(contacts.isPrimary, true));
    expect(primaries).toHaveLength(1);
  });

  it('"Make primary" moves the flag', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const a = await makeContact(c.id, { isPrimary: true });
    const b = await makeContact(c.id);

    await api.post(`/api/customers/${c.id}/contacts/${b.id}/primary`).expect(200);

    expect((await get(b.id)).isPrimary).toBe(true);
    expect((await get(a.id)).isPrimary).toBe(false);
  });

  it('the database itself refuses two primary contacts', async () => {
    const c = await makeCustomer();
    await makeContact(c.id, { isPrimary: true });
    const other = await makeContact(c.id);
    await expect(db.update(contacts).set({ isPrimary: true }).where(eq(contacts.id, other.id))).rejects.toThrow();
  });
});

describe('edit and remove', () => {
  it('edits a local contact, keeping its own mobile without a duplicate error', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const contact = await makeContact(c.id, { mobile: '9876543210' });

    const res = await api
      .put(`/api/customers/${c.id}/contacts/${contact.id}`, valid({ contactName: 'Rakesh K.', mobile: '9876543210' }))
      .expect(200);
    expect(res.body.contactName).toBe('Rakesh K.');
    expect(res.body.updatedBy).toBe(api.user.id);
  });

  it('refuses to edit or remove an ERPNext contact', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const contact = await makeContact(c.id, { contactName: 'From ERP', erpnextId: 'CONT-0001' });

    const edit = await api.put(`/api/customers/${c.id}/contacts/${contact.id}`, valid()).expect(409);
    expect(edit.body.error).toContain('comes from ERPNext');
    await api.del(`/api/customers/${c.id}/contacts/${contact.id}`).expect(409);

    const row = await get(contact.id);
    expect(row.contactName).toBe('From ERP');
    expect(row.deletedAt).toBeNull();
  });

  it("gives 404 for another customer's contact", async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const contact = await makeContact((await makeCustomer()).id);

    await api.put(`/api/customers/${c.id}/contacts/${contact.id}`, valid()).expect(404);
    await api.del(`/api/customers/${c.id}/contacts/${contact.id}`).expect(404);
    await api.post(`/api/customers/${c.id}/contacts/${contact.id}/primary`).expect(404);
  });

  it('remove is a soft delete that records who removed it', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const contact = await makeContact(c.id);

    await api.del(`/api/customers/${c.id}/contacts/${contact.id}`).expect(204);

    const row = await get(contact.id);
    expect(row.deletedAt).not.toBeNull();
    expect(row.updatedBy).toBe(api.user.id);
    const detail = await api.get(`/api/customers/${c.id}`).expect(200);
    expect(detail.body.contacts).toHaveLength(0);
  });

  it('refuses to remove the primary contact while others exist', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const primary = await makeContact(c.id, { isPrimary: true });
    await makeContact(c.id);

    const res = await api.del(`/api/customers/${c.id}/contacts/${primary.id}`).expect(409);
    expect(res.body.error).toContain('Make another contact primary');
    expect((await get(primary.id)).deletedAt).toBeNull();
  });

  it('allows removing the only (primary) contact', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const c = await makeCustomer();
    const only = await makeContact(c.id, { isPrimary: true });
    await api.del(`/api/customers/${c.id}/contacts/${only.id}`).expect(204);
  });
});
