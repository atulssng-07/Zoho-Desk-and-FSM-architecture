/** Smart Engineer Recommendation: matching, scoring, availability, zone, related skills, override + audit, settings. */
import { describe, expect, it } from 'vitest';
import { db, loggedIn, makeContact, makeCustomer, makeUser, testApp, ZONE } from './helpers.js';
import { lystlocAttendance } from '../src/db/schema.js';

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

async function setup() {
  const { app } = testApp();
  const coord = await loggedIn(app);
  await makeUser('admin', 'test-pass-123', true, 'Admin');
  await makeUser('agent', 'test-pass-123', true, 'Support Agent');
  const [admin, agent] = await Promise.all(['admin', 'agent'].map((u) => loggedIn(app, u)));
  const customer = await makeCustomer();
  const contact = await makeContact(customer.id);
  const site = (await coord.post(`/api/customers/${customer.id}/sites`, { siteName: 'ABC School', address: 'Road', city: 'Dehradun', state: 'Uttarakhand', pincode: '248001', zoneId: ZONE.dehradun }).expect(201)).body;
  const r = (p: string) => ({ priority: p, responseHrs: 2, resolutionHrs: 24, businessHoursOnly: false, includeSaturday: true, escalateL1UserId: coord.user.id, escalateL2UserId: coord.user.id });
  await coord.post('/api/sla-policies', { policyName: 'Std', rules: ['P1', 'P2', 'P3', 'P4'].map(r) }).expect(201);
  const sk = async (name: string, category: string) => (await coord.post('/api/skills', { name, category }).expect(201)).body;
  const av = await sk('Audio Visual', 'AV');
  const projector = await sk('Projector', 'AV');
  const display = await sk('Display Systems', 'AV');
  const lan = await sk('LAN', 'Network');
  const catAv = (await coord.post('/api/ticket-categories', { categoryName: 'Audio Visual', defaultPriority: 'P3', skillId: av.id }).expect(201)).body;
  const subProj = (await coord.post('/api/ticket-categories', { categoryName: 'Projector', parentId: catAv.id, defaultPriority: 'P3', skillId: projector.id }).expect(201)).body;
  const subMic = (await coord.post('/api/ticket-categories', { categoryName: 'Microphone', parentId: catAv.id, defaultPriority: 'P3' }).expect(201)).body; // no skill linked
  const eng = (name: string, emp: string, skills: unknown[], o: Record<string, unknown> = {}) =>
    coord.post('/api/engineers', { engineerName: name, erpnextEmployeeId: emp, mobile: `90000000${emp.slice(-2)}`, baseZoneId: ZONE.dehradun, status: 'Active', skills, canLead: true, maxJobsPerDay: 3, ...o }).expect(201).then((x) => x.body);
  const anil = await eng('Anil Expert', 'E01', [{ skillId: projector.id, level: 4, yearsExperience: 8, isCertified: true }]);
  const bina = await eng('Bina AV', 'E02', [{ skillId: av.id, level: 2 }]);
  const chetan = await eng('Chetan Display', 'E03', [{ skillId: display.id, level: 3 }]);
  const dev = await eng('Dev Network', 'E04', [{ skillId: lan.id, level: 4 }]);
  const esha = await eng('Esha Far', 'E05', [{ skillId: projector.id, level: 4 }], { baseZoneId: ZONE.mumbai });
  const wo = (sub = subProj.id) =>
    coord.post('/api/tickets', { source: 'Phone', customerId: customer.id, siteId: site.id, contactId: contact.id, categoryId: catAv.id, subcategoryId: sub, subject: 'Projector not working', description: 'x', priority: 'P3', chargeType: 'Visit charge', serviceCharge: 500, confirmDuplicate: true }).expect(201).then((x) => x.body);
  return { app, coord, admin, agent, customer, site, catAv, subProj, subMic, av, projector, display, anil, bina, chetan, dev, esha, wo };
}

