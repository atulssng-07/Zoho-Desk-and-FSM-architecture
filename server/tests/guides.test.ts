/** Module guides (help box): per-user state, admin editing, important change shows it again; breadcrumb names follow permissions. */
import { describe, expect, it } from 'vitest';
import { loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

describe('module guides', () => {
  it('each user keeps their own expanded / collapsed / hidden choice; admin edits, restores and resets', async () => {
    const { app } = testApp();
    const coord = await loggedIn(app);
    await makeUser('other', 'test-pass-123', true, 'Service Coordinator');
    const other = await loggedIn(app, 'other');
    await makeUser('admin', 'test-pass-123', true, 'Admin');
    const admin = await loggedIn(app, 'admin');

    const g = (await coord.get('/api/guides').expect(200)).body;
    expect(g).toMatchObject({ enabled: true, defaultState: 'expanded', prefs: {} });
    expect(g.guides.customers).toMatchObject({ title: 'Customer Management Guide', version: 1 });
    expect(g.guides.customers.notes.join(' ')).toMatch(/ERPNext is the master/);
    expect(Object.keys(g.guides).length).toBeGreaterThan(30); // every module has its own guide

    await coord.put('/api/guides/prefs/customers', { state: 'dismissed' }).expect(200);
    await coord.put('/api/guides/prefs/tickets', { state: 'collapsed' }).expect(200);
    await coord.put('/api/guides/prefs/customers', { state: 'sideways' }).expect(422);
    await coord.put('/api/guides/prefs/no-such-guide', { state: 'collapsed' }).expect(404);
    expect((await coord.get('/api/guides')).body.prefs).toEqual({ customers: { state: 'dismissed', version: 1 }, tickets: { state: 'collapsed', version: 1 } });
    expect((await other.get('/api/guides')).body.prefs).toEqual({}); // per user

    // Admin only
    await coord.get('/api/settings/guides').expect(403);
    await coord.put('/api/settings/guides/customers', { title: 'X', summary: 'x', steps: [], notes: [], enabled: true }).expect(403);
    const before = (await admin.get('/api/settings/guides').expect(200)).body.guides.find((x: { key: string }) => x.key === 'customers');
    expect(before).toMatchObject({ hiddenBy: 1, customised: false, version: 1 });
    await admin.put('/api/settings/guides/customers', { title: 'Hi', summary: 'x', steps: [], notes: [], enabled: true }).expect(422);

    // Edit without "important": stays hidden for the user who hid it
    await admin.put('/api/settings/guides/customers', { title: 'Customers – how to', summary: before.summary, steps: ['Search', ' ', 'Open'], notes: before.notes, enabled: true }).expect(200);
    let mine = (await coord.get('/api/guides')).body;
    expect(mine.guides.customers).toMatchObject({ title: 'Customers – how to', steps: ['Search', 'Open'], version: 1 });
    expect(mine.prefs.customers.version).toBe(1);
    // Important change: version goes up, so the hidden guide shows again (prefs version is older)
    await admin.put('/api/settings/guides/customers', { title: 'Customers – how to', summary: before.summary, steps: ['Search', 'Open'], notes: before.notes, enabled: true, showAgain: true }).expect(200);
    mine = (await coord.get('/api/guides')).body;
    expect(mine.guides.customers.version).toBe(2);
    expect(mine.prefs.customers).toEqual({ state: 'dismissed', version: 1 });

    // Turn one guide off: users don't get it
    await admin.put('/api/settings/guides/serials', { title: 'Serial Number & Warranty Guide', summary: 'Look it up.', steps: [], notes: [], enabled: false }).expect(200);
    expect((await coord.get('/api/guides')).body.guides.serials).toBeUndefined();

    // Restore default text; reset choices; global switch
    const restored = (await admin.post('/api/settings/guides/customers/restore').expect(200)).body.guides.find((x: { key: string }) => x.key === 'customers');
    expect(restored).toMatchObject({ title: 'Customer Management Guide', customised: false, version: 2 });
    expect((await admin.post('/api/settings/guides/reset-prefs', { key: 'tickets' }).expect(200)).body).toEqual({ cleared: 1 });
    expect((await coord.get('/api/guides')).body.prefs).toEqual({ customers: { state: 'dismissed', version: 1 } });
    await admin.put('/api/settings/guides', { enabled: false, defaultState: 'collapsed' }).expect(200);
    expect((await other.get('/api/guides')).body).toMatchObject({ enabled: false, defaultState: 'collapsed' });
  });

  it('breadcrumb names: only records the user may read', async () => {
    const { app } = testApp();
    const coord = await loggedIn(app);
    const customer = await makeCustomer({ customerName: 'Woodstock School' });
    const contact = await makeContact(customer.id, { contactName: 'Rakesh Kumar', mobile: '9876500001' });
    const site = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'Hostel', address: 'Landour', city: 'Mussoorie', state: 'Uttarakhand', pincode: '248179', zoneId: ZONE.dehradun }).expect(201)).body;
    const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
    await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
    const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3' }).expect(201)).body;
    const sub = (await coord.post('/api/ticket-categories', { categoryName: 'No video', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
    const t = (await coord.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id, subject: 'Camera down', description: 'x', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500 }).expect(201)).body;
    expect((await coord.get(`/api/nav-names?customer=${customer.id}&ticket=${t.id}&site=${site.id}&contact=${contact.id}&engineer=99999&bad=1`).expect(200)).body).toEqual({
      customer: 'Woodstock School', ticket: t.ticketNo, site: 'Hostel', contact: 'Rakesh Kumar', engineer: null,
    });
    // An engineer only reads own work orders: no name for someone else's
    await makeUser('eng', 'test-pass-123', true, 'Engineer');
    const eng = await loggedIn(app, 'eng');
    expect((await eng.get(`/api/nav-names?ticket=${t.id}&customer=${customer.id}`).expect(200)).body).toEqual({ ticket: null, customer: 'Woodstock School' });
  });
});
