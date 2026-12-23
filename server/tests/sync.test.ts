/** ERPNext -> HelpDesk Pro sync for modules 1.1 and 1.2, with ERPNext faked. */
import { desc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { syncLogs } from '../src/db/schema.js';
import { cleanAddress, erpnextDateTime, lastSuccessStart, runErpnextSync } from '../src/erpnext/sync.js';
import { contacts, customers, db, fakeErpnext, loggedIn, makeCustomer, noWait, testApp, testConfig } from './helpers.js';

const customerRow = (o: Record<string, unknown> = {}) => ({
  name: 'CUST-0001',
  customer_name: 'IIT Roorkee',
  customer_group: 'Education',
  gstin: '05aaacI1234a1z5',
  primary_address: 'Main Campus<br>Roorkee<br />\nUttarakhand<br>',
  disabled: 0,
  modified: '2026-12-01 10:00:00',
  ...o,
});

const contactRow = (o: Record<string, unknown> = {}) => ({
  name: 'Rakesh Kumar-IIT Roorkee',
  first_name: 'Rakesh',
  last_name: 'Kumar',
  designation: 'Estate Officer',
  mobile_no: '+91 98765 43210',
  phone: null,
  email_id: 'Rakesh@IITR.ac.in',
  is_primary_contact: 1,
  modified: '2026-12-01 10:00:00',
  link_name: 'CUST-0001',
  ...o,
});

function setup(env: Record<string, string> = {}) {
  const erp = fakeErpnext();
  const settings = testConfig(env).erpnext;
  const sync = (options: { full?: boolean; only?: 'customers' | 'contacts' | 'sites' } = {}) =>
    runErpnextSync(db, settings, options, erp.fetch, noWait);
  const filtersOf = (call: { url: URL }) => JSON.parse(call.url.searchParams.get('filters') ?? 'null');
  return { erp, settings, sync, filtersOf };
}

const logsFor = (entity: string) => db.select().from(syncLogs).where(eq(syncLogs.entity, entity)).orderBy(desc(syncLogs.id));

describe('customer sync', () => {
  it('creates customers with mapped fields; Disabled becomes Blocked', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [
      customerRow(),
      customerRow({ name: 'CUST-0002', customer_name: 'Old Client', disabled: 1, gstin: null, primary_address: null }),
    ];

    const result = await sync({ only: 'customers' });
    expect(result.ok).toBe(true);

    const [iit] = await db.select().from(customers).where(eq(customers.erpnextId, 'CUST-0001'));
    expect(iit).toMatchObject({
      customerName: 'IIT Roorkee',
      customerGroup: 'Education',
      gstin: '05AAACI1234A1Z5',
      billingAddress: 'Main Campus\nRoorkee\nUttarakhand',
      status: 'Active',
    });
    expect(iit!.lastSyncedAt).not.toBeNull();
    const [old] = await db.select().from(customers).where(eq(customers.erpnextId, 'CUST-0002'));
    expect(old!.status).toBe('Blocked');

    const [log] = await logsFor('customers');
    expect(log).toMatchObject({ status: 'success', mode: 'full', createdCount: 2 });
  });

  it('sends the API key in Frappe token format', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [customerRow()];
    await sync({ only: 'customers' });
    expect(erp.state.calls[0]!.headers.Authorization).toBe('token key:secret');
  });

  it('second run updates (no duplicate) and asks only for changed records', async () => {
    const { erp, sync, filtersOf } = setup();
    erp.state.customers = [customerRow()];
    await sync({ only: 'customers' });
    erp.state.customers = [customerRow({ customer_name: 'IIT Roorkee (Main)' })];
    await sync({ only: 'customers' });

    const all = await db.select().from(customers);
    expect(all).toHaveLength(1);
    expect(all[0]!.customerName).toBe('IIT Roorkee (Main)');

    const [last] = await logsFor('customers');
    expect(last).toMatchObject({ mode: 'incremental', updatedCount: 1 });

    const [first, second] = erp.callsTo('Customer');
    expect(filtersOf(first!)).toEqual([]);
    expect(filtersOf(second!)[0].slice(0, 3)).toEqual(['Customer', 'modified', '>=']);
  });

  it('incremental start = last successful start minus 5 minutes, in India time', async () => {
    const { erp, sync, filtersOf } = setup();
    erp.state.customers = [customerRow()];
    await sync({ only: 'customers' });
    const firstStart = (await lastSuccessStart(db, 'customers'))!;
    await sync({ only: 'customers' });

    const sent = filtersOf(erp.callsTo('Customer')[1]!)[0][3];
    expect(sent).toBe(erpnextDateTime(new Date(firstStart.getTime() - 5 * 60_000), 'Asia/Kolkata'));
  });

  it('--full reads everything again', async () => {
    const { erp, sync, filtersOf } = setup();
    erp.state.customers = [customerRow()];
    await sync({ only: 'customers' });
    await sync({ only: 'customers', full: true });

    expect(filtersOf(erp.callsTo('Customer')[1]!)).toEqual([]);
    expect((await logsFor('customers'))[0]!.mode).toBe('full');
  });

  it('reads every page', async () => {
    const { erp, sync } = setup({ ERPNEXT_PAGE_SIZE: '2' });
    erp.state.customers = [customerRow({ name: 'C1' }), customerRow({ name: 'C2' }), customerRow({ name: 'C3' })];
    await sync({ only: 'customers' });

    expect(await db.select().from(customers)).toHaveLength(3);
    expect(erp.callsTo('Customer').map((c) => c.url.searchParams.get('limit_start'))).toEqual(['0', '2']);
  });

  it('brings back a customer removed here', async () => {
    const { erp, sync } = setup();
    const gone = await makeCustomer({ erpnextId: 'CUST-0001', deletedAt: new Date() });
    erp.state.customers = [customerRow()];
    await sync({ only: 'customers' });

    const [row] = await db.select().from(customers).where(eq(customers.id, gone.id));
    expect(row!.deletedAt).toBeNull();
  });
});

