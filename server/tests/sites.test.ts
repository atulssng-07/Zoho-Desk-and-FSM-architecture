/** 1.3 Site: rules, link to contacts, lists. */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sites } from '../src/db/schema.js';
import { contacts, db, loggedIn, makeContact, makeCustomer, testApp } from './helpers.js';

const valid = (o: Record<string, unknown> = {}) => ({
  siteName: 'Main Campus',
  address: 'Haridwar Road',
  city: 'Roorkee',
  state: 'Uttarakhand',
  pincode: '247667',
  zone: 'Rishikesh-Haridwar',
  latitude: '29.8649',
  longitude: '77.8966',
  geofenceM: '',
  contactId: null,
  accessNotes: 'Gate pass at main gate',
  status: 'Active',
  ...o,
});

async function setup() {
  const { app } = testApp();
  const api = await loggedIn(app);
  const customer = await makeCustomer({ customerName: 'IIT Roorkee' });
  const addSite = (o: Record<string, unknown> = {}, customerId = customer.id) =>
    api.post(`/api/customers/${customerId}/sites`, valid(o));
  return { api, customer, addSite };
}

describe('add site', () => {
  it('saves all fields, gives SITE-0001 then SITE-0002, default geo-fence 200 m', async () => {
    const { api, addSite } = await setup();
    const first = await addSite().expect(201);
    expect(first.body).toMatchObject({
      siteCode: 'SITE-0001',
      siteName: 'Main Campus',
      city: 'Roorkee',
      state: 'Uttarakhand',
      pincode: '247667',
      zone: 'Rishikesh-Haridwar',
      latitude: 29.8649,
      longitude: 77.8966,
      geofenceM: 200,
      status: 'Active',
      createdBy: api.user.id,
    });
    const second = await addSite({ siteName: 'Hostel Block' }).expect(201);
    expect(second.body.siteCode).toBe('SITE-0002');
  });

  it('rejects every missing or wrong field with its own message', async () => {
    const { addSite } = await setup();
    const res = await addSite({
      siteName: ' ', address: '', city: '', state: 'Atlantis', pincode: '012345',
      zone: 'Moon', latitude: '51.5', longitude: 'abc', geofenceM: '10', status: 'Closed',
    }).expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(
      ['address', 'city', 'geofenceM', 'latitude', 'longitude', 'pincode', 'siteName', 'state', 'status', 'zone'],
    );
    expect(await db.select().from(sites)).toHaveLength(0);
  });

  it('requires GPS', async () => {
    const { addSite } = await setup();
    const res = await addSite({ latitude: '', longitude: '' }).expect(422);
    expect(res.body.fields.latitude).toContain('inside India');
  });

  it('refuses the same site name twice for one customer (any case), allows it for another', async () => {
    const { addSite } = await setup();
    const other = await makeCustomer();
    await addSite().expect(201);
    const dup = await addSite({ siteName: 'MAIN campus' }).expect(422);
    expect(dup.body.fields.siteName).toContain('already has a site');
    await addSite({}, other.id).expect(201);
  });

  it("site contact must be the same customer's contact", async () => {
    const { addSite, customer } = await setup();
    const mine = await makeContact(customer.id);
    const theirs = await makeContact((await makeCustomer()).id);

    const bad = await addSite({ contactId: theirs.id }).expect(422);
    expect(bad.body.fields.contactId).toBeTruthy();
    const ok = await addSite({ contactId: mine.id }).expect(201);
    expect(ok.body.contactId).toBe(mine.id);
  });

  it('gives 404 for an unknown customer', async () => {
    const { api } = await setup();
    await api.post('/api/customers/999999/sites', valid()).expect(404);
  });
});

describe('edit and remove site', () => {
  it('edits a site, keeping its own name without a duplicate error, and keeps the code', async () => {
    const { api, addSite, customer } = await setup();
    const site = (await addSite().expect(201)).body;
    const res = await api
      .put(`/api/customers/${customer.id}/sites/${site.id}`, valid({ siteName: 'Main Campus', city: 'Roorkee (UK)', status: 'Inactive' }))
      .expect(200);
    expect(res.body).toMatchObject({ siteCode: 'SITE-0001', city: 'Roorkee (UK)', status: 'Inactive', updatedBy: api.user.id });
  });

  it("gives 404 for another customer's site", async () => {
    const { api, addSite } = await setup();
    const other = await makeCustomer();
    const site = (await addSite().expect(201)).body;
    await api.get(`/api/customers/${other.id}/sites/${site.id}`).expect(404);
    await api.put(`/api/customers/${other.id}/sites/${site.id}`, valid()).expect(404);
    await api.del(`/api/customers/${other.id}/sites/${site.id}`).expect(404);
  });

  it('remove is a soft delete; the name can then be used again', async () => {
    const { api, addSite, customer } = await setup();
    const site = (await addSite().expect(201)).body;
    await api.del(`/api/customers/${customer.id}/sites/${site.id}`).expect(204);

    const [row] = await db.select().from(sites).where(eq(sites.id, site.id));
    expect(row!.deletedAt).not.toBeNull();
    await api.get(`/api/customers/${customer.id}/sites/${site.id}`).expect(404);
    await addSite().expect(201);
  });

  it('refuses to remove a site that contacts are linked to', async () => {
    const { api, addSite, customer } = await setup();
    const site = (await addSite().expect(201)).body;
    await makeContact(customer.id, { siteId: site.id });
    const res = await api.del(`/api/customers/${customer.id}/sites/${site.id}`).expect(409);
    expect(res.body.error).toContain('1 contact is linked');
  });
});

