/** 1.3 Site: rules, link to contacts, lists. */
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sites } from '../src/db/schema.js';
import { contacts, db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

const valid = (o: Record<string, unknown> = {}) => ({
  siteName: 'Main Campus',
  address: 'Haridwar Road',
  city: 'Roorkee',
  state: 'Uttarakhand',
  pincode: '247667',
  zoneId: ZONE.rishikesh,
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
      zoneId: ZONE.rishikesh,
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
      zoneId: 9999, latitude: '51.5', longitude: 'abc', geofenceM: '10', status: 'Closed',
    }).expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(
      ['address', 'city', 'geofenceM', 'latitude', 'longitude', 'pincode', 'siteName', 'state', 'status', 'zoneId'],
    );
    expect(await db.select().from(sites)).toHaveLength(0);
  });

  it('GPS may be blank (ask the customer later), but not half-filled or outside India', async () => {
    const { addSite } = await setup();
    expect((await addSite({ latitude: '', longitude: '' }).expect(201)).body).toMatchObject({ latitude: null, longitude: null });
    const res = await addSite({ siteName: 'Annex', latitude: '29.9', longitude: '' }).expect(422);
    expect(res.body.fields.longitude).toContain('inside India');
    expect((await addSite({ siteName: 'Annex', latitude: '51.5', longitude: '-0.1' }).expect(422)).body.fields.latitude).toContain('inside India');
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
    expect(res.body.sites[0]).toMatchObject({ siteCode: 'SITE-0001', siteName: 'Main Campus', contactName: 'Rakesh Kumar', zone: 'Rishikesh-Haridwar' });
  });

  it('all-sites list searches by site, city, PIN, code or customer and filters by zone, status, customer', async () => {
    const { api, addSite, customer } = await setup();
    const welham = await makeCustomer({ customerName: 'Welham Boys School' });
    await addSite();
    await addSite({ siteName: 'Academic Block', city: 'Dehradun', pincode: '248001', zoneId: ZONE.dehradun, status: 'Inactive' }, welham.id);

    const names = async (query: string) =>
      (await api.get(`/api/sites?${query}`).expect(200)).body.items.map((s: { siteName: string }) => s.siteName);

    expect(await names('')).toEqual(['Main Campus', 'Academic Block']); // IIT Roorkee before Welham
    expect(await names('q=dehradun')).toEqual(['Academic Block']);
    expect(await names('q=247667')).toEqual(['Main Campus']);
    expect(await names('q=SITE-0002')).toEqual(['Academic Block']);
    expect(await names('q=welham')).toEqual(['Academic Block']);
    expect(await names(`zoneId=${ZONE.dehradun}`)).toEqual(['Academic Block']);
    expect(await names('status=Active')).toEqual(['Main Campus']);
    expect(await names(`customerId=${customer.id}`)).toEqual(['Main Campus']);
    await api.get('/api/sites?zoneId=abc').expect(422);
  });

  it('meta lists states and the geo-fence default', async () => {
    const { api } = await setup();
    const res = await api.get('/api/meta').expect(200);
    expect(res.body.states).toContain('Uttarakhand');
    expect(res.body.geofenceDefault).toBe(200);
  });
});

