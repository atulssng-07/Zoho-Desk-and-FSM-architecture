/**
 * Serial Number & Warranty Verification: traceability only through real ERPNext links (bundle / serial no on the
 * delivery row -> against Sales Order), warranty from Serial No expiry or Item warranty period from the delivery
 * date, ownership checks, returns and transfers, customer-wise register, work order coverage, permissions, errors.
 */
import { describe, expect, it } from 'vitest';
import { loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const ago = (days: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

async function setup() {
  const t = testApp();
  const { app, erp } = t;
  const coord = await loggedIn(app);
  await makeUser('eng', 'test-pass-123', true, 'Engineer');
  await makeUser('viewer', 'test-pass-123', true, 'Read Only');
  const [eng, viewer] = await Promise.all(['eng', 'viewer'].map((u) => loggedIn(app, u)));
  const welham = await makeCustomer({ customerName: 'Welham Boys School', erpnextId: 'CUST-WELHAM' });
  const doon = await makeCustomer({ customerName: 'Doon School', erpnextId: 'CUST-DOON' });
  const D = (erp.state.docs = {} as typeof erp.state.docs);
  D.Item = {
    'CAM-4MP': { item_name: '4MP Dome Camera', description: 'IP dome camera', item_group: 'CCTV', brand: 'Hikvision', warranty_period: '730' },
    'NVR-16': { item_name: '16ch NVR', item_group: 'CCTV', brand: 'Hikvision', warranty_period: '' },
    CABLE: { item_name: 'Cat6 cable', item_group: 'Network', warranty_period: '0' },
  };
  D['Sales Order'] = {
    'SO-001': { customer: 'CUST-WELHAM', transaction_date: ago(400), status: 'Completed', docstatus: 1, owner: 'backoffice@dreamzcraft.net', sales_team: [{ sales_person: 'Bhanvi' }], items: [{ name: 'soi-1', item_code: 'CAM-4MP', qty: 8 }, { name: 'soi-2', item_code: 'NVR-16', qty: 1 }] },
    'SO-002': { customer: 'CUST-DOON', transaction_date: ago(30), status: 'To Deliver and Bill', docstatus: 1, owner: 'deepa@dreamzcraft.net', sales_team: [], items: [{ name: 'soi-9', item_code: 'CAM-4MP', qty: 2 }] },
  };
  // v15: camera serial in a bundle on DN-001; NVR serial typed on the row (serial no field); DN-002 has no Sales Order link
  D['Delivery Note'] = {
    'DN-001': { customer: 'CUST-WELHAM', posting_date: ago(390), docstatus: 1, is_return: 0, company: 'Dreamzcraft', items: [
      { name: 'dni-1', item_code: 'CAM-4MP', against_sales_order: 'SO-001', so_detail: 'soi-1', serial_and_batch_bundle: 'SABB-1', serial_no: '' },
      { name: 'dni-2', item_code: 'NVR-16', against_sales_order: 'SO-001', so_detail: 'soi-2', serial_no: 'NVR9001\nNVR9002' },
    ] },
    'DN-002': { customer: 'CUST-WELHAM', posting_date: ago(800), docstatus: 1, is_return: 0, items: [{ name: 'dni-3', item_code: 'CAM-4MP', serial_no: 'CAMOLD1', against_sales_order: '' }] },
    'DN-DRAFT': { customer: 'CUST-DOON', posting_date: ago(1), docstatus: 0, items: [{ name: 'dni-x', item_code: 'CAM-4MP', serial_no: 'CAM1001' }] },
  };
  D['Serial and Batch Bundle'] = {
    'SABB-1': { voucher_type: 'Delivery Note', voucher_no: 'DN-001', voucher_detail_no: 'dni-1', type_of_transaction: 'Outward', posting_date: ago(390), docstatus: 1, is_cancelled: 0, entries: [{ serial_no: 'CAM1001' }, { serial_no: 'CAM1002' }] },
  };
  D['Serial No'] = {
    CAM1001: { item_code: 'CAM-4MP', status: 'Delivered', customer: 'CUST-WELHAM', warranty_expiry_date: null, company: 'Dreamzcraft' },
    CAM1002: { item_code: 'CAM-4MP', status: 'Delivered', warranty_expiry_date: ago(5) }, // ERPNext expiry wins
    CAM1003: { item_code: 'CAM-4MP', status: 'Active', warehouse: 'Stores - DZ' }, // in stock, never delivered
  };
  D['Warranty Claim'] = {};
  // Site, category, SLA for work orders
  const contact = await makeContact(welham.id);
  const site = (await coord.post(`/api/customers/${welham.id}/sites`, { siteName: 'Main', address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const cat = (await coord.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3' }).expect(201)).body;
  const sub = (await coord.post('/api/ticket-categories', { categoryName: 'Camera', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
  const wo = (o: Record<string, unknown>) => ({ source: 'Phone', customerId: welham.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id, subject: 'Camera down', description: 'No video', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true, ...o });
  return { ...t, coord, eng, viewer, welham, doon, D, wo, site, cat };
}

describe('Serial Number & Warranty Verification', () => {
  it('traces a v15 bundle serial to its Delivery Note and Sales Order; warranty = delivery date + item period', async () => {
    const { coord } = await setup();
    const d = (await coord.get('/api/serials/lookup?serial=cam1001').expect(200)).body;
    expect(d.serial).toMatchObject({
      serialNo: 'CAM1001',
      itemCode: 'CAM-4MP',
      itemName: '4MP Dome Camera',
      brand: 'Hikvision',
      erpCustomer: 'CUST-WELHAM',
      ownership: 'Delivered',
      salesOrder: 'SO-001',
      salesOrderDate: ago(400),
      salesOrderQty: 8,
      salesperson: 'Bhanvi',
      deliveryNote: 'DN-001',
      deliveryDate: ago(390),
      warrantyStart: ago(390),
      warrantyExpiry: ago(390 - 730),
      warrantyStatus: 'Under Warranty',
      remainingDays: 340,
      traceStatus: 'Verified',
    });
    expect(d.serial.warrantySource).toMatch(/Item warranty period \(730 days\) from delivery/);
    expect(d.serial.evidence.map((e: { doctype: string; name: string }) => `${e.doctype} ${e.name}`)).toEqual(['Serial No CAM1001', 'Sales Order SO-001', 'Delivery Note DN-001']);
    expect(d.serial.evidence.find((e: { doctype: string }) => e.doctype === 'Delivery Note').via).toBe('Serial and Batch Bundle SABB-1');
    expect(d.serial.links.salesOrder).toMatch(/\/app\/sales-order\/SO-001$/);
    expect(d.customer.name).toBe('Welham Boys School');
    // The draft Delivery Note to Doon proves nothing
    expect(d.serial.evidence.some((e: { name: string }) => e.name === 'DN-DRAFT')).toBe(false);
  });

  it('serial typed on the row, ERPNext expiry date, no Sales Order link, missing warranty, not applicable, in stock, not found', async () => {
    const { coord, D } = await setup();
    // Row text: NVR9002 (not a substring match of NVR900)
    const nvr = (await coord.get('/api/serials/lookup?serial=NVR9002').expect(200)).body.serial;
    expect(nvr).toMatchObject({ existsInErpnext: false, salesOrder: 'SO-001', deliveryNote: 'DN-001', warrantyStatus: 'Warranty Information Missing', traceStatus: 'Verified' });
    expect(nvr.issues.join(' ')).toMatch(/no warranty period/);
    await coord.get('/api/serials/lookup?serial=NVR900').expect(404);
    // ERPNext Warranty Expiry Date on the Serial No wins over the item period
    const c2 = (await coord.get('/api/serials/lookup?serial=CAM1002').expect(200)).body.serial;
    expect(c2).toMatchObject({ warrantyExpiry: ago(5), warrantySource: 'ERPNext Serial No (Warranty Expiry Date)', warrantyStatus: 'Warranty Expired', remainingDays: -5 });
    // Delivered without a Sales Order link: never guessed from customer + item
    const old = (await coord.get('/api/serials/lookup?serial=CAMOLD1').expect(200)).body.serial;
    expect(old).toMatchObject({ salesOrder: null, traceStatus: 'Original Sales Order Not Found', deliveryNote: 'DN-002', warrantyStatus: 'Warranty Expired' });
    // In stock
    expect((await coord.get('/api/serials/lookup?serial=CAM1003').expect(200)).body.serial).toMatchObject({ ownership: 'In stock', traceStatus: 'Not Delivered', warrantyStatus: 'Warranty Information Missing' });
    // Item with warranty 0 days
    D['Delivery Note']!['DN-003'] = { customer: 'CUST-WELHAM', posting_date: ago(10), docstatus: 1, items: [{ name: 'c', item_code: 'CABLE', serial_no: 'CBL-1', against_sales_order: 'SO-001' }] };
    expect((await coord.get('/api/serials/lookup?serial=CBL-1').expect(200)).body.serial.warrantyStatus).toBe('Warranty Not Applicable');
    // Not found / bad input
    expect((await coord.get('/api/serials/lookup?serial=XYZ').expect(404)).body.error).toMatch(/not found in ERPNext/);
    await coord.get('/api/serials/lookup?serial=a%25b').expect(422);
  });

  it('return and re-delivery to another customer: ownership follows the proven documents, mismatch is flagged', async () => {
    const { coord, D, welham, doon } = await setup();
    D['Delivery Note']!['DN-RET'] = { customer: 'CUST-WELHAM', posting_date: ago(60), docstatus: 1, is_return: 1, items: [{ name: 'r1', item_code: 'CAM-4MP', serial_no: 'CAM1001' }] };
    let s = (await coord.get('/api/serials/lookup?serial=CAM1001&refresh=1').expect(200)).body.serial;
    expect(s).toMatchObject({ ownership: 'Returned', erpCustomer: 'CUST-WELHAM' });
    D['Delivery Note']!['DN-DOON'] = { customer: 'CUST-DOON', posting_date: ago(20), docstatus: 1, items: [{ name: 'd1', item_code: 'CAM-4MP', serial_no: 'CAM1001', against_sales_order: 'SO-002', so_detail: 'soi-9' }] };
    s = (await coord.get('/api/serials/lookup?serial=CAM1001&refresh=1').expect(200)).body.serial;
    expect(s).toMatchObject({ ownership: 'Transferred', erpCustomer: 'CUST-DOON', deliveryNote: 'DN-DOON', deliveryDate: ago(20), salesOrder: 'SO-001', traceStatus: 'Multiple Transactions' });
    expect(s.issues.join(' ')).toMatch(/more than one customer/);
    // Ownership check for a work order of Welham
    const chk = (await coord.get(`/api/serials/check?serial=CAM1001&customerId=${welham.id}`).expect(200)).body;
    expect(chk).toMatchObject({ found: true, ownership: 'Other customer', suggestion: 'Verification Required' });
    expect(chk.message).toMatch(/Ownership mismatch: ERPNext delivered this serial number to Doon School/);
    expect((await coord.get(`/api/serials/check?serial=CAM1001&customerId=${doon.id}`).expect(200)).body.ownership).toBe('Matches');
  });

  it('customer-wise fetch and register: filters, ownership warning, export and permissions', async () => {
    const { coord, eng, viewer, welham, D } = await setup();
    const sync = (await coord.post(`/api/serials/customers/${welham.id}/sync`, {}).expect(200)).body;
    expect(sync.serials).toBe(5); // CAM1001, CAM1002 (bundle), NVR9001, NVR9002, CAMOLD1
    const reg = (await coord.get(`/api/serials?customerId=${welham.id}`).expect(200)).body;
    expect(reg.items.map((i: { serialNo: string }) => i.serialNo).sort()).toEqual(['CAM1001', 'CAM1002', 'CAMOLD1', 'NVR9001', 'NVR9002']);
    expect(reg.sync.serials).toBe(5);
    expect((await coord.get(`/api/serials?customerId=${welham.id}&status=Under Warranty`).expect(200)).body.items.map((i: { serialNo: string }) => i.serialNo)).toEqual(['CAM1001']);
    expect((await coord.get(`/api/serials?customerId=${welham.id}&item=NVR`).expect(200)).body.total).toBe(2);
    expect((await coord.get(`/api/serials?salesOrder=SO-001&pageSize=10`).expect(200)).body.total).toBe(4);
    // A serial later delivered elsewhere stays listed for Welham, with a warning
    D['Delivery Note']!['DN-DOON'] = { customer: 'CUST-DOON', posting_date: ago(20), docstatus: 1, items: [{ name: 'd1', item_code: 'NVR-16', serial_no: 'NVR9001' }] };
    await coord.get('/api/serials/lookup?serial=NVR9001&refresh=1').expect(200);
    const w = (await coord.get(`/api/serials?customerId=${welham.id}&q=NVR9001`).expect(200)).body.items[0];
    expect(w.ownershipWarning).toBe('Now with Doon School');
    // Export (coordinator) and refusals
    const csv = (await coord.get(`/api/serials/export.csv?customerId=${welham.id}`).expect(200)).text;
    expect(csv.split('\r\n')[0]).toContain('Sales Order');
    expect(csv).toContain('CAM1001');
    await eng.get('/api/serials/export.csv').expect(403);
    await eng.post(`/api/serials/customers/${welham.id}/sync`, {}).expect(403);
    await eng.get('/api/serials/lookup?serial=CAM1001&refresh=1').expect(403);
    await viewer.get('/api/serials?print=1').expect(403);
  });

  it('engineers verify warranty but do not see Sales Order details (permission level)', async () => {
    const { coord, eng } = await setup();
    await coord.get('/api/serials/lookup?serial=CAM1001').expect(200);
    const d = (await eng.get('/api/serials/lookup?serial=CAM1001').expect(200)).body.serial;
    expect(d).toMatchObject({ warrantyStatus: 'Under Warranty', deliveryNote: 'DN-001', salesOrder: null, salesOrderDate: null, salesOrderQty: null, salesperson: null });
    expect(d.evidence.map((e: { doctype: string }) => e.doctype)).toEqual(['Serial No', 'Delivery Note']);
    expect(d.links.salesOrder).toBeNull();
    expect(d.evidence[1].salesOrder).toBeNull();
  });

  it('work order: verified serial in warranty -> Warranty; unclear -> needs a verification note; snapshot kept', async () => {
    const { coord, wo, doon, D } = await setup();
    const t = (await coord.post('/api/tickets', wo({ serialNo: 'CAM1001' })).expect(201)).body;
    expect(t).toMatchObject({ coverage: 'Warranty', chargeType: 'Free (Warranty)', serialNo: 'CAM1001' });
    expect(t.serialInfo).toMatchObject({ itemCode: 'CAM-4MP', salesOrder: 'SO-001', deliveryNote: 'DN-001', warrantyStatus: 'Under Warranty', ownership: 'Matches' });
    const detail = (await coord.get(`/api/tickets/${t.id}`).expect(200)).body;
    expect(detail.timeline.some((x: { message: string }) => /Serial number CAM1001 checked in ERPNext/.test(x.message))).toBe(true);
    expect((await coord.get('/api/tickets?q=CAM1001').expect(200)).body.total).toBe(1);
    // Expired: chargeable is fine without a note
    await coord.post('/api/tickets', wo({ serialNo: 'CAM1002' })).expect(201);
    // Warranty dates missing: chargeable only with a verification note
    const miss = await coord.post('/api/tickets', wo({ serialNo: 'NVR9001' })).expect(422);
    expect(miss.body.fields.coverageReason).toMatch(/Coverage verification required: Warranty dates are missing/);
    await coord.post('/api/tickets', wo({ serialNo: 'NVR9001', coverageReason: 'Checked invoice copy with Bhanvi: no warranty' })).expect(201);
    // Another customer's serial: same rule
    D['Delivery Note']!['DN-DOON'] = { customer: 'CUST-DOON', posting_date: ago(20), docstatus: 1, items: [{ name: 'd1', item_code: 'CAM-4MP', serial_no: 'CAMDOON' }] };
    expect((await coord.post('/api/tickets', wo({ serialNo: 'CAMDOON' })).expect(422)).body.fields.coverageReason).toMatch(/Ownership mismatch/);
    void doon;
  });

  it('ERPNext down: last copy shown as stale; permission denied explained; nothing new without ERPNext', async () => {
    const { coord, erp } = await setup();
    await coord.get('/api/serials/lookup?serial=CAM1001').expect(200);
    erp.state.status = 500;
    const st = (await coord.get('/api/serials/lookup?serial=CAM1001&refresh=1').expect(200)).body;
    expect(st.stale).toBe(true);
    expect(st.error).toMatch(/ERPNext connection failed/);
    expect((await coord.get('/api/serials/lookup?serial=CAM1002').expect(502)).body.error).toMatch(/ERPNext connection failed/);
    erp.state.status = 200;
    // Like Dreamzcraft's ERPNext today: no Read on Serial No, Sales Invoice, Warranty Claim -> traced through the bundle, checks skipped are listed
    erp.state.forbidden = ['Serial No', 'Sales Invoice', 'Warranty Claim'];
    const soft = (await coord.get('/api/serials/lookup?serial=CAM1002&refresh=1').expect(200)).body.serial;
    expect(soft).toMatchObject({ deliveryNote: 'DN-001', salesOrder: 'SO-001', existsInErpnext: false });
    expect(soft.issues.join(' ')).toMatch(/no Read on Serial No, Sales Invoice Item, Warranty Claim/);
    // Not found while Serial No is closed: say so instead of "not found"
    expect((await coord.get('/api/serials/lookup?serial=NOPE1').expect(403)).body.error).toMatch(/did not let HelpDesk Pro read: Serial No/);
    // Delivery Note itself is needed
    erp.state.forbidden = ['Delivery Note'];
    expect((await coord.get('/api/serials/lookup?serial=CAMX').expect(403)).body.error).toMatch(/permission denied for Delivery Note/);
    // v14 (no bundles): the row text path still works
    erp.state.forbidden = [];
    erp.state.missing = ['Serial and Batch Bundle'];
    expect((await coord.get('/api/serials/lookup?serial=NVR9002').expect(200)).body.serial.deliveryNote).toBe('DN-001');
  });
});