describe('Smart Engineer Recommendation', () => {
  it('exact > category-only > none; scores explained; zone; experience never invented', async () => {
    const { coord, wo, anil, bina, chetan, dev, esha } = await setup();
    const t = await wo();
    const r = (await coord.get(`/api/recommendations/engineers?ticketId=${t.id}&date=${TODAY}`).expect(200)).body;
    expect(r.required).toMatchObject({ category: 'Audio Visual', subcategory: 'Projector', categorySkill: 'Audio Visual', subSkill: 'Projector', missing: false });
    const by = (id: number) => r.engineers.find((e: { id: number }) => e.id === id);
    expect(r.engineers.map((e: { name: string }) => e.name)).toEqual(['Anil Expert', 'Esha Far', 'Bina AV', 'Chetan Display', 'Dev Network']);
    expect(by(anil.id)).toMatchObject({ match: 'Exact', matchedSkill: { name: 'Projector', levelLabel: 'Expert', years: 8, certified: true }, availability: 'Available', sameZone: true, qualified: true, recommended: true, rank: 1 });
    expect(by(anil.id).score).toBe(98); // 40 + 20 + 8 + 10 + 10 + 10
    expect(by(anil.id).reasons.join(' ')).toMatch(/Exact sub-category skill: Projector.*Expert level, certified.*8 years/);
    expect(by(esha.id)).toMatchObject({ match: 'Exact', sameZone: false, score: 80 }); // no years recorded -> 0 experience; outside zone
    expect(by(esha.id).cautions.join(' ')).toMatch(/Outside the site's zone/);
    expect(by(bina.id)).toMatchObject({ match: 'Category', qualified: true, score: 15 + 10 + 0 + 10 + 10 + 10 });
    expect(by(bina.id).cautions[0]).toMatch(/Category skill \(Audio Visual\) only: no Projector skill configured/);
    expect(by(chetan.id)).toMatchObject({ match: 'None', qualified: false, recommended: false, points: { skill: 0, level: 0 } }); // Display not marked related yet
    expect(by(dev.id).match).toBe('None');
  });

  it('related skills only when an admin links them; sub-category without a skill is never "exact"', async () => {
    const { coord, wo, chetan, projector, display, subMic, bina, anil } = await setup();
    await coord.put(`/api/skills/${projector.id}/related`, { relatedIds: [display.id] }).expect(200);
    expect((await coord.get(`/api/skills/${display.id}/related`).expect(200)).body.map((s: { name: string }) => s.name)).toEqual(['Projector']);
    const t = await wo();
    const r = (await coord.get(`/api/recommendations/engineers?ticketId=${t.id}&date=${TODAY}`).expect(200)).body;
    const c = r.engineers.find((e: { id: number }) => e.id === chetan.id);
    expect(c).toMatchObject({ match: 'Related', qualified: true, matchedSkill: { name: 'Display Systems' } });
    expect(c.score).toBe(30 + 15 + 0 + 30); // related 75 %, Advanced 3/4 of 20, no experience, availability + workload + zone
    // Microphone: no skill linked -> category skill at best
    const m = (await coord.get(`/api/recommendations/engineers?ticketId=${(await wo(subMic.id)).id}&date=${TODAY}`).expect(200)).body;
    expect(m.required.subSkill).toBeNull();
    expect(m.engineers.find((e: { id: number }) => e.id === bina.id).match).toBe('Category');
    expect(m.engineers.find((e: { id: number }) => e.id === anil.id).match).toBe('None');
    expect(m.engineers.find((e: { id: number }) => e.id === bina.id).cautions[0]).toMatch(/sub-category Microphone has no skill linked/);
  });

  it('availability: workload limit, time clash, leave, Lystloc absent today', async () => {
    const { coord, wo, anil, esha, bina } = await setup();
    // Two jobs already for Anil today (max 3) -> limited; a third at 10-12 -> full and a clash
    for (const slot of [['08:00', '09:00'], ['10:00', '12:00']]) {
      const t = await wo();
      await coord.post(`/api/tickets/${t.id}/assign`, { engineerIds: [anil.id], scheduledDate: TODAY, slotStart: slot[0], slotEnd: slot[1], confirmWarnings: true }).expect(200);
    }
    const t = await wo();
    let r = (await coord.get(`/api/recommendations/engineers?ticketId=${t.id}&date=${TODAY}`).expect(200)).body;
    let a = r.engineers.find((e: { id: number }) => e.id === anil.id);
    expect(a).toMatchObject({ availability: 'Limited Availability', jobs: 2 });
    r = (await coord.get(`/api/recommendations/engineers?ticketId=${t.id}&date=${TODAY}&slotStart=11:00&slotEnd=13:00`).expect(200)).body;
    a = r.engineers.find((e: { id: number }) => e.id === anil.id);
    expect(a).toMatchObject({ availability: 'Busy', eligible: false, recommended: false, points: { availability: 0, workload: 0 } });
    expect(a.cautions.join(' ')).toMatch(/Time clash/);
    // Leave and absence
    await coord.put(`/api/engineers/${esha.id}`, { ...(await coord.get(`/api/engineers/${esha.id}`)).body, status: 'On leave', skills: [{ skillId: (await coord.get(`/api/engineers/${esha.id}`)).body.skills[0].skillId, level: 4 }] }).expect(200);
    const bRow = (await coord.get(`/api/engineers/${bina.id}`).expect(200)).body;
    await db.insert(lystlocAttendance).values({ empId: 'X1', engineerId: bina.id, day: TODAY, status: 'Absent' });
    r = (await coord.get(`/api/recommendations/engineers?ticketId=${t.id}&date=${TODAY}`).expect(200)).body;
    expect(r.engineers.find((e: { id: number }) => e.id === esha.id).availability).toBe('On Leave');
    expect(r.engineers.find((e: { id: number }) => e.id === bina.id)).toMatchObject({ availability: 'Not Available', cautions: expect.arrayContaining(['Marked absent in Lystloc today.']) });
    void bRow;
  });

  it('assigning an engineer without the skill needs the Override right and a reason; every assignment is audited', async () => {
    const { coord, agent, wo, dev, anil, admin } = await setup();
    const t = await wo();
    const no = await coord.post(`/api/tickets/${t.id}/assign`, { engineerIds: [dev.id], scheduledDate: TODAY, confirmWarnings: true }).expect(422);
    expect(no.body.fields.skillOverrideReason).toMatch(/Dev Network: No Projector skill/);
    await coord.post(`/api/tickets/${t.id}/assign`, { engineerIds: [dev.id], scheduledDate: TODAY, confirmWarnings: true, skillOverrideReason: 'Only engineer near site, Anil guides by phone' }).expect(200);
    const audits = (await db.execute(`select engineer_id, rank, score, match, override_reason from assignment_audits order by id` as unknown as Parameters<typeof db.execute>[0])).rows as Record<string, unknown>[];
    expect(audits).toEqual([expect.objectContaining({ match: 'None', override_reason: 'Only engineer near site, Anil guides by phone' })]);
    // A qualified engineer: no reason needed; audit has rank 1 and the score
    const t2 = await wo();
    await coord.post(`/api/tickets/${t2.id}/assign`, { engineerIds: [anil.id], scheduledDate: TODAY, confirmWarnings: true }).expect(200);
    const last = ((await db.execute(`select rank, score, match from assignment_audits order by id desc limit 1` as unknown as Parameters<typeof db.execute>[0])).rows as Record<string, unknown>[])[0];
    expect(last).toMatchObject({ rank: 1, score: 98, match: 'Exact' });
    // Without the Override right (e.g. a role given Assign only)
    const role = (await admin.post('/api/roles', { name: 'Dispatcher' }).expect(201)).body;
    await admin.post('/api/permissions/rules', { roleId: role.id, doctype: 'Ticket', actions: ['read'] }).expect(201);
    await admin.post('/api/permissions/rules', { roleId: role.id, doctype: 'Service Call', actions: ['read', 'create', 'assign'] }).expect(201);
    await makeUser('disp', 'test-pass-123', true, 'Dispatcher');
    const disp = await loggedIn((await import('./helpers.js')).testApp().app, 'disp');
    const t3 = await wo();
    expect((await disp.post(`/api/tickets/${t3.id}/assign`, { engineerIds: [dev.id], scheduledDate: TODAY, confirmWarnings: true, skillOverrideReason: 'please' }).expect(409)).body.error).toMatch(/Override skill recommendation/);
    // Not allowed to see recommendations without Assign
    await agent.get(`/api/recommendations/engineers?ticketId=${t.id}`).expect(403);
  });

  it('settings: weights must add up to 100; category-only can be switched off; recommendations can be switched off', async () => {
    const { coord, admin, wo, bina } = await setup();
    const s = (await coord.get('/api/settings/recommendation').expect(200)).body;
    expect(s).toMatchObject({ enabled: true, weights: { skill: 40, level: 20, experience: 10, availability: 10, workload: 10, zone: 10 }, minScore: 50 });
    await coord.put('/api/settings/recommendation', s).expect(403);
    expect((await admin.put('/api/settings/recommendation', { ...s, weights: { ...s.weights, zone: 20 } }).expect(422)).body.fields.weights).toMatch(/add up to 110/);
    await admin.put('/api/settings/recommendation', { ...s, allowCategoryOnly: false, weights: { skill: 50, level: 20, experience: 0, availability: 10, workload: 10, zone: 10 } }).expect(200);
    const t = await wo();
    const b = (await coord.get(`/api/recommendations/engineers?ticketId=${t.id}&date=${TODAY}`).expect(200)).body.engineers.find((e: { id: number }) => e.id === bina.id);
    expect(b).toMatchObject({ match: 'Category', qualified: false, points: { skill: 0, experience: 0 } });
    expect((await coord.post(`/api/tickets/${t.id}/assign`, { engineerIds: [bina.id], scheduledDate: TODAY, confirmWarnings: true }).expect(422)).body.fields.skillOverrideReason).toBeTruthy();
    await admin.put('/api/settings/recommendation', { ...s, enabled: false }).expect(200);
    const off = (await coord.get(`/api/recommendations/engineers?ticketId=${t.id}&date=${TODAY}`).expect(200)).body;
    expect(off.enabled).toBe(false);
    expect(off.engineers.every((e: { recommended: boolean }) => !e.recommended)).toBe(true);
    await coord.post(`/api/tickets/${t.id}/assign`, { engineerIds: [bina.id], scheduledDate: TODAY, confirmWarnings: true }).expect(200); // no override check when off
  });
});