describe('billing address fallback', () => {
  const billing = (o: Record<string, unknown> = {}) => ({
    name: 'CUST-0001-Billing', address_type: 'Billing', address_line1: 'Accounts Road', address_line2: 'Block A',
    city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', disabled: 0, is_primary_address: 1, is_shipping_address: 0,
    modified: '2026-12-01 10:00:00', link_name: 'CUST-0001', ...o,
  });

  it('uses an authoritative billing address only when primary_address is absent', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [customerRow({ primary_address: null })];
    erp.state.addresses = [billing()];
    await sync({ only: 'customers' });
    const [row] = await db.select().from(customers);
    expect(row!.billingAddress).toBe('Accounts Road\nBlock A');
  });

  it('preserves an existing local billing address when no authoritative primary value exists', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [customerRow({ primary_address: null })];
    await sync({ only: 'customers' });
    await db.update(customers).set({ billingAddress: 'Manually maintained address' });
    erp.state.addresses = [billing()];
    await sync({ only: 'customers', full: true });
    const [row] = await db.select().from(customers);
    expect(row!.billingAddress).toBe('Manually maintained address');
  });

  it('leaves tied billing candidates unset and records an ambiguity diagnostic', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [customerRow({ primary_address: null })];
    erp.state.addresses = [billing({ name: 'A' }), billing({ name: 'B' })];
    const result = await sync({ only: 'customers' });
    const [row] = await db.select().from(customers);
    expect(row!.billingAddress).toBe('');
    expect(result.logs[0]!.message).toContain('ambiguous');
  });
});