describe('contacts and sites', () => {
  const contact = (o: Record<string, unknown> = {}) => ({
    contactName: 'Site Engineer', designation: '', mobile: '9876500001', whatsapp: '', email: '', isPrimary: false, ...o,
  });

  it('a contact can be linked to an active site of the same customer', async () => {
    const { api, addSite, customer } = await setup();
    const site = (await addSite().expect(201)).body;
    const res = await api.post(`/api/customers/${customer.id}/contacts`, contact({ siteId: site.id })).expect(201);
    expect(res.body.siteId).toBe(site.id);
  });

  it("refuses another customer's site and an inactive site", async () => {
    const { api, addSite, customer } = await setup();
    const other = await makeCustomer();
    const otherSite = (await addSite({}, other.id).expect(201)).body;
    const inactive = (await addSite({ siteName: 'Old Block', status: 'Inactive' }).expect(201)).body;

    const a = await api.post(`/api/customers/${customer.id}/contacts`, contact({ siteId: otherSite.id })).expect(422);
    expect(a.body.fields.siteId).toContain("this customer's sites");
    const b = await api.post(`/api/customers/${customer.id}/contacts`, contact({ siteId: inactive.id })).expect(422);
    expect(b.body.fields.siteId).toContain('Inactive');
  });

  it('a contact may keep its site after the site becomes inactive', async () => {
    const { api, addSite, customer } = await setup();
    const site = (await addSite().expect(201)).body;
    const c = (await api.post(`/api/customers/${customer.id}/contacts`, contact({ siteId: site.id })).expect(201)).body;
    await api.put(`/api/customers/${customer.id}/sites/${site.id}`, valid({ status: 'Inactive' })).expect(200);

    await api.put(`/api/customers/${customer.id}/contacts/${c.id}`, contact({ siteId: site.id, designation: 'Lead' })).expect(200);
  });

  it("removing a contact clears it as a site's contact", async () => {
    const { api, addSite, customer } = await setup();
    const c = await makeContact(customer.id);
    const site = (await addSite({ contactId: c.id }).expect(201)).body;

    await api.del(`/api/customers/${customer.id}/contacts/${c.id}`).expect(204);
    const [row] = await db.select().from(sites).where(eq(sites.id, site.id));
    expect(row!.contactId).toBeNull();
  });

  it('the database refuses a contact pointing to a site that does not exist', async () => {
    const { customer } = await setup();
    const c = await makeContact(customer.id);
    await expect(db.update(contacts).set({ siteId: 999999 }).where(eq(contacts.id, c.id))).rejects.toThrow();
  });
});

describe('site lists', () => {
  it("customer page includes the customer's sites with the site contact's name", async () => {
    const { api, addSite, customer } = await setup();
    const c = await makeContact(customer.id, { contactName: 'Rakesh Kumar' });
    await addSite({ contactId: c.id });
    const res = await api.get(`/api/customers/${customer.id}`).expect(200);
    expect(res.body.sites).toHaveLength(1);
    expect(res.body.sites[0]).toMatchObject({ siteCode: 'SITE-0001', siteName: 'Main Campus', contactName: 'Rakesh Kumar' });
  });

  it('all-sites list searches by site, city, PIN, code or customer and filters by zone, status, customer', async () => {
    const { api, addSite, customer } = await setup();
    const welham = await makeCustomer({ customerName: 'Welham Boys School' });
    await addSite();
    await addSite({ siteName: 'Academic Block', city: 'Dehradun', pincode: '248001', zone: 'Dehradun', status: 'Inactive' }, welham.id);

    const names = async (query: string) =>
      (await api.get(`/api/sites?${query}`).expect(200)).body.items.map((s: { siteName: string }) => s.siteName);

    expect(await names('')).toEqual(['Main Campus', 'Academic Block']); // IIT Roorkee before Welham
    expect(await names('q=dehradun')).toEqual(['Academic Block']);
    expect(await names('q=247667')).toEqual(['Main Campus']);
    expect(await names('q=SITE-0002')).toEqual(['Academic Block']);
    expect(await names('q=welham')).toEqual(['Academic Block']);
    expect(await names('zone=Dehradun')).toEqual(['Academic Block']);
    expect(await names('status=Active')).toEqual(['Main Campus']);
    expect(await names(`customerId=${customer.id}`)).toEqual(['Main Campus']);
    await api.get('/api/sites?zone=Moon').expect(422);
  });

  it('meta lists states and zones', async () => {
    const { api } = await setup();
    const res = await api.get('/api/meta').expect(200);
    expect(res.body.states).toContain('Uttarakhand');
    expect(res.body.zones).toContain('Dehradun');
    expect(res.body.geofenceDefault).toBe(200);
  });
});
