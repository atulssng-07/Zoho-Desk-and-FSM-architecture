/** 1.5 AMC Contract: numbering, rules, status, renewal, asset links. */
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { amcStatus } from '../src/amc/amc.service.js';
import { todayIn } from '../src/assets/assets.service.js';
import { assets } from '../src/db/schema.js';
import { db, loggedIn, makeCustomer, testApp, ZONE } from './helpers.js';

const today = todayIn('Asia/Kolkata');
const shift = (days: number, from = today) => new Date(Date.parse(from) + days * 86_400_000).toISOString().slice(0, 10);
const year = today.slice(0, 4);

const siteBody = (o: Record<string, unknown> = {}) => ({
  siteName: 'Main Campus', address: 'Road', city: 'Roorkee', state: 'Uttarakhand', pincode: '247667',
  zoneId: ZONE.rishikesh, latitude: 29.86, longitude: 77.89, status: 'Active', ...o,
});

async function setup() {
  const { app } = testApp();
  const api = await loggedIn(app);
  const customer = await makeCustomer({ customerName: 'IIT Roorkee' });
  const base = `/api/customers/${customer.id}`;
  const site = (await api.post(`${base}/sites`, siteBody()).expect(201)).body;
  const site2 = (await api.post(`${base}/sites`, siteBody({ siteName: 'Hostel' })).expect(201)).body;
  const valid = (o: Record<string, unknown> = {}) => ({
    contractType: 'Comprehensive', startDate: shift(-30), endDate: shift(334), contractValue: '120000',
    categories: ['CCTV', 'Network'], siteIds: [site.id], pmVisitsPerYear: '4', partsCovered: true,
    erpnextSo: 'SO-2026-0101', renewalAlertDays: '30', notes: '', isDraft: false, ...o,
  });
  const add = (o: Record<string, unknown> = {}) => api.post(`${base}/amc`, valid(o));
  const addAsset = (o: Record<string, unknown> = {}) =>
    api.post(`${base}/assets`, { siteId: site.id, category: 'CCTV', brand: 'Hikvision', modelNo: 'X', status: 'Active', ...o });
  return { api, customer, base, site, site2, valid, add, addAsset };
}

describe('status', () => {
  const c = (o: Partial<Parameters<typeof amcStatus>[0]>) => ({
    isDraft: false, renewedById: null, startDate: '2026-01-01', endDate: '2026-12-31', renewalAlertDays: 30, ...o,
  });
  it('is worked out from draft flag, renewal and dates', () => {
    expect(amcStatus(c({ isDraft: true }), '2026-06-01')).toBe('Draft');
    expect(amcStatus(c({ renewedById: 5 }), '2026-06-01')).toBe('Renewed');
    expect(amcStatus(c({}), '2025-12-31')).toBe('Upcoming');
    expect(amcStatus(c({}), '2026-06-01')).toBe('Active');
    expect(amcStatus(c({}), '2026-12-01')).toBe('Expiring'); // 30 days left
    expect(amcStatus(c({}), '2026-11-30')).toBe('Active'); // 31 days left
    expect(amcStatus(c({}), '2026-12-31')).toBe('Expiring'); // last day
    expect(amcStatus(c({}), '2027-01-01')).toBe('Expired');
  });
});