describe('contact sync', () => {
  it('links contacts to their customer; skips unknown customers with a note', async () => {
    const { erp, sync, filtersOf } = setup();
    erp.state.customers = [customerRow()];
    erp.state.contacts = [contactRow(), contactRow({ name: 'Stranger', link_name: 'CUST-9999' })];
    await sync();

    const [contact] = await db.select().from(contacts).where(eq(contacts.erpnextId, 'Rakesh Kumar-IIT Roorkee'));
    expect(contact).toMatchObject({
      contactName: 'Rakesh Kumar',
      mobile: '9876543210',
      whatsapp: '9876543210',
      email: 'rakesh@iitr.ac.in',
      isPrimary: true,
    });

    const [log] = await logsFor('contacts');
    expect(log).toMatchObject({ createdCount: 1, skippedCount: 1 });
    expect(log!.message).toContain('CUST-9999');
    expect(filtersOf(erp.callsTo('Contact')[0]!)[0]).toEqual(['Dynamic Link', 'link_doctype', '=', 'Customer']);
  });

  it('a mobile change in ERPNext updates WhatsApp too', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [customerRow()];
    erp.state.contacts = [contactRow()];
    await sync();
    erp.state.contacts = [contactRow({ mobile_no: '9000000001' })];
    await sync();

    const [row] = await db.select().from(contacts);
    expect([row!.mobile, row!.whatsapp]).toEqual(['9000000001', '9000000001']);
  });

  it('two primary contacts in ERPNext: the last one wins, no error', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [customerRow()];
    erp.state.contacts = [contactRow({ name: 'A', mobile_no: '9000000001' }), contactRow({ name: 'B', mobile_no: '9000000002' })];
    const result = await sync();
    expect(result.ok).toBe(true);

    const primaries = await db.select().from(contacts).where(eq(contacts.isPrimary, true));
    expect(primaries.map((p) => p.erpnextId)).toEqual(['B']);
  });

  it('keeps an invalid mobile from ERPNext as is, with a note', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [customerRow()];
    erp.state.contacts = [contactRow({ mobile_no: '12345' })];
    await sync();

    const [row] = await db.select().from(contacts);
    expect(row!.mobile).toBe('12345');
    expect(row!.whatsapp).toBe('');
    expect((await logsFor('contacts'))[0]!.message).toContain('no valid mobile');
  });

  it('does not touch contacts when contact sync is off', async () => {
    const { erp, sync } = setup({ ERPNEXT_SYNC_CONTACTS: 'false' });
    erp.state.customers = [customerRow()];
    erp.state.contacts = [contactRow()];
    await sync();

    expect(await db.select().from(contacts)).toHaveLength(0);
    expect(erp.callsTo('Contact')).toHaveLength(0);
  });
});

describe('sync failures', () => {
  it('logs an ERPNext error after retrying', async () => {
    const { erp, sync } = setup();
    erp.state.status = 500;
    const result = await sync({ only: 'customers' });

    expect(result.ok).toBe(false);
    const [log] = await logsFor('customers');
    expect(log!.status).toBe('failed');
    expect(log!.message).toContain('HTTP 500');
    expect(erp.state.calls).toHaveLength(4); // first try + 3 retries
    expect(await db.select().from(customers)).toHaveLength(0);
  });

  it('a wrong API key fails at once with a clear message', async () => {
    const { erp, sync } = setup();
    erp.state.status = 401;
    await sync({ only: 'customers' });

    expect(erp.state.calls).toHaveLength(1);
    expect((await logsFor('customers'))[0]!.message).toContain('HTTP 401');
  });

  it('a failed run does not move the incremental start point', async () => {
    const { erp, sync } = setup();
    erp.state.customers = [customerRow()];
    await sync({ only: 'customers' });
    const goodStart = await lastSuccessStart(db, 'customers');

    erp.state.status = 500;
    await sync({ only: 'customers' });

    expect(await lastSuccessStart(db, 'customers')).toEqual(goodStart);
  });

  it('does nothing when ERPNext is not configured', async () => {
    const { erp, sync } = setup({ ERPNEXT_API_KEY: '' });
    const result = await sync();
    expect(result.configured).toBe(false);
    expect(erp.state.calls).toHaveLength(0);
    expect(await db.select().from(syncLogs)).toHaveLength(0);
  });
});

describe('Sync now button (API)', () => {
  it('runs the sync and returns the logs', async () => {
    const { app, erp } = testApp();
    const api = await loggedIn(app);
    erp.state.customers = [customerRow()];

    const res = await api.post('/api/sync/erpnext').expect(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.logs.map((l: { entity: string }) => l.entity)).toEqual(['customers', 'contacts', 'sites', 'projects']);

    const latest = await api.get('/api/sync/erpnext/latest').expect(200);
    expect(latest.body.customers.status).toBe('success');
  });

  it('says clearly when ERPNext is not configured', async () => {
    const { app } = testApp({ ERPNEXT_API_KEY: '' });
    const api = await loggedIn(app);
    const res = await api.post('/api/sync/erpnext').expect(400);
    expect(res.body.error).toContain('not configured');
  });
});

describe('address cleaning', () => {
  it('turns ERPNext HTML into plain lines', () => {
    expect(cleanAddress('Main Campus<br>Roorkee<br />\nUttarakhand<br>')).toBe('Main Campus\nRoorkee\nUttarakhand');
    expect(cleanAddress('A &amp; B<br>')).toBe('A & B');
    expect(cleanAddress(null)).toBe('');
  });
});

