/** 1.4 Asset: rules, parent/child, warranty, lists. */
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { todayIn, warrantyStatus } from '../src/assets/assets.service.js';
import { assets } from '../src/db/schema.js';
import { db, loggedIn, makeCustomer, testApp, ZONE } from './helpers.js';

const today = todayIn('Asia/Kolkata');
const shift = (days: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const siteBody = (o: Record<string, unknown> = {}) => ({
  siteName: 'Main Campus', address: 'Haridwar Road', city: 'Roorkee', state: 'Uttarakhand', pincode: '247667',
  zoneId: ZONE.rishikesh, latitude: 29.8649, longitude: 77.8966, status: 'Active', ...o,
});

async function setup() {
  const { app } = testApp();
  const api = await loggedIn(app);
  const customer = await makeCustomer({ customerName: 'IIT Roorkee' });
  const site = (await api.post(`/api/customers/${customer.id}/sites`, siteBody()).expect(201)).body;
  const valid = (o: Record<string, unknown> = {}) => ({
    siteId: site.id, category: 'CCTV', erpnextItemCode: '', brand: 'Hikvision', modelNo: 'DS-2CD1023G0',
    serialNo: '', locationDetail: 'Main gate', parentAssetId: null, ipAddress: '', installedOn: '', erpnextSo: '',
    warrantyEnd: '', status: 'Active', ...o,
  });
  const add = (o: Record<string, unknown> = {}, customerId = customer.id) =>
    api.post(`/api/customers/${customerId}/assets`, valid(o));
  return { api, customer, site, valid, add };
}

describe('warranty status', () => {
  it('is worked out from warranty end and today', () => {
    expect(warrantyStatus(null, '2026-12-09')).toBeNull();
    expect(warrantyStatus('2026-12-09', '2026-12-09')).toBe('In warranty');
    expect(warrantyStatus('2026-12-08', '2026-12-09')).toBe('Expired');
  });

  it('uses the date in India, not the server clock (e.g. 1:00 am IST = previous day in UTC)', () => {
    expect(todayIn('Asia/Kolkata', new Date('2026-12-08T19:30:00Z'))).toBe('2026-12-09');
  });
});

describe('add asset', () => {
  it('saves all fields and gives AST-00001, AST-00002', async () => {
    const { api, add, site } = await setup();
    const a = await add({
      serialNo: 'K12345678', ipAddress: '192.168.1.64', installedOn: shift(-400), warrantyEnd: shift(330),
      erpnextItemCode: 'HIK-CAM-2MP', erpnextSo: 'SO-2025-0042',
    }).expect(201);
    expect(a.body).toMatchObject({
      assetCode: 'AST-00001', siteId: site.id, category: 'CCTV', brand: 'Hikvision', modelNo: 'DS-2CD1023G0',
      serialNo: 'K12345678', ipAddress: '192.168.1.64', erpnextItemCode: 'HIK-CAM-2MP', erpnextSo: 'SO-2025-0042',
      installedOn: shift(-400), warrantyEnd: shift(330), warrantyStatus: 'In warranty', status: 'Active', createdBy: api.user.id,
    });
    expect((await add().expect(201)).body.assetCode).toBe('AST-00002');
  });

  it('rejects every missing or wrong field with its own message', async () => {
    const { add } = await setup();
    const res = await add({
      siteId: 999999, category: 'Toaster', brand: '', modelNo: '', ipAddress: '300.1.1.1',
      installedOn: '2026-02-30', warrantyEnd: 'soon', status: 'Lost', parentAssetId: 'x',
    }).expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(
      ['brand', 'category', 'installedOn', 'ipAddress', 'modelNo', 'parentAssetId', 'siteId', 'status', 'warrantyEnd'],
    );
    expect(await db.select().from(assets)).toHaveLength(0);
  });

  it('refuses an installation date in the future and a warranty that ends before installation', async () => {
    const { add } = await setup();
    expect((await add({ installedOn: shift(1) }).expect(422)).body.fields.installedOn).toContain('future');
    expect((await add({ installedOn: shift(-10), warrantyEnd: shift(-20) }).expect(422)).body.fields.warrantyEnd).toContain('before');
  });

  it('accepts IPv6 too', async () => {
    const { add } = await setup();
    await add({ ipAddress: 'fe80::1' }).expect(201);
  });

  it("refuses another customer's site and an inactive site", async () => {
    const { api, add, customer } = await setup();
    const other = await makeCustomer();
    const otherSite = (await api.post(`/api/customers/${other.id}/sites`, siteBody()).expect(201)).body;
    const inactive = (await api.post(`/api/customers/${customer.id}/sites`, siteBody({ siteName: 'Old', status: 'Inactive' })).expect(201)).body;

    expect((await add({ siteId: otherSite.id }).expect(422)).body.fields.siteId).toContain("this customer's sites");
    expect((await add({ siteId: inactive.id }).expect(422)).body.fields.siteId).toContain('Inactive');
  });

  it('refuses the same serial number of the same brand anywhere (any case), allows it for another brand', async () => {
    const { api, add } = await setup();
    await add({ serialNo: 'K123' }).expect(201);

    const other = await makeCustomer({ customerName: 'Welham' });
    const otherSite = (await api.post(`/api/customers/${other.id}/sites`, siteBody()).expect(201)).body;
    const dup = await api
      .post(`/api/customers/${other.id}/assets`, {
        siteId: otherSite.id, category: 'CCTV', brand: 'HIKVISION', modelNo: 'X', serialNo: 'k123', status: 'Active',
      })
      .expect(422);
    expect(dup.body.fields.serialNo).toContain('AST-00001 (IIT Roorkee, Main Campus)');

    await add({ brand: 'CP Plus', serialNo: 'K123' }).expect(201);
  });

  it('empty serial numbers never clash', async () => {
    const { add } = await setup();
    await add({ serialNo: '' }).expect(201);
    await add({ serialNo: '' }).expect(201);
  });
});

describe('parent asset', () => {
  it('a camera can sit under its NVR on the same site', async () => {
    const { api, add, customer } = await setup();
    const nvr = (await add({ category: 'CCTV', modelNo: 'DS-7608NI', locationDetail: 'Server room' }).expect(201)).body;
    const cam = (await add({ parentAssetId: nvr.id }).expect(201)).body;
    expect(cam.parentAssetId).toBe(nvr.id);

    const detail = await api.get(`/api/customers/${customer.id}/assets/${nvr.id}`).expect(200);
    expect(detail.body.children.map((c: { assetCode: string }) => c.assetCode)).toEqual([cam.assetCode]);
    const camDetail = await api.get(`/api/customers/${customer.id}/assets/${cam.id}`).expect(200);
    expect(camDetail.body.parent.assetCode).toBe(nvr.assetCode);
  });

  it('refuses a parent on another site', async () => {
    const { api, add, customer } = await setup();
    const site2 = (await api.post(`/api/customers/${customer.id}/sites`, siteBody({ siteName: 'Hostel' })).expect(201)).body;
    const nvr = (await add({ siteId: site2.id }).expect(201)).body;
    expect((await add({ parentAssetId: nvr.id }).expect(422)).body.fields.parentAssetId).toContain('same site');
  });

  it('refuses loops: itself, or one of its own children', async () => {
    const { api, add, customer, valid } = await setup();
    const a = (await add().expect(201)).body;
    const b = (await add({ parentAssetId: a.id }).expect(201)).body;
    const c = (await add({ parentAssetId: b.id }).expect(201)).body;

    const self = await api.put(`/api/customers/${customer.id}/assets/${a.id}`, valid({ parentAssetId: a.id })).expect(422);
    expect(self.body.fields.parentAssetId).toContain('own parent');
    const loop = await api.put(`/api/customers/${customer.id}/assets/${a.id}`, valid({ parentAssetId: c.id })).expect(422);
    expect(loop.body.fields.parentAssetId).toContain('child');
  });

  it('an asset with children cannot move site or be removed', async () => {
    const { api, add, customer, valid } = await setup();
    const site2 = (await api.post(`/api/customers/${customer.id}/sites`, siteBody({ siteName: 'Hostel' })).expect(201)).body;
    const nvr = (await add().expect(201)).body;
    await add({ parentAssetId: nvr.id }).expect(201);

    const move = await api.put(`/api/customers/${customer.id}/assets/${nvr.id}`, valid({ siteId: site2.id })).expect(422);
    expect(move.body.fields.siteId).toContain('child assets');
    const del = await api.del(`/api/customers/${customer.id}/assets/${nvr.id}`).expect(409);
    expect(del.body.error).toContain('1 asset is connected');
  });
});

describe('edit and remove asset', () => {
  it('edits, keeping its own serial without a duplicate error; code does not change', async () => {
    const { api, add, customer, valid } = await setup();
    const a = (await add({ serialNo: 'K1' }).expect(201)).body;
    const res = await api
      .put(`/api/customers/${customer.id}/assets/${a.id}`, valid({ serialNo: 'K1', status: 'Under repair', locationDetail: 'Gate 2' }))
      .expect(200);
    expect(res.body).toMatchObject({ assetCode: 'AST-00001', status: 'Under repair', locationDetail: 'Gate 2', updatedBy: api.user.id });
  });

  it('an asset may stay on its site after the site becomes inactive', async () => {
    const { api, add, customer, site, valid } = await setup();
    const a = (await add().expect(201)).body;
    await api.put(`/api/customers/${customer.id}/sites/${site.id}`, siteBody({ status: 'Inactive' })).expect(200);
    await api.put(`/api/customers/${customer.id}/assets/${a.id}`, valid({ status: 'Scrapped' })).expect(200);
  });

  it("gives 404 for another customer's asset", async () => {
    const { api, add, valid } = await setup();
    const a = (await add().expect(201)).body;
    const other = await makeCustomer();
    await api.get(`/api/customers/${other.id}/assets/${a.id}`).expect(404);
    await api.put(`/api/customers/${other.id}/assets/${a.id}`, valid()).expect(404);
    await api.del(`/api/customers/${other.id}/assets/${a.id}`).expect(404);
  });

  it('remove is a soft delete; its serial can then be used again', async () => {
    const { api, add, customer } = await setup();
    const a = (await add({ serialNo: 'K9' }).expect(201)).body;
    await api.del(`/api/customers/${customer.id}/assets/${a.id}`).expect(204);
    const [row] = await db.select().from(assets).where(eq(assets.id, a.id));
    expect(row!.deletedAt).not.toBeNull();
    await add({ serialNo: 'K9' }).expect(201);
  });

  it('a site with assets cannot be removed', async () => {
    const { api, add, customer, site } = await setup();
    await add().expect(201);
    const res = await api.del(`/api/customers/${customer.id}/sites/${site.id}`).expect(409);
    expect(res.body.error).toContain('1 asset is registered');
  });

  it('the database refuses an asset on a site that does not exist, or its own parent', async () => {
    const { add } = await setup();
    const a = (await add().expect(201)).body;
    await expect(db.update(assets).set({ siteId: 999999 }).where(eq(assets.id, a.id))).rejects.toThrow();
    await expect(db.execute(sql`update assets set parent_asset_id = id where id = ${a.id}`)).rejects.toThrow();
  });
});

describe('asset lists', () => {
  it('searches and filters by customer, site, category, status and warranty', async () => {
    const { api, add, customer, site } = await setup();
    const site2 = (await api.post(`/api/customers/${customer.id}/sites`, siteBody({ siteName: 'Hostel' })).expect(201)).body;
    await add({ serialNo: 'CAM-1', warrantyEnd: shift(100) }); // AST-00001 in warranty
    await add({ category: 'Network', brand: 'Cisco', modelNo: 'C1000', ipAddress: '10.0.0.2', warrantyEnd: shift(-1) }); // expired
    await add({ siteId: site2.id, category: 'Fire Alarm', brand: 'Honeywell', modelNo: 'NOTIFIER', status: 'Under repair' }); // no warranty

    const codes = async (query: string) =>
      (await api.get(`/api/assets?${query}`).expect(200)).body.items.map((a: { assetCode: string }) => a.assetCode);

    expect((await codes('')).sort()).toEqual(['AST-00001', 'AST-00002', 'AST-00003']);
    expect(await codes('q=cam-1')).toEqual(['AST-00001']);
    expect(await codes('q=10.0.0.2')).toEqual(['AST-00002']);
    expect(await codes('q=honeywell')).toEqual(['AST-00003']);
    expect(await codes(`siteId=${site2.id}`)).toEqual(['AST-00003']);
    expect((await codes(`siteId=${site.id}`)).sort()).toEqual(['AST-00001', 'AST-00002']);
    expect(await codes('category=Network')).toEqual(['AST-00002']);
    expect(await codes('status=Under%20repair')).toEqual(['AST-00003']);
    expect(await codes('warranty=in')).toEqual(['AST-00001']);
    expect(await codes('warranty=expired')).toEqual(['AST-00002']);
    expect(await codes('warranty=none')).toEqual(['AST-00003']);
    expect((await codes(`customerId=${customer.id}`)).length).toBe(3);
    expect(await codes('category=Toaster')).toEqual([]); // values are Admin-editable: unknown = no match

    const first = (await api.get('/api/assets?q=cam-1').expect(200)).body.items[0];
    expect(first).toMatchObject({ customerName: 'IIT Roorkee', siteName: 'Main Campus', warrantyStatus: 'In warranty' });
  });

  it('customer page shows the number of assets per site', async () => {
    const { api, add, customer } = await setup();
    await add();
    await add();
    const res = await api.get(`/api/customers/${customer.id}`).expect(200);
    expect(res.body.sites[0].assetsCount).toBe(2);
  });

  it("lists a site's assets for choosing a parent", async () => {
    const { api, add, customer, site } = await setup();
    await add({ modelNo: 'NVR-8' });
    const res = await api.get(`/api/customers/${customer.id}/sites/${site.id}/assets`).expect(200);
    expect(res.body.map((a: { modelNo: string }) => a.modelNo)).toEqual(['NVR-8']);
  });

  it('meta lists categories, statuses and today', async () => {
    const { api } = await setup();
    const res = await api.get('/api/meta').expect(200);
    expect(res.body.assetCategories).toContain('Fire Alarm');
    expect(res.body.assetStatuses).toEqual(['Active', 'Under repair', 'Replaced', 'Scrapped']);
    expect(res.body.today).toBe(today);
  });
});