describe('zone master (state + locations)', () => {
  it('creates a zone with state and cities; edits; a city cannot sit in two zones of one state', async () => {
    const { addSite } = await setup();
    await makeUser('mgr', 'test-pass-123', true, 'Manager');
    const api = await loggedIn(testApp().app, 'mgr');
    const z = (await api.post('/api/zones', { name: 'Garhwal Hills', state: 'Uttarakhand', locations: 'Srinagar, Pauri; pauri , Tehri\nUttarkashi', notes: 'Hill visits need 2 days' }).expect(201)).body;
    expect(z).toMatchObject({ name: 'Garhwal Hills', state: 'Uttarakhand', locations: ['Srinagar', 'Pauri', 'Tehri', 'Uttarkashi'] });
    expect((await api.post('/api/zones', { name: 'Tehri Zone', state: 'Uttarakhand', locations: ['tehri'] }).expect(422)).body.fields.locations).toMatch(/already in zone "Garhwal Hills"/);
    // The same city name in another state is fine
    await api.post('/api/zones', { name: 'J&K', state: 'Jammu and Kashmir', locations: ['Srinagar'] }).expect(201);
    expect((await api.post('/api/zones', { name: 'Mars', state: 'Atlantis' }).expect(422)).body.fields.state).toBeDefined();

    const ed = (await api.put(`/api/zones/${z.id}`, { name: 'Garhwal', state: 'Uttarakhand', locations: ['Srinagar', 'Pauri', 'Tehri', 'Uttarkashi', 'Chamoli'] }).expect(200)).body;
    expect(ed.locations).toHaveLength(5);
    const site = (await addSite({ zoneId: z.id }).expect(201)).body;
    const list = (await api.get('/api/zones').expect(200)).body;
    expect(list.find((x: { id: number }) => x.id === z.id)).toMatchObject({ name: 'Garhwal', siteCount: 1, engineerCount: 0 });

    // Used: cannot be removed, can be switched off; unused: removed
    expect((await api.del(`/api/zones/${z.id}`).expect(409)).body.error).toMatch(/used by 1 site/);
    await api.put(`/api/zones/${z.id}`, { ...ed, isActive: false }).expect(200);
    expect(site.zoneId).toBe(z.id);
    const spare = (await api.post('/api/zones', { name: 'Spare' }).expect(201)).body;
    await api.del(`/api/zones/${spare.id}`).expect(204);
    expect((await api.get('/api/zones')).body.map((x: { name: string }) => x.name)).not.toContain('Spare');
  });

  it('a Service Coordinator adds zones but cannot edit or remove them', async () => {
    const { api } = await setup();
    const z = (await api.post('/api/zones', { name: 'Haridwar Rural', state: 'Uttarakhand' }).expect(201)).body;
    await api.put(`/api/zones/${z.id}`, { name: 'X1', state: '' }).expect(403);
    await api.del(`/api/zones/${z.id}`).expect(403);
  });
});

describe('zones', () => {
  it('lists the starting zones A-Z', async () => {
    const { api } = await setup();
    const res = await api.get('/api/zones').expect(200);
    expect(res.body.map((z: { name: string }) => z.name)).toEqual(
      ['Dehradun', 'Delhi NCR', 'Gujarat', 'Kumaon', 'Mumbai', 'Other', 'Rishikesh-Haridwar'],
    );
  });

  it('a user adds a zone; it is saved and can be used on a site straight away', async () => {
    const { api, addSite } = await setup();
    const res = await api.post('/api/zones', { name: '  Haldwani   Nainital ' }).expect(201);
    expect(res.body).toMatchObject({ name: 'Haldwani Nainital', createdBy: api.user.id, isActive: true });

    const list = await api.get('/api/zones').expect(200);
    expect(list.body.map((z: { name: string }) => z.name)).toContain('Haldwani Nainital');

    const site = await addSite({ zoneId: res.body.id }).expect(201);
    expect(site.body.zoneId).toBe(res.body.id);
  });

  it('refuses a duplicate (any case), too short, too long or odd characters', async () => {
    const { api } = await setup();
    expect((await api.post('/api/zones', { name: 'dehradun' }).expect(422)).body.fields.name).toContain('already exists');
    await api.post('/api/zones', { name: 'D' }).expect(422);
    await api.post('/api/zones', { name: 'x'.repeat(61) }).expect(422);
    await api.post('/api/zones', { name: 'Zone <script>' }).expect(422);
    await api.post('/api/zones', {}).expect(422);
  });

  it('an inactive zone cannot be chosen for a new site, but a site may keep it', async () => {
    const { api, addSite, customer } = await setup();
    const site = (await addSite({ zoneId: ZONE.kumaon }).expect(201)).body;
    await db.execute(sql`update zones set is_active = false where id = ${ZONE.kumaon}`);

    expect((await addSite({ siteName: 'New One', zoneId: ZONE.kumaon }).expect(422)).body.fields.zoneId).toBeTruthy();
    await api.put(`/api/customers/${customer.id}/sites/${site.id}`, valid({ zoneId: ZONE.kumaon, city: 'Nainital' })).expect(200);
  });

  it('the database refuses removing a zone that sites use', async () => {
    const { addSite } = await setup();
    await addSite({ zoneId: ZONE.kumaon }).expect(201);
    await expect(db.execute(sql`delete from zones where id = ${ZONE.kumaon}`)).rejects.toThrow();
  });
});
