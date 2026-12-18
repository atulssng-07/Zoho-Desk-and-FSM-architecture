/** 1.6 Engineer and Skill master: rules, skills child table, lists. */
import { describe, expect, it } from 'vitest';
import { db, loggedIn, makeUser, testApp, ZONE } from './helpers.js';
import { engineerSkills, zones } from '../src/db/schema.js';
import { eq } from 'drizzle-orm';

async function setup() {
  const { app } = testApp();
  const api = await loggedIn(app);
  const cctv = (await api.post('/api/skills', { name: 'CCTV installation', category: 'CCTV' }).expect(201)).body;
  const fire = (await api.post('/api/skills', { name: 'Fire alarm panel', category: 'Fire Alarm' }).expect(201)).body;
  const valid = (o: Record<string, unknown> = {}) => ({
    engineerName: 'Rahul Negi',
    erpnextEmployeeId: 'HR-EMP-00012',
    lystlocEmployeeId: 'LYS-120',
    mobile: '+91 98765-43210',
    whatsapp: '',
    designation: 'Service Engineer',
    baseZoneId: ZONE.dehradun,
    canLead: true,
    maxJobsPerDay: '',
    userId: null,
    status: 'Active',
    skills: [
      { skillId: cctv.id, level: 3 },
      { skillId: fire.id, level: 1 },
    ],
    ...o,
  });
  const add = (o: Record<string, unknown> = {}) => api.post('/api/engineers', valid(o));
  return { api, cctv, fire, valid, add };
}

describe('skill master', () => {
  it('adds, lists by category, refuses duplicates in any letter case', async () => {
    const { api } = await setup();
    const dup = await api.post('/api/skills', { name: 'cctv  INSTALLATION', category: 'CCTV' }).expect(422);
    expect(dup.body.fields.name).toMatch(/already exists/);
    const bad = await api.post('/api/skills', { name: 'x', category: 'Plumbing' }).expect(422);
    expect(Object.keys(bad.body.fields).sort()).toEqual(['category', 'name']);
    const list = await api.get('/api/skills').expect(200);
    expect(list.body.map((s: { name: string }) => s.name)).toEqual(['CCTV installation', 'Fire alarm panel']);
  });

  it('renames and switches off a skill', async () => {
    const { api, cctv } = await setup();
    const res = await api.put(`/api/skills/${cctv.id}`, { name: 'CCTV install & config', category: 'CCTV', isActive: false }).expect(200);
    expect(res.body).toMatchObject({ name: 'CCTV install & config', isActive: false });
    await api.put('/api/skills/9999', { name: 'Abc', category: 'CCTV' }).expect(404);
  });
});

