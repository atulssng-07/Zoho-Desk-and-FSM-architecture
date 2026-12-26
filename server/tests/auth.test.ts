import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { isValidMobile, normalizePhone } from '../src/lib/phone.js';
import { loggedIn, makeUser, testApp } from './helpers.js';

describe('phone numbers', () => {
  it('normalises Indian mobiles and keeps anything else as typed', () => {
    const cases: [unknown, string][] = [
      ['+91 98765 43210', '9876543210'],
      ['098765 43210', '9876543210'],
      ['919876543210', '9876543210'],
      ['+91-6000-000-001', '6000000001'],
      ['12345', '12345'],
      ['5876543210', '5876543210'],
      ['', ''],
      [null, ''],
    ];
    for (const [raw, expected] of cases) expect(normalizePhone(raw), String(raw)).toBe(expected);
  });

  it('accepts only 10 digits starting with 6-9', () => {
    expect(isValidMobile('9876543210')).toBe(true);
    expect(isValidMobile('5876543210')).toBe(false);
    expect(isValidMobile('12345')).toBe(false);
    expect(isValidMobile('')).toBe(false);
  });
});

describe('login', () => {
  const h = { 'X-Requested-With': 'HelpDeskPro' };

  it('blocks the API without a login', async () => {
    const { app } = testApp();
    await request(app).get('/api/customers').expect(401);
    await request(app).get('/api/auth/me').expect(401);
  });

  it('health check is open', async () => {
    const { app } = testApp();
    await request(app).get('/api/health').expect(200, { ok: true });
  });

  it('logs in, shows the user, logs out', async () => {
    const { app } = testApp();
    await makeUser('Nitin', 'right-password-1');
    const agent = request.agent(app);

    const res = await agent.post('/api/auth/login').set(h).send({ username: 'NITIN', password: 'right-password-1' }).expect(200);
    expect(res.body.user.username).toBe('nitin');
    expect(res.body.user.passwordHash).toBeUndefined();

    await agent.get('/api/auth/me').expect(200);
    await agent.post('/api/auth/logout').set(h).expect(200);
    await agent.get('/api/auth/me').expect(401);
  });

  it('refuses a wrong password, an unknown user and an inactive user (wrong password) with the same message', async () => {
    const { app } = testApp();
    await makeUser('nitin', 'right-password-1');
    await makeUser('leaver', 'right-password-1', false);

    for (const body of [
      { username: 'nitin', password: 'wrong' },
      { username: 'nobody', password: 'right-password-1' },
      { username: 'leaver', password: 'wrong-password-1' },
    ]) {
      const res = await request(app).post('/api/auth/login').set(h).send(body).expect(401);
      expect(res.body.error).toBe('Username or password is wrong.');
    }
    // An inactive user is told "disabled" only after giving the right password
    const res = await request(app).post('/api/auth/login').set(h).send({ username: 'leaver', password: 'right-password-1' }).expect(403);
    expect(res.body).toMatchObject({ reason: 'disabled', error: 'This account is disabled. Contact your administrator.' });
  });

  it('blocks changes that do not come from our screens (no X-Requested-With)', async () => {
    const { app } = testApp();
    await makeUser('nitin', 'right-password-1');
    await request(app).post('/api/auth/login').send({ username: 'nitin', password: 'right-password-1' }).expect(403);
  });

  it('unknown API paths give a JSON 404', async () => {
    const { app } = testApp();
    const api = await loggedIn(app);
    const res = await api.get('/api/nothing-here').expect(404);
    expect(res.body.error).toBe('Not found.');
  });
});
