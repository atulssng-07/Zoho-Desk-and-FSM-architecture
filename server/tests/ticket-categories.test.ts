/** 1.7 Ticket Category: two levels, priority, skill, hours, switch off. */
import { describe, expect, it } from 'vitest';
import { loggedIn, testApp } from './helpers.js';

async function setup() {
  const { app } = testApp();
  const api = await loggedIn(app);
  const skill = (await api.post('/api/skills', { name: 'CCTV installation', category: 'CCTV' }).expect(201)).body;
  const add = (o: Record<string, unknown> = {}) =>
    api.post('/api/ticket-categories', { categoryName: 'CCTV', parentId: null, defaultPriority: 'P3', skillId: skill.id, estHours: '2', isActive: true, ...o });
  const cctv = (await add().expect(201)).body;
  return { api, skill, add, cctv };
}

describe('ticket categories', () => {
  it('adds a top level and a sub-category; list keeps children under their parent', async () => {
    const { api, add, cctv, skill } = await setup();
    expect(cctv).toMatchObject({ categoryName: 'CCTV', parentId: null, defaultPriority: 'P3', skillId: skill.id, estHours: 2 });
    await add({ categoryName: 'Fire Alarm', defaultPriority: 'P2', skillId: '', estHours: '' }).expect(201);
    await add({ categoryName: 'No video', parentId: cctv.id, estHours: 1.5 }).expect(201);
    const list = await api.get('/api/ticket-categories').expect(200);
    expect(list.body.map((c: { categoryName: string }) => c.categoryName)).toEqual(['CCTV', 'No video', 'Fire Alarm']);
    expect(list.body[0].skillName).toBe('CCTV installation');
  });

  it('checks required fields, priority, hours and skill', async () => {
    const { add } = await setup();
    const res = await add({ categoryName: 'x', defaultPriority: 'P5', estHours: '1.1', skillId: 999 }).expect(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(['categoryName', 'defaultPriority', 'estHours', 'skillId']);
    const zero = await add({ categoryName: 'Zero', estHours: 0 }).expect(422);
    expect(zero.body.fields.estHours).toBeDefined();
  });

  it('names unique per level, any letter case; same name allowed under different parents', async () => {
    const { add, cctv } = await setup();
    expect((await add({ categoryName: 'cctv' }).expect(422)).body.fields.categoryName).toBe('Category "cctv" already exists.');
    const fire = (await add({ categoryName: 'Fire Alarm' }).expect(201)).body;
    await add({ categoryName: 'Other issue', parentId: cctv.id }).expect(201);
    expect((await add({ categoryName: 'OTHER ISSUE', parentId: cctv.id }).expect(422)).body.fields.categoryName).toMatch(/already has/);
    await add({ categoryName: 'Other issue', parentId: fire.id }).expect(201);
  });

  it('only two levels', async () => {
    const { api, add, cctv } = await setup();
    const sub = (await add({ categoryName: 'No video', parentId: cctv.id }).expect(201)).body;
    expect((await add({ categoryName: 'Deeper', parentId: sub.id }).expect(422)).body.fields.parentId).toBe('Choose a top-level category.');
    const fire = (await add({ categoryName: 'Fire Alarm' }).expect(201)).body;
    const res = await api.put(`/api/ticket-categories/${cctv.id}`, { ...cctv, parentId: fire.id }).expect(422);
    expect(res.body.fields.parentId).toMatch(/must stay top level/);
    await api.put(`/api/ticket-categories/${cctv.id}`, { ...cctv, parentId: cctv.id }).expect(422);
  });

  it('switching off a parent switches off its sub-categories; child cannot be switched on alone', async () => {
    const { api, add, cctv } = await setup();
    const sub = (await add({ categoryName: 'No video', parentId: cctv.id }).expect(201)).body;
    await api.put(`/api/ticket-categories/${cctv.id}`, { ...cctv, isActive: false }).expect(200);
    expect((await api.get(`/api/ticket-categories/${sub.id}`).expect(200)).body.isActive).toBe(false);
    const res = await api.put(`/api/ticket-categories/${sub.id}`, { ...sub, isActive: true }).expect(422);
    expect(res.body.fields.isActive).toBe('Switch on "CCTV" first.');
    expect((await add({ categoryName: 'New one', parentId: cctv.id }).expect(422)).body.fields.parentId).toMatch(/switched off/);
    await api.put(`/api/ticket-categories/${sub.id}`, { ...sub, isActive: false, estHours: 3 }).expect(200);
  });

  it('a switched-off skill stays on a category that has it, but cannot be newly chosen', async () => {
    const { api, add, cctv, skill } = await setup();
    await api.put(`/api/skills/${skill.id}`, { name: skill.name, category: skill.category, isActive: false }).expect(200);
    await api.put(`/api/ticket-categories/${cctv.id}`, { ...cctv, estHours: 4 }).expect(200);
    expect((await add({ categoryName: 'Fire Alarm' }).expect(422)).body.fields.skillId).toMatch(/switched off/);
    await api.get('/api/ticket-categories/9999').expect(404);
  });
});