describe('add contract', () => {
  it(`numbers AMC-${year}-001, -002, saves all fields, sites and status`, async () => {
    const { api, add, site } = await setup();
    const a = (await add().expect(201)).body;
    expect(a).toMatchObject({
      contractNo: `AMC-${year}-001`, contractType: 'Comprehensive', startDate: shift(-30), endDate: shift(334),
      contractValue: 120000, categories: ['CCTV', 'Network'], pmVisitsPerYear: 4, partsCovered: true,
      erpnextSo: 'SO-2026-0101', renewalAlertDays: 30, isDraft: false, status: 'Active', daysLeft: 334, createdBy: api.user.id,
    });
    const b = (await add({ isDraft: true }).expect(201)).body;
    expect(b.contractNo).toBe(`AMC-${year}-002`);
    expect(b.status).toBe('Draft');

    const detail = await api.get(`/api/customers/${a.customerId}/amc/${a.id}`).expect(200);
    expect(detail.body.siteIds).toEqual([site.id]);
  });

  it('rejects every missing or wrong field', async () => {
    const { add } = await setup();
    const res = await add({
      contractType: 'Gold', startDate: '2026-13-01', endDate: '', contractValue: '-5', categories: [],
      siteIds: [], pmVisitsPerYear: '60', renewalAlertDays: '400',
    }).expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(
      ['categories', 'contractType', 'contractValue', 'endDate', 'pmVisitsPerYear', 'renewalAlertDays', 'siteIds', 'startDate'],
    );
  });

  it('refuses end before start, more than 5 years, unknown category, Labour only with parts', async () => {
    const { add } = await setup();
    expect((await add({ endDate: shift(-31) }).expect(422)).body.fields.endDate).toContain('on or after');
    expect((await add({ endDate: shift(-30 + 6 * 365) }).expect(422)).body.fields.endDate).toContain('5 years');
    expect((await add({ categories: ['Toaster'] }).expect(422)).body.fields.categories).toBeTruthy();
    expect((await add({ contractType: 'Labour only', partsCovered: true }).expect(422)).body.fields.partsCovered).toContain('Labour only');
  });

  it("refuses another customer's site and an inactive site", async () => {
    const { api, add, base } = await setup();
    const other = await makeCustomer();
    const theirs = (await api.post(`/api/customers/${other.id}/sites`, siteBody()).expect(201)).body;
    const inactive = (await api.post(`${base}/sites`, siteBody({ siteName: 'Old', status: 'Inactive' })).expect(201)).body;
    expect((await add({ siteIds: [theirs.id] }).expect(422)).body.fields.siteIds).toContain("customer's sites");
    expect((await add({ siteIds: [inactive.id] }).expect(422)).body.fields.siteIds).toContain('Inactive');
  });

  it('refuses double cover: same site + category with overlapping dates; allows other cases', async () => {
    const { add, site2 } = await setup();
    await add().expect(201);
    const clash = await add({ startDate: shift(100), endDate: shift(400), categories: ['Network'] }).expect(422);
    expect(clash.body.fields.startDate).toContain(`AMC-${year}-001`);

    await add({ categories: ['Fire Alarm'] }).expect(201); // other category
    await add({ siteIds: [site2.id] }).expect(201); // other site
    await add({ startDate: shift(335), endDate: shift(700) }).expect(201); // after it ends
    await add({ isDraft: true }).expect(201); // drafts never clash
  });

  it('numbers never repeat, even when many are saved at once', async () => {
    const { add } = await setup();
    const results = await Promise.all(Array.from({ length: 6 }, () => add({ isDraft: true })));
    const nos = results.map((r) => r.body.contractNo);
    expect(new Set(nos).size).toBe(6);
  });
});

