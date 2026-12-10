/** Setup → Dropdown Options: Admin edits drop-down values; forms follow. */
import { describe, expect, it } from 'vitest';
import { db, loggedIn, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';
import { sql } from 'drizzle-orm';

async function setup() {
  const { app } = testApp();
  await makeUser('nitin', 'test-pass-123', true, 'Admin');
  const admin = await loggedIn(app, 'nitin');
  const coord = await loggedIn(app);
  return { app, admin, coord };
}

type Opt = { id: number; value: string; isActive: boolean; isSystem: boolean; usedCount: number };
const listOf = async (api: Awaited<ReturnType<typeof setup>>['admin'], key: string) =>
  ((await api.get('/api/options').expect(200)).body.lists as { key: string; values: Opt[] }[]).find((l) => l.key === key)!.values;

describe('dropdown options', () => {
  it('only Admin can see or change them', async () => {
    const { coord, admin } = await setup();
    await coord.get('/api/options').expect(403);
    await coord.post('/api/options/ticketSources', { value: 'Telegram' }).expect(403);
    const body = (await admin.get('/api/options').expect(200)).body;
    expect(body.lists.map((l: { key: string }) => l.key)).toContain('callTypes');
    expect(body.fixed.find((f: { key: string }) => f.key === 'ticketStatuses').values).toContain('Closed');
  });

  it('add, order, hide and delete; forms accept only visible values', async () => {
    const { admin, coord } = await setup();
    const added = (await admin.post('/api/options/ticketSources', { value: '  Telegram  ' }).expect(201)).body;
    expect(added.value).toBe('Telegram');
    expect((await admin.post('/api/options/ticketSources', { value: 'telegram' }).expect(422)).body.fields.value).toMatch(/already/);
    expect((await admin.post('/api/options/ticketSources', { value: 'x'.repeat(21) }).expect(422)).body.fields.value).toMatch(/20/);
    await admin.post('/api/options/nope', { value: 'X' }).expect(404);

    let meta = (await coord.get('/api/meta').expect(200)).body;
    expect(meta.ticketSources.at(-1)).toBe('Telegram');

    // Move Telegram to the top
    const vals = await listOf(admin, 'ticketSources');
    const ids = [added.id, ...vals.filter((v) => v.id !== added.id).map((v) => v.id)];
    await admin.put('/api/options/ticketSources/order', { ids }).expect(200);
    await admin.put('/api/options/ticketSources/order', { ids: ids.slice(1) }).expect(409);
    meta = (await coord.get('/api/meta').expect(200)).body;
    expect(meta.ticketSources[0]).toBe('Telegram');

    // An asset in a new category
    const cam = (await admin.post('/api/options/assetCategories', { value: 'Thermal Camera' }).expect(201)).body;
    const customer = await makeCustomer();
    const site = (await coord.post(`/api/customers/${customer.id}/sites`, {
      siteName: 'Main', address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, latitude: 30.3, longitude: 78.0,
    }).expect(201)).body;
    const assetBody = (category: string, serialNo: string) => ({ siteId: site.id, category, brand: 'Hikvision', modelNo: 'T1', serialNo, status: 'Active' });
    const asset = (await coord.post(`/api/customers/${customer.id}/assets`, assetBody('Thermal Camera', 'S1')).expect(201)).body;

    // Used: cannot delete, can hide; hidden value refused for new records, kept on the old one
    expect((await admin.del(`/api/options/values/${cam.id}`).expect(409)).body.error).toMatch(/used in 1 record/);
    await admin.put(`/api/options/values/${cam.id}`, { isActive: false }).expect(200);
    meta = (await coord.get('/api/meta').expect(200)).body;
    expect(meta.assetCategories).not.toContain('Thermal Camera');
    expect(meta.optionsAll.assetCategories).toContain('Thermal Camera');
    expect((await coord.post(`/api/customers/${customer.id}/assets`, assetBody('Thermal Camera', 'S2')).expect(422)).body.fields).toHaveProperty('category');
    await coord.put(`/api/customers/${customer.id}/assets/${asset.id}`, { ...assetBody('Thermal Camera', 'S1'), modelNo: 'T2' }).expect(200);
    // Filters still find it
    expect((await coord.get('/api/assets?category=Thermal%20Camera').expect(200)).body.total).toBe(1);

    // Unused: delete
    const spare = (await admin.post('/api/options/ticketSources', { value: 'Fax' }).expect(201)).body;
    await admin.del(`/api/options/values/${spare.id}`).expect(204);
    expect((await listOf(admin, 'assetCategories')).find((v) => v.value === 'Thermal Camera')).toMatchObject({ isActive: false, usedCount: 1 });
  });

  it('rename changes the records too; locked values stay fixed; one value must stay', async () => {
    const { admin } = await setup();
    await db.execute(sql`insert into skills (name, category) values ('IP cameras', 'CCTV')`);
    const cctv = (await listOf(admin, 'assetCategories')).find((v) => v.value === 'CCTV')!;
    const r = (await admin.put(`/api/options/values/${cctv.id}`, { value: 'CCTV / Surveillance' }).expect(200)).body;
    expect(r.renamedRecords).toBe(1);
    const [skill] = (await db.execute<{ category: string }>(sql`select category from skills`)).rows;
    expect(skill!.category).toBe('CCTV / Surveillance');

    const complaint = (await listOf(admin, 'callTypes')).find((v) => v.value === 'Complaint')!;
    expect(complaint.isSystem).toBe(true);
    await admin.put(`/api/options/values/${complaint.id}`, { value: 'Fault' }).expect(409);
    await admin.put(`/api/options/values/${complaint.id}`, { isActive: false }).expect(409);
    await admin.del(`/api/options/values/${complaint.id}`).expect(409);

    const methods = await listOf(admin, 'approvalMethods');
    for (const m of methods.slice(1)) await admin.del(`/api/options/values/${m.id}`).expect(204);
    expect((await admin.del(`/api/options/values/${methods[0]!.id}`).expect(409)).body.error).toMatch(/at least one/);
  });
});