describe('add engineer', () => {
  it('saves all fields with skills, cleans the mobile, default 4 jobs a day', async () => {
    const { api, add, cctv } = await setup();
    const created = await add().expect(201);
    expect(created.body).toMatchObject({
      engineerName: 'Rahul Negi',
      erpnextEmployeeId: 'HR-EMP-00012',
      lystlocEmployeeId: 'LYS-120',
      mobile: '9876543210',
      baseZoneId: ZONE.dehradun,
      canLead: true,
      maxJobsPerDay: 4,
      status: 'Active',
    });
    const detail = await api.get(`/api/engineers/${created.body.id}`).expect(200);
    expect(detail.body.skills).toHaveLength(2);
    expect(detail.body.skills.find((s: { skillId: number }) => s.skillId === cctv.id).level).toBe(3);
  });

  it('checks required fields and formats', async () => {
    const { add } = await setup();
    const res = await add({
      engineerName: ' ',
      erpnextEmployeeId: 'HR EMP 1',
      lystlocEmployeeId: 'a b',
      mobile: '12345',
      whatsapp: '555',
      baseZoneId: null,
      maxJobsPerDay: 25,
      status: 'Busy',
    }).expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(
      ['baseZoneId', 'engineerName', 'erpnextEmployeeId', 'lystlocEmployeeId', 'maxJobsPerDay', 'mobile', 'status', 'whatsapp'].sort(),
    );
  });

  it('ERPNext ID, Lystloc ID and mobile must be unique', async () => {
    const { add } = await setup();
    await add().expect(201);
    const res = await add({ engineerName: 'Other', erpnextEmployeeId: 'hr-emp-00012', lystlocEmployeeId: 'lys-120', mobile: '9876543210' }).expect(422);
    expect(res.body.fields).toMatchObject({
      erpnextEmployeeId: 'Already used by Rahul Negi.',
      lystlocEmployeeId: 'Already used by Rahul Negi.',
      mobile: 'Already used by Rahul Negi.',
    });
    // Lystloc ID is optional and blanks never clash
    await add({ erpnextEmployeeId: 'HR-EMP-1', lystlocEmployeeId: '', mobile: '9000000001' }).expect(201);
    await add({ erpnextEmployeeId: 'HR-EMP-2', lystlocEmployeeId: '', mobile: '9000000002' }).expect(201);
  });

  it('skills: no duplicates, level 1-4, active engineer needs one, switched-off skill not allowed', async () => {
    const { api, add, cctv, fire } = await setup();
    const res = await add({ skills: [{ skillId: cctv.id, level: 2 }, { skillId: cctv.id, level: 5 }] }).expect(422);
    expect(res.body.fields).toMatchObject({ 'skills.1.skillId': '"CCTV installation" is listed twice.', 'skills.1.level': 'Choose Beginner, Intermediate, Advanced or Expert.' });

    const none = await add({ skills: [] }).expect(422);
    expect(none.body.fields.skills).toMatch(/at least one skill/);
    await add({ skills: [], status: 'On leave' }).expect(201);

    await api.put(`/api/skills/${fire.id}`, { name: fire.name, category: fire.category, isActive: false }).expect(200);
    const off = await add({ erpnextEmployeeId: 'HR-EMP-9', mobile: '9000000009', lystlocEmployeeId: '', skills: [{ skillId: fire.id, level: 1 }] }).expect(422);
    expect(off.body.fields['skills.0.skillId']).toMatch(/switched off/);
  });

  it('base zone must be active (but an engineer may keep a zone switched off later)', async () => {
    const { api, add, valid } = await setup();
    const created = await add().expect(201);
    await db.update(zones).set({ isActive: false }).where(eq(zones.id, ZONE.dehradun));
    await api.put(`/api/engineers/${created.body.id}`, valid({ designation: 'Senior Engineer' })).expect(200);
    const res = await add({ erpnextEmployeeId: 'HR-EMP-77', mobile: '9000000077', lystlocEmployeeId: '' }).expect(422);
    expect(res.body.fields.baseZoneId).toBeDefined();
  });

  it('app user: one login per engineer, released when the engineer is removed', async () => {
    const { api, add } = await setup();
    const login = await makeUser('rahul');
    const first = await add({ userId: login.id }).expect(201);
    const res = await add({ erpnextEmployeeId: 'HR-EMP-2', mobile: '9000000002', lystlocEmployeeId: '', userId: login.id }).expect(422);
    expect(res.body.fields.userId).toBe('This login is already linked to Rahul Negi.');

    const options = await api.get('/api/user-options').expect(200);
    expect(options.body.find((u: { id: number }) => u.id === login.id).engineerId).toBe(first.body.id);

    await api.del(`/api/engineers/${first.body.id}`).expect(204);
    await api.get(`/api/engineers/${first.body.id}`).expect(404);
    await add({ erpnextEmployeeId: 'HR-EMP-2', mobile: '9000000002', lystlocEmployeeId: '', userId: login.id }).expect(201);
  });
});

describe('edit and list engineers', () => {
  it('edit replaces the skills list', async () => {
    const { api, add, valid, fire } = await setup();
    const created = await add().expect(201);
    await api.put(`/api/engineers/${created.body.id}`, valid({ skills: [{ skillId: fire.id, level: 2 }] })).expect(200);
    const rows = await db.select().from(engineerSkills).where(eq(engineerSkills.engineerId, created.body.id));
    expect(rows).toMatchObject([{ engineerId: created.body.id, skillId: fire.id, level: 2, isActive: true, isCertified: false }]);
  });

  it('list filters by search, zone, status, skill and lead', async () => {
    const { api, add, cctv, fire } = await setup();
    await add().expect(201);
    await add({
      engineerName: 'Amit Rawat',
      erpnextEmployeeId: 'HR-EMP-00020',
      lystlocEmployeeId: '',
      mobile: '9000000020',
      baseZoneId: ZONE.kumaon,
      canLead: false,
      skills: [{ skillId: fire.id, level: 2 }],
    }).expect(201);

    const all = await api.get('/api/engineers').expect(200);
    expect(all.body.total).toBe(2);
    expect(all.body.items[1]).toMatchObject({ engineerName: 'Rahul Negi', zone: 'Dehradun', skills: ['CCTV installation (Advanced)', 'Fire alarm panel (Beginner)'] });

    const q = (s: string) => api.get(`/api/engineers?${s}`).expect(200).then((r) => r.body.items.map((e: { engineerName: string }) => e.engineerName));
    expect(await q('q=00020')).toEqual(['Amit Rawat']);
    expect(await q(`zoneId=${ZONE.kumaon}`)).toEqual(['Amit Rawat']);
    expect(await q(`skillId=${cctv.id}`)).toEqual(['Rahul Negi']);
    expect(await q('canLead=yes')).toEqual(['Rahul Negi']);
    expect(await q('status=Left')).toEqual([]);
    expect(await q('status=Busy')).toEqual([]); // values are Admin-editable: unknown = no match

    const skills = await api.get('/api/skills').expect(200);
    expect(skills.body.find((s: { id: number }) => s.id === fire.id).engineersCount).toBe(2);
  });
});