describe('edit, remove, renew', () => {
  it('a contract in force cannot go back to Draft; only Drafts can be removed', async () => {
    const { api, add, base, valid } = await setup();
    const a = (await add().expect(201)).body;
    expect((await api.put(`${base}/amc/${a.id}`, valid({ isDraft: true })).expect(422)).body.fields.isDraft).toBeTruthy();
    expect((await api.del(`${base}/amc/${a.id}`).expect(409)).body.error).toContain('Only Draft');

    const d = (await add({ isDraft: true }).expect(201)).body;
    await api.del(`${base}/amc/${d.id}`).expect(204);
    await api.get(`${base}/amc/${d.id}`).expect(404);
  });

  it("gives 404 for another customer's contract", async () => {
    const { api, add, valid } = await setup();
    const a = (await add().expect(201)).body;
    const other = await makeCustomer();
    await api.get(`/api/customers/${other.id}/amc/${a.id}`).expect(404);
    await api.put(`/api/customers/${other.id}/amc/${a.id}`, valid()).expect(404);
  });

  it('renew makes a Draft copy starting the day after; activating it marks the old Renewed and moves assets', async () => {
    const { api, add, base, addAsset } = await setup();
    const old = (await add().expect(201)).body;
    const asset = (await addAsset({ amcId: old.id }).expect(201)).body;

    const renewal = (await api.post(`${base}/amc/${old.id}/renew`).expect(201)).body;
    expect(renewal).toMatchObject({
      contractNo: `AMC-${year}-002`, status: 'Draft', renewedFromId: old.id,
      startDate: shift(335), endDate: shift(335 + 364), categories: ['CCTV', 'Network'], contractValue: 120000,
    });
    expect((await api.post(`${base}/amc/${old.id}/renew`).expect(409)).body.error).toContain('already exists');

    // Still the old one until the renewal is made active
    expect((await api.get(`${base}/amc/${old.id}`).expect(200)).body.status).toBe('Active');

    const detail = (await api.get(`${base}/amc/${renewal.id}`).expect(200)).body;
    await api.put(`${base}/amc/${renewal.id}`, { ...detail, contractValue: 130000, isDraft: false }).expect(200);

    const oldNow = (await api.get(`${base}/amc/${old.id}`).expect(200)).body;
    expect(oldNow).toMatchObject({ status: 'Renewed', renewedByNo: renewal.contractNo });
    const [a] = await db.select().from(assets).where(eq(assets.id, asset.id));
    expect(a!.amcId).toBe(renewal.id);
    expect((await api.post(`${base}/amc/${old.id}/renew`).expect(409)).body.error).toContain('already been renewed');
  });

  it('a Draft cannot be renewed', async () => {
    const { api, add, base } = await setup();
    const d = (await add({ isDraft: true }).expect(201)).body;
    await api.post(`${base}/amc/${d.id}/renew`).expect(409);
  });

  it('refuses removing a site or category that linked assets need', async () => {
    const { api, add, base, addAsset, valid, site2 } = await setup();
    const a = (await add().expect(201)).body;
    await addAsset({ amcId: a.id }).expect(201);
    const res = await api.put(`${base}/amc/${a.id}`, valid({ categories: ['Network'] })).expect(422);
    expect(res.body.fields.siteIds).toContain('1 linked asset');
    await api.put(`${base}/amc/${a.id}`, valid({ siteIds: [site2.id] })).expect(422);
    await api.put(`${base}/amc/${a.id}`, valid({ categories: ['CCTV', 'Network', 'PA'] })).expect(200);
  });
});

