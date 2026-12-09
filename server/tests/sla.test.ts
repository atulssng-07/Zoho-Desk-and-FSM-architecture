/** 1.8 SLA Policy, business hours, holidays, due times, AMC link. */
import { describe, expect, it } from 'vitest';
import { loggedIn, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

async function setup(env: Record<string, string> = {}) {
  const { app, erp } = testApp(env);
  const api = await loggedIn(app);
  const manager = await makeUser('manager');
  const md = await makeUser('md');
  const rule = (priority: string, o: Record<string, unknown> = {}) => ({
    priority, responseHrs: 2, resolutionHrs: 8, businessHoursOnly: true, includeSaturday: false,
    escalateL1UserId: manager.id, escalateL2UserId: md.id, ...o,
  });
  const body = (o: Record<string, unknown> = {}) => ({
    policyName: 'Standard', isDefault: false, isActive: true, notes: '',
    rules: [rule('P1', { responseHrs: 1, resolutionHrs: 4, businessHoursOnly: false }), rule('P2', { includeSaturday: true }), rule('P3', { resolutionHrs: 24 }), rule('P4', { responseHrs: 8, resolutionHrs: 48 })],
    ...o,
  });
  const add = (o: Record<string, unknown> = {}) => api.post('/api/sla-policies', body(o));
  return { api, erp, manager, md, rule, body, add };
}

describe('SLA policy', () => {
  it('first policy becomes the default; making another default moves the mark', async () => {
    const { api, add, body } = await setup();
    const std = (await add().expect(201)).body;
    expect(std).toMatchObject({ policyName: 'Standard', isDefault: true });
    const prem = (await add({ policyName: 'Premium AMC', isDefault: true }).expect(201)).body;
    const list = (await api.get('/api/sla-policies').expect(200)).body;
    expect(list.map((p: { policyName: string; isDefault: boolean }) => [p.policyName, p.isDefault])).toEqual([['Premium AMC', true], ['Standard', false]]);
    expect(list[0].rules).toHaveLength(4);
    // the default can't be un-marked or switched off directly
    const res = await api.put(`/api/sla-policies/${prem.id}`, body({ policyName: 'Premium AMC', isDefault: false })).expect(422);
    expect(res.body.fields.isDefault).toMatch(/Make another policy the default/);
    const off = await api.put(`/api/sla-policies/${prem.id}`, body({ policyName: 'Premium AMC', isDefault: true, isActive: false })).expect(422);
    expect(off.body.fields.isActive).toMatch(/must stay active/);
    // making Standard default again
    await api.put(`/api/sla-policies/${std.id}`, body({ isDefault: true })).expect(200);
    expect((await api.get(`/api/sla-policies/${prem.id}`)).body.isDefault).toBe(false);
  });

  it('checks name, all four priorities, hours and users', async () => {
    const { add, rule, manager } = await setup();
    await add().expect(201);
    const dup = await add({ policyName: 'STANDARD' }).expect(422);
    expect(dup.body.fields.policyName).toMatch(/already exists/);
    const res = await add({
      policyName: 'Bad',
      rules: [rule('P1', { responseHrs: 0 }), rule('P2', { responseHrs: 5, resolutionHrs: 4 }), rule('P3', { resolutionHrs: 1.1, escalateL1UserId: 999 })],
    }).expect(422);
    expect(res.body.fields).toMatchObject({
      'rules.P1.responseHrs': expect.any(String),
      'rules.P2.resolutionHrs': 'Cannot be less than the first response time.',
      'rules.P3.resolutionHrs': expect.any(String),
      'rules.P3.escalateL1UserId': 'Choose an active user.',
      'rules.P4': 'Set the times for P4.',
    });
    expect(manager.id).toBeGreaterThan(0);
  });

  it('Saturday tick is ignored for a 24x7 priority', async () => {
    const { api, add, rule, body } = await setup();
    const p = (await add({ rules: [...body().rules.slice(1), rule('P1', { businessHoursOnly: false, includeSaturday: true })] }).expect(201)).body;
    const detail = (await api.get(`/api/sla-policies/${p.id}`)).body;
    expect(detail.rules.find((r: { priority: string }) => r.priority === 'P1')).toMatchObject({ businessHoursOnly: false, includeSaturday: false });
  });
});

describe('due times', () => {
  it('uses the default policy, office hours, Saturday rule and holidays', async () => {
    const { api, add } = await setup();
    await add().expect(201);
    // Friday 11 Dec 2026, 17:00 IST
    const p2 = (await api.get('/api/sla/due?priority=P2&start=2026-12-11T17:00').expect(200)).body;
    expect(new Date(p2.responseDue)).toEqual(new Date('2026-12-12T10:30:00+05:30')); // Saturday counts for P2
    const p3 = (await api.get('/api/sla/due?priority=P3&start=2026-12-11T17:00').expect(200)).body;
    expect(new Date(p3.responseDue)).toEqual(new Date('2026-12-14T10:30:00+05:30')); // Monday
    const p1 = (await api.get('/api/sla/due?priority=P1&start=2026-12-11T17:00').expect(200)).body;
    expect(new Date(p1.resolutionDue)).toEqual(new Date('2026-12-11T21:00:00+05:30')); // 24x7
    expect(new Date(p1.escalateL2At)).toEqual(new Date('2026-12-11T23:00:00+05:30'));

    await api.post('/api/holidays', { holidayDate: '2026-12-14', description: 'Test holiday' }).expect(201);
    const p3h = (await api.get('/api/sla/due?priority=P3&start=2026-12-11T17:00').expect(200)).body;
    expect(new Date(p3h.responseDue)).toEqual(new Date('2026-12-15T10:30:00+05:30'));
  });

  it('no default policy yet gives a clear message', async () => {
    const { api } = await setup();
    const res = await api.get('/api/sla/due?priority=P2').expect(409);
    expect(res.body.error).toMatch(/No default SLA policy/);
  });
});

describe('business hours and holidays', () => {
  it('saves the week and checks times', async () => {
    const { api } = await setup();
    const week = (await api.get('/api/business-hours').expect(200)).body;
    expect(week).toHaveLength(7);
    expect(week.find((d: { dayOfWeek: number }) => d.dayOfWeek === 6).isWorking).toBe(false);
    const sat = week.map((d: { dayOfWeek: number }) => (d.dayOfWeek === 6 ? { ...d, isWorking: true, endTime: '14:00' } : d));
    const saved = (await api.put('/api/business-hours', sat).expect(200)).body;
    expect(saved[6]).toMatchObject({ isWorking: true, endTime: '14:00' });
    const bad = week.map((d: { dayOfWeek: number }) => (d.dayOfWeek === 1 ? { ...d, endTime: '08:00' } : d));
    expect((await api.put('/api/business-hours', bad).expect(422)).body.fields['day.1']).toMatch(/after opening/);
    await api.put('/api/business-hours', week.slice(1)).expect(422);
  });

  it('adds, refuses duplicates, removes holidays', async () => {
    const { api } = await setup();
    const h = (await api.post('/api/holidays', { holidayDate: '2026-11-08', description: 'Diwali' }).expect(201)).body;
    expect((await api.post('/api/holidays', { holidayDate: '2026-11-08', description: 'Again' }).expect(422)).body.fields.holidayDate).toMatch(/Diwali/);
    expect((await api.post('/api/holidays', { holidayDate: '2026-02-30', description: '' }).expect(422)).body.fields).toHaveProperty('holidayDate');
    expect((await api.get('/api/holidays?year=2026').expect(200)).body.items).toHaveLength(1);
    await api.del(`/api/holidays/${h.id}`).expect(204);
    await api.del(`/api/holidays/${h.id}`).expect(404);
  });

  it('reads holidays from the ERPNext Holiday List, skipping weekly offs and keeping manual ones', async () => {
    const { api, erp } = await setup({ ERPNEXT_HOLIDAY_LISTS: 'Dreamzcraft 2026' });
    await api.post('/api/holidays', { holidayDate: '2026-08-15', description: 'Our own name' }).expect(201);
    erp.state.holidayLists['Dreamzcraft 2026'] = [
      { holiday_date: '2026-01-26', description: '<b>Republic Day</b>', weekly_off: 0 },
      { holiday_date: '2026-08-15', description: 'Independence Day', weekly_off: 0 },
      { holiday_date: '2026-01-04', description: 'Sunday', weekly_off: 1 },
    ];
    const res = (await api.post('/api/holidays/sync-erpnext').expect(200)).body;
    expect(res).toMatchObject({ read: 2, added: 1, updated: 0 });
    const items = (await api.get('/api/holidays?year=2026').expect(200)).body.items;
    expect(items.map((h: { description: string; source: string }) => [h.description, h.source])).toEqual([
      ['Republic Day', 'erpnext'],
      ['Our own name', 'manual'],
    ]);
    // Running again changes nothing
    expect((await api.post('/api/holidays/sync-erpnext').expect(200)).body).toMatchObject({ added: 0, updated: 0 });
  });

  it('sync explains a missing Holiday List setting', async () => {
    const { api } = await setup();
    expect((await api.post('/api/holidays/sync-erpnext').expect(400)).body.error).toMatch(/ERPNEXT_HOLIDAY_LISTS/);
  });

  it('sync names a Holiday List that ERPNext does not have', async () => {
    const { api } = await setup({ ERPNEXT_HOLIDAY_LISTS: 'Missing List' });
    expect((await api.post('/api/holidays/sync-erpnext').expect(502)).body.error).toMatch(/Missing List/);
  });
});

describe('AMC contract SLA policy', () => {
  it('can be set; switched-off policies refused; policy in use cannot be switched off', async () => {
    const { api, add, body } = await setup();
    await add().expect(201);
    const prem = (await add({ policyName: 'Premium AMC' }).expect(201)).body;
    const customer = await makeCustomer();
    const site = (await api.post(`/api/customers/${customer.id}/sites`, {
      siteName: 'Main', address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, latitude: 30.3, longitude: 78.0,
    }).expect(201)).body;
    const amc = {
      contractType: 'Comprehensive', startDate: '2026-04-01', endDate: '2030-03-31', contractValue: 1000, categories: ['CCTV'],
      siteIds: [site.id], pmVisitsPerYear: 2, partsCovered: true, renewalAlertDays: 30, isDraft: false, slaPolicyId: prem.id,
    };
    const c = (await api.post(`/api/customers/${customer.id}/amc`, amc).expect(201)).body;
    expect(c.slaPolicyId).toBe(prem.id);
    const list = (await api.get(`/api/customers/${customer.id}/amc`).expect(200)).body;
    expect(list[0].slaPolicyName).toBe('Premium AMC');

    const off = await api.put(`/api/sla-policies/${prem.id}`, body({ policyName: 'Premium AMC', isActive: false })).expect(422);
    expect(off.body.fields.isActive).toMatch(new RegExp(`${c.contractNo} still uses`));

    const p3 = (await add({ policyName: 'Old', isActive: false }).expect(201)).body;
    const res = await api.post(`/api/customers/${customer.id}/amc`, { ...amc, isDraft: true, categories: ['AV'], slaPolicyId: p3.id }).expect(422);
    expect(res.body.fields.slaPolicyId).toMatch(/switched off/);
  });
});