describe('site sync (ERPNext Address -> sites)', () => {
  const addr = (o: Record<string, unknown> = {}) => ({
    name: 'IIT Roorkee-Shipping',
    address_title: 'IIT Roorkee',
    address_type: 'Shipping',
    address_line1: 'Main Building',
    address_line2: 'Near Gate 2',
    city: 'Dehradun',
    state: 'uttarakhand',
    pincode: '248001',
    disabled: 0,
    modified: '2026-12-01 10:00:00',
    link_name: 'CUST-0001',
    ...o,
  });
  it('creates one site per customer + address, keeps HelpDesk location, never duplicates', async () => {
    const { erp, sync } = setup();
    const { zones, sites } = await import('../src/db/schema.js');
    await db.update(zones).set({ state: 'Uttarakhand', locations: ['Dehradun'] }).where(eq(zones.name, 'Dehradun'));
    erp.state.customers = [customerRow()];
    erp.state.addresses = [
      addr({ latitude: 30.3165, longitude: 78.0322 }),
      addr({ name: 'IIT Roorkee-Lab', address_title: 'Physics Lab', address_type: 'Office', city: 'Pune', state: 'Maharashtra', pincode: '411001' }), // no zone for Pune or Maharashtra
      addr({ name: 'Bad-PIN', pincode: '24800', address_title: 'Annex' }),
      addr({ name: 'Other-Cust', link_name: 'CUST-404' }),
    ];
    await sync({ only: 'customers' });
    const r = await sync({ only: 'sites' });
    expect(r.ok).toBe(true);
    let list = await db.select().from(sites);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ siteName: 'Shipping – Dehradun', address: 'Main Building, Near Gate 2', state: 'Uttarakhand', erpnextAddressId: 'IIT Roorkee-Shipping', latitude: 30.3165, locationSource: 'ERPNext', status: 'Active' });
    const [log] = await logsFor('sites');
    expect(log!.message).toMatch(/no zone covers this city/);
    expect(log!.message).toMatch(/PIN code "24800"/);
    expect(log!.message).toMatch(/CUST-404 not found/);

    // Coordinator moves the pin; ERPNext changes the address and disables it: pin stays, address follows
    await db.update(sites).set({ latitude: 30.32, longitude: 78.04, locationSource: 'Map pin' }).where(eq(sites.id, list[0]!.id));
    erp.state.addresses = [addr({ address_line1: 'New Block', disabled: 1, latitude: 30.1, longitude: 78.1 })];
    await sync({ only: 'sites', full: true });
    list = await db.select().from(sites);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ address: 'New Block, Near Gate 2', status: 'Inactive', latitude: 30.32, locationSource: 'Map pin' });

    // A site typed by hand with the same name is linked, not duplicated
    const cust = (await db.select().from(customers))[0]!;
    const zoneId = list[0]!.zoneId;
    await db.insert(sites).values({ siteName: 'Office – Dehradun', customerId: cust.id, address: 'x', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId });
    erp.state.addresses = [addr({ name: 'IIT Roorkee-Office', address_type: 'Office' })];
    await sync({ only: 'sites', full: true });
    list = await db.select().from(sites);
    expect(list).toHaveLength(2);
    expect(list.find((s) => s.siteName === 'Office – Dehradun')).toMatchObject({ erpnextAddressId: 'IIT Roorkee-Office', address: 'Main Building, Near Gate 2' });
  });

  it('works with a standard ERPNext Address that has no GPS fields', async () => {
    const { erp, sync } = setup();
    const { zones, sites } = await import('../src/db/schema.js');
    await db.update(zones).set({ state: 'Uttarakhand', locations: [] }).where(eq(zones.name, 'Dehradun')); // the state's only zone
    erp.state.customers = [customerRow()];
    erp.state.addressNoGps = true;
    erp.state.addresses = [addr()];
    const r = await sync();
    expect(r.ok).toBe(true);
    expect(r.logs.map((l) => l.entity)).toEqual(['customers', 'contacts', 'sites', 'projects']);
    const [s] = await db.select().from(sites);
    expect(s).toMatchObject({ latitude: null, erpnextAddressId: 'IIT Roorkee-Shipping' });
    expect((await logsFor('sites'))[0]!.message).toMatch(/no latitude\/longitude fields/);
  });
});