describe('assets and AMC', () => {
  it('an asset links to a contract covering its site and category', async () => {
    const { api, add, addAsset, base } = await setup();
    const c = (await add().expect(201)).body;
    const asset = (await addAsset({ amcId: c.id }).expect(201)).body;
    expect(asset.amcId).toBe(c.id);
    const detail = await api.get(`${base}/amc/${c.id}`).expect(200);
    expect(detail.body.assets.map((x: { id: number }) => x.id)).toEqual([asset.id]);
  });

  it('refuses a contract not covering the site or category, a Draft, or another customer’s', async () => {
    const { api, add, addAsset, site2 } = await setup();
    const c = (await add().expect(201)).body;
    const draft = (await add({ isDraft: true, categories: ['PA'] }).expect(201)).body;
    expect((await addAsset({ amcId: c.id, siteId: site2.id }).expect(422)).body.fields.amcId).toContain("site");
    expect((await addAsset({ amcId: c.id, category: 'Fire Alarm' }).expect(422)).body.fields.amcId).toContain('Fire Alarm');
    expect((await addAsset({ amcId: draft.id, category: 'PA' }).expect(422)).body.fields.amcId).toContain('Draft');

    const other = await makeCustomer();
    const theirSite = (await api.post(`/api/customers/${other.id}/sites`, siteBody()).expect(201)).body;
    const theirs = (await api.post(`/api/customers/${other.id}/amc`, {
      contractType: 'Comprehensive', startDate: shift(-1), endDate: shift(300), contractValue: 1, categories: ['CCTV'],
      siteIds: [theirSite.id], pmVisitsPerYear: 2, isDraft: false,
    }).expect(201)).body;
    expect((await addAsset({ amcId: theirs.id }).expect(422)).body.fields.amcId).toContain("customer's AMC");
  });

  it('an asset keeps its contract after it expires, but new links to expired contracts are refused', async () => {
    const { api, add, addAsset, base } = await setup();
    const c = (await add().expect(201)).body;
    const asset = (await addAsset({ amcId: c.id }).expect(201)).body;
    await db.execute(sql`update amc_contracts set start_date = ${shift(-400)}, end_date = ${shift(-2)} where id = ${c.id}`);

    await api
      .put(`${base}/assets/${asset.id}`, { siteId: asset.siteId, category: 'CCTV', brand: 'Hikvision', modelNo: 'Y', status: 'Active', amcId: c.id })
      .expect(200);
    expect((await addAsset({ amcId: c.id }).expect(422)).body.fields.amcId).toContain('Expired');
  });

  it('"Link matching assets" links unlinked, in-use assets at covered sites and categories', async () => {
    const { api, add, addAsset, base, site2 } = await setup();
    const c = (await add().expect(201)).body;
    await addAsset(); // CCTV at Main Campus -> linked
    await addAsset({ category: 'Network', brand: 'Cisco' }); // linked
    await addAsset({ category: 'Fire Alarm', brand: 'Honeywell' }); // category not covered
    await addAsset({ siteId: site2.id }); // site not covered
    await addAsset({ status: 'Scrapped' }); // not in use

    const res = await api.post(`${base}/amc/${c.id}/link-assets`).expect(200);
    expect(res.body.linked).toBe(2);
    expect((await api.post(`${base}/amc/${c.id}/link-assets`).expect(200)).body.linked).toBe(0);

    const draft = (await add({ isDraft: true }).expect(201)).body;
    await api.post(`${base}/amc/${draft.id}/link-assets`).expect(409);
  });

  it('asset list filters by contract and by covered / not covered', async () => {
    const { api, add, addAsset, customer } = await setup();
    const c = (await add().expect(201)).body;
    await addAsset({ amcId: c.id });
    await addAsset({ category: 'PA', brand: 'Bosch' });
    const n = async (q: string) => (await api.get(`/api/assets?customerId=${customer.id}&${q}`).expect(200)).body.total;
    expect(await n(`amcId=${c.id}`)).toBe(1);
    expect(await n('amc=yes')).toBe(1);
    expect(await n('amc=no')).toBe(1);
    const rows = (await api.get(`/api/assets?customerId=${customer.id}&amc=yes`).expect(200)).body.items;
    expect(rows[0].amcNo).toBe(c.contractNo);
  });

  it('the database refuses an asset pointing to a contract that does not exist', async () => {
    const { addAsset } = await setup();
    const a = (await addAsset().expect(201)).body;
    await expect(db.update(assets).set({ amcId: 999999 }).where(eq(assets.id, a.id))).rejects.toThrow();
  });
});

describe('lists and counts', () => {
  it("customer's contracts: newest end first, with sites, asset count and status", async () => {
    const { api, add, addAsset, base } = await setup();
    const old = (await add({ startDate: shift(-500), endDate: shift(-200) }).expect(201)).body;
    const cur = (await add().expect(201)).body;
    await addAsset({ amcId: cur.id });
    const res = (await api.get(`${base}/amc`).expect(200)).body;
    expect(res.map((r: { contractNo: string }) => r.contractNo)).toEqual([cur.contractNo, old.contractNo]);
    expect(res[0]).toMatchObject({ status: 'Active', siteNames: ['Main Campus'], assetsCount: 1 });
    expect(res[1].status).toBe('Expired');
  });

  it('customer page counts contacts, sites, assets and contracts', async () => {
    const { api, add, addAsset, base } = await setup();
    await add();
    await addAsset();
    const res = await api.get(base).expect(200);
    expect(res.body.counts).toEqual({ contacts: 0, sites: 2, assets: 1, amc: 1, openTickets: 0 });
  });

  it('options for the asset form list only contracts in force or past, never drafts', async () => {
    const { api, add, base } = await setup();
    await add();
    await add({ isDraft: true });
    const res = (await api.get(`${base}/amc-options`).expect(200)).body;
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ status: 'Active', categories: ['CCTV', 'Network'] });
  });
});

