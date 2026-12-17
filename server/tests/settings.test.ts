/** Company & branding settings, logo upload, global search. */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { loggedIn, makeContact, makeCustomer, makeUser, testApp } from './helpers.js';

// 1×1 transparent PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('company & branding', () => {
  it('Admin edits company details and logo; everyone (even logged out) sees name, colour, logo', async () => {
    const { app } = testApp();
    await makeUser('admin', 'test-pass-123', true, 'Admin');
    const admin = await loggedIn(app, 'admin');
    const coord = await loggedIn(app); // Service Coordinator

    const pub = (await request(app).get('/api/public/branding').expect(200)).body;
    expect(pub).toMatchObject({ appName: 'HelpDesk Pro', companyName: 'Dreamzcraft Infomatics Pvt. Ltd.', primaryColor: '#1d5fbf', logo: null });

    await coord.get('/api/settings/company').expect(403);
    await coord.put('/api/settings/company', { companyName: 'X' }).expect(403);

    const cur = (await admin.get('/api/settings/company').expect(200)).body;
    const bad = await admin.put('/api/settings/company', { ...cur, primaryColor: 'blue' }).expect(422);
    expect(bad.body.fields.primaryColor).toMatch(/#1d5fbf/);
    const bad2 = await admin.put('/api/settings/company', { ...cur, gstin: '123', email: 'nope' }).expect(422);
    expect(Object.keys(bad2.body.fields).sort()).toEqual(['email', 'gstin']);
    const saved = (await admin.put('/api/settings/company', { ...cur, companyName: 'Dreamzcraft Infomatics Pvt. Ltd.', shortName: 'Dreamzcraft', primaryColor: '#0b6e4f', gstin: '05aaacd1234e1z5', email: 'info@dreamzcraft.com', website: 'www.dreamzcraft.com' }).expect(200)).body;
    expect(saved).toMatchObject({ primaryColor: '#0b6e4f', gstin: '05AAACD1234E1Z5' });

    // Logo: PNG accepted, served with a version in the URL; SVG with script refused; too big refused
    await admin.put('/api/settings/company/logo/light', { dataUrl: 'data:image/svg+xml;base64,' + Buffer.from('<svg onload="alert(1)"></svg>').toString('base64') }).expect(422);
    await admin.put('/api/settings/company/logo/light', { dataUrl: 'data:text/html;base64,PGgxPg==' }).expect(422);
    await admin.put('/api/settings/company/logo/light', { dataUrl: 'data:image/png;base64,' + Buffer.alloc(500 * 1024).toString('base64') }).expect(422);
    await coord.put('/api/settings/company/logo/light', { dataUrl: PNG }).expect(403);
    const b = (await admin.put('/api/settings/company/logo/light', { dataUrl: PNG }).expect(200)).body;
    expect(b.logo).toMatch(/^\/api\/public\/branding\/logo\/light\?v=[0-9a-f]{10}$/);
    expect(b.logoDark).toBe(b.logo); // no dark logo: the normal one is used on the sidebar
    const img = await request(app).get(b.logo).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['cache-control']).toMatch(/immutable/);
    expect(img.body.length).toBeGreaterThan(50);
    const after = (await request(app).get('/api/public/branding').expect(200)).body;
    expect(after).toMatchObject({ primaryColor: '#0b6e4f', logo: b.logo });
    // Remove
    expect((await admin.put('/api/settings/company/logo/light', { dataUrl: null }).expect(200)).body.logo).toBeNull();
    await request(app).get('/api/public/branding/logo/light').expect(404);
  });
});

describe('global search', () => {
  it('finds work orders, customers, contacts by mobile, sites; only what the user may read', async () => {
    const { app } = testApp();
    const coord = await loggedIn(app);
    const c = await makeCustomer({ customerName: 'Welham Boys School' });
    await makeContact(c.id, { contactName: 'Mr Rawat', mobile: '+91 98765 43210' });
    const meta = (await coord.get('/api/meta').expect(200)).body;
    const zoneId = meta.zones?.[0]?.id ?? (await coord.get('/api/zones').expect(200)).body[0]?.id ?? 1;
    await coord.post(`/api/customers/${c.id}/sites`, { siteName: 'Academic Block', address: 'Mall Rd', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: Number(zoneId) });

    expect((await coord.get('/api/search?q=w').expect(200)).body.groups).toEqual([]); // too short
    const r = (await coord.get('/api/search?q=welham').expect(200)).body;
    expect(r.groups.map((g: { kind: string }) => g.kind)).toEqual(expect.arrayContaining(['customer']));
    expect(r.groups.find((g: { kind: string }) => g.kind === 'customer').hits[0]).toMatchObject({ title: 'Welham Boys School', to: `/customers/${c.id}` });
    const byMobile = (await coord.get('/api/search?q=98765%2043210').expect(200)).body;
    expect(byMobile.groups.find((g: { kind: string }) => g.kind === 'contact').hits[0]).toMatchObject({ title: 'Mr Rawat' });
    const site = (await coord.get('/api/search?q=academic').expect(200)).body;
    expect(site.groups.find((g: { kind: string }) => g.kind === 'site')?.hits[0].to).toMatch(new RegExp(`^/customers/${c.id}/sites/\\d+/edit$`));
    // % and _ are plain text, not wildcards
    expect((await coord.get('/api/search?q=%25%25').expect(200)).body.groups).toEqual([]);

    // An engineer sees only their own work orders, so work orders are not searched for them
    await makeUser('eng', 'test-pass-123', true, 'Engineer');
    const eng = await loggedIn(app, 'eng');
    const er = (await eng.get('/api/search?q=welham').expect(200)).body;
    expect(er.groups.map((g: { kind: string }) => g.kind)).not.toContain('workorder');
    // Not logged in: refused
    await request(app).get('/api/search?q=welham').expect(401);
  });
});
