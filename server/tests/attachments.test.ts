/** 1.12 Attachments: types, size, ownership, closed tickets, timeline. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { attachments } from '../src/db/schema.js';
import { db, loggedIn, makeCustomer, makeUser, testApp, TEST_UPLOAD_DIR, ZONE } from './helpers.js';

const JPG = Buffer.concat([Buffer.from('ffd8ffe000104a464946', 'hex'), Buffer.alloc(200, 1)]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100, 0)]);

async function setup() {
  const { app } = testApp();
  const api = await loggedIn(app);
  const customer = await makeCustomer();
  const site = (await api.post(`/api/customers/${customer.id}/sites`, {
    siteName: 'Main', address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun, latitude: 30.3, longitude: 78.0,
  }).expect(201)).body;
  return { app, api, customer, site };
}

describe('attachments', () => {
  it('uploads a photo and a pdf to a site, lists, downloads, removes the file from disk', async () => {
    const { api, site } = await setup();
    const url = `/api/attachments?refModule=Site&refId=${site.id}`;
    const photo = (await api.upload(url, 'Gate camera.JPG', JPG, 'Before repair').expect(201)).body;
    expect(photo).toMatchObject({ fileName: 'Gate camera.JPG', fileType: 'Photo', mimeType: 'image/jpeg', sizeBytes: JPG.length, caption: 'Before repair' });
    await api.upload(url, 'Site layout.pdf', PDF).expect(201);
    const list = (await api.get(url).expect(200)).body;
    expect(list.map((a: { fileType: string }) => a.fileType)).toEqual(['Photo', 'Document']);

    const file = await api.get(`/api/attachments/${photo.id}/file`).expect(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.headers['content-disposition']).toMatch(/^inline/);

    const [row] = await db.select().from(attachments).limit(1);
    const full = path.join(TEST_UPLOAD_DIR, row!.filePath);
    expect(existsSync(full)).toBe(true);
    await api.del(`/api/attachments/${photo.id}`).expect(204);
    expect(existsSync(full)).toBe(false);
    await api.get(`/api/attachments/${photo.id}/file`).expect(404);
  });

  it('refuses unknown types, renamed files, empty and too-large files', async () => {
    const { api, site } = await setup();
    const url = `/api/attachments?refModule=Site&refId=${site.id}`;
    expect((await api.upload(url, 'setup.exe', EXE).expect(422)).body.fields.file).toMatch(/not allowed/);
    expect((await api.upload(url, 'photo.jpg', EXE).expect(422)).body.fields.file).toMatch(/not a real \.jpg/);
    expect((await api.upload(url, 'empty.pdf', Buffer.alloc(0)).expect(422)).body.fields.file).toMatch(/empty/);
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(1.1 * 1024 * 1024, 32)]);
    expect((await api.upload(url, 'big.pdf', big).expect(413)).body.error).toMatch(/larger than 1 MB/);
    expect((await api.get(url)).body).toHaveLength(0);
  });

  it('checks the record and the module', async () => {
    const { api } = await setup();
    await api.upload('/api/attachments?refModule=Site&refId=9999', 'a.pdf', PDF).expect(404);
    await api.upload('/api/attachments?refModule=Invoice&refId=1', 'a.pdf', PDF).expect(422);
  });

  it('only the uploader or an admin can remove; path tricks in the name are cleaned', async () => {
    const { app, api, site } = await setup();
    const a = (await api.upload(`/api/attachments?refModule=Site&refId=${site.id}`, '../../etc/pass wd.pdf', PDF).expect(201)).body;
    expect(a.fileName).toBe('pass wd.pdf');
    await makeUser('other', 'test-pass-123', true, 'Support Agent');
    const other = await loggedIn(app, 'other');
    expect((await other.del(`/api/attachments/${a.id}`).expect(403)).body.error).toMatch(/Not permitted/);
  });

  it('ticket files go to the timeline; a closed ticket takes no new files', async () => {
    const { api, customer, site } = await setup();
    const boss = await makeUser('boss');
    const r = (p: string) => ({ priority: p, responseHrs: 1, resolutionHrs: 4, businessHoursOnly: false, includeSaturday: false, escalateL1UserId: boss.id, escalateL2UserId: boss.id });
    await api.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
    const cat = (await api.post('/api/ticket-categories', { categoryName: 'CCTV', defaultPriority: 'P3' }).expect(201)).body;
    const sub = (await api.post('/api/ticket-categories', { categoryName: 'No video', parentId: cat.id, defaultPriority: 'P3' }).expect(201)).body;
    const contact = (await api.post(`/api/customers/${customer.id}/contacts`, { contactName: 'Ravi', mobile: '9876543210' }).expect(201)).body;
    const t = (await api.post('/api/tickets', {
      source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: cat.id, subcategoryId: sub.id,
      subject: 'No video', description: 'Camera down', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500,
    }).expect(201)).body;
    await api.upload(`/api/attachments?refModule=Ticket&refId=${t.id}`, 'cam.jpg', JPG, 'Screen photo').expect(201);
    const detail = (await api.get(`/api/tickets/${t.id}`)).body;
    expect(detail.timeline[0].message).toBe('Photo added: cam.jpg – Screen photo');

    await api.post(`/api/tickets/${t.id}/status`, { status: 'Cancelled', note: 'Customer withdrew the call' }).expect(200);
    expect((await api.upload(`/api/attachments?refModule=Ticket&refId=${t.id}`, 'b.jpg', JPG).expect(409)).body.error).toMatch(/Cancelled/);
  });
});
