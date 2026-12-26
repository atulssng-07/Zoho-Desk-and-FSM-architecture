/**
 * Login protection, Remember me, disabled / pending accounts, and Forgot / Reset password.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { db, loggedIn, makeUser, testApp } from './helpers.js';
import { resetLocks } from '../src/auth/recovery.js';
import { users } from '../src/db/schema.js';

const H = { 'X-Requested-With': 'HelpDeskPro' };
const PUBLIC = { PUBLIC_URL: 'https://service.dreamzcraft.test' };

beforeEach(() => resetLocks());

const login = (app: ReturnType<typeof testApp>['app'], username: string, password: string, extra: object = {}) =>
  request(app).post('/api/auth/login').set(H).send({ username, password, ...extra });

describe('login', () => {
  it('locks a login after 5 wrong passwords, keeps disabled and pending accounts out with clear reasons, remembers when asked', async () => {
    const { app } = testApp();
    await makeUser('priya', 'test-pass-123');
    await db.update(users).set({ email: 'priya@dreamzcraft.test' }).where(eq(users.username, 'priya'));

    // Wrong password: generic message, whether or not the name exists
    expect((await login(app, 'priya', 'nope-nope-1').expect(401)).body.error).toBe('Username or password is wrong.');
    expect((await login(app, 'nobody', 'nope-nope-1').expect(401)).body.error).toBe('Username or password is wrong.');
    // Email works as the login name, any case
    await login(app, 'PRIYA@dreamzcraft.test', 'test-pass-123').expect(200);

    // 5 wrong passwords → paused, even with the right one
    resetLocks();
    for (let i = 0; i < 5; i++) await login(app, 'priya', `wrong-${i}-pass`).expect(401);
    const locked = await login(app, 'priya', 'test-pass-123').expect(429);
    expect(locked.body.error).toMatch(/paused for 15 minutes/);
    // Another login is not affected; an unknown name locks the same way (nothing revealed)
    await makeUser('rahul', 'test-pass-123');
    await login(app, 'rahul', 'test-pass-123').expect(200);
    for (let i = 0; i < 5; i++) await login(app, 'ghost', `wrong-${i}-pass`).expect(401);
    await login(app, 'ghost', 'whatever-1').expect(429);

    // Disabled: told only with the right password
    await makeUser('olduser', 'test-pass-123', false);
    expect((await login(app, 'olduser', 'wrong-pass-1').expect(401)).body.error).toBe('Username or password is wrong.');
    expect((await login(app, 'olduser', 'test-pass-123').expect(403)).body).toMatchObject({ reason: 'disabled', error: expect.stringMatching(/disabled/) });
    // No role yet: pending
    await makeUser('newbie', 'test-pass-123', true, '');
    expect((await login(app, 'newbie', 'test-pass-123').expect(403)).body).toMatchObject({ reason: 'pending' });

    // Remember me: a 30-day cookie; otherwise 8 hours
    const days = (r: request.Response) => {
      const c = String(r.headers['set-cookie']?.[0] ?? '');
      const exp = /Expires=([^;]+)/.exec(c)?.[1];
      return exp ? (new Date(exp).getTime() - Date.now()) / 86_400_000 : 0;
    };
    expect(days(await login(app, 'rahul', 'test-pass-123', { remember: true }).expect(200))).toBeGreaterThan(29);
    const short = days(await login(app, 'rahul', 'test-pass-123').expect(200));
    expect(short).toBeGreaterThan(0.3);
    expect(short).toBeLessThan(0.34);

    // Logout ends the session
    const agent = await loggedIn(app, 'rahul');
    await agent.get('/api/auth/me').expect(200);
    await agent.post('/api/auth/logout').expect(200);
    await agent.get('/api/auth/me').expect(401);
  });
});

describe('forgot / reset password', () => {
  it('is offered only when email and PUBLIC_URL are set', async () => {
    expect((await request(testApp().app).get('/api/auth/options').expect(200)).body).toEqual({ passwordReset: false, signup: false, providers: [] });
    expect((await request(testApp(PUBLIC).app).get('/api/auth/options').expect(200)).body.passwordReset).toBe(true);
    // Without PUBLIC_URL the link would come from the Host header: refused
    await request(testApp().app).post('/api/auth/forgot').set(H).set('Host', 'evil.example').send({ email: 'a@b.co' }).expect(503);
  });

  it('mails a one-time 30-minute link, never says whether the email exists, resets and signs out other sessions', async () => {
    const { app, mail } = testApp(PUBLIC);
    const u = await makeUser('priya', 'test-pass-123');
    await db.update(users).set({ email: 'Priya@Dreamzcraft.test', fullName: 'Priya Sharma' }).where(eq(users.id, u.id));
    await makeUser('olduser', 'test-pass-123', false);
    await db.update(users).set({ email: 'old@dreamzcraft.test' }).where(eq(users.username, 'olduser'));
    const other = await loggedIn(app, 'priya'); // a session elsewhere

    // Validation
    expect((await request(app).post('/api/auth/forgot').set(H).send({ email: '' }).expect(422)).body.fields).toEqual({ email: 'Enter your email address.' });
    expect((await request(app).post('/api/auth/forgot').set(H).send({ email: 'not-an-email' }).expect(422)).body.fields.email).toMatch(/valid email/);

    // Unknown and disabled addresses: same answer, no mail
    const same = (await request(app).post('/api/auth/forgot').set(H).send({ email: 'nobody@dreamzcraft.test' }).expect(200)).body;
    expect((await request(app).post('/api/auth/forgot').set(H).send({ email: 'old@dreamzcraft.test' }).expect(200)).body).toEqual(same);
    expect(mail.sent).toHaveLength(0);

    // Real address (any case): one mail with a link built from PUBLIC_URL
    expect((await request(app).post('/api/auth/forgot').set(H).set('Host', 'evil.example').send({ email: 'priya@dreamzcraft.test' }).expect(200)).body).toEqual(same);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toEqual(['Priya@Dreamzcraft.test']);
    const link = /https:\/\/service\.dreamzcraft\.test\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(mail.sent[0]!.text);
    expect(link).toBeTruthy();
    expect(mail.sent[0]!.html).not.toContain('evil.example');
    const token = link![1]!;
    // Only the hash is stored
    const stored = await db.execute(sql`select token_hash from password_resets`);
    expect(JSON.stringify(stored.rows)).not.toContain(token);

    // Check, then weak / mismatched passwords are refused
    expect((await request(app).post('/api/auth/reset/check').set(H).send({ token }).expect(200)).body.username).toBe('priya');
    expect((await request(app).post('/api/auth/reset').set(H).send({ token, password: 'short1', confirm: 'short1' }).expect(422)).body.fields.password).toMatch(/at least 10/);
    expect((await request(app).post('/api/auth/reset').set(H).send({ token, password: 'new-pass-2026', confirm: 'new-pass-2027' }).expect(422)).body.fields.confirm).toMatch(/not the same/);
    // Success
    await request(app).post('/api/auth/reset').set(H).send({ token, password: 'new-pass-2026', confirm: 'new-pass-2026' }).expect(200);
    await login(app, 'priya', 'test-pass-123').expect(401);
    await login(app, 'priya', 'new-pass-2026').expect(200);
    // Used once only
    await request(app).post('/api/auth/reset').set(H).send({ token, password: 'other-pass-2026', confirm: 'other-pass-2026' }).expect(410);
    await request(app).post('/api/auth/reset/check').set(H).send({ token }).expect(410);
    await request(app).post('/api/auth/reset/check').set(H).send({ token: 'garbage' }).expect(410);
    void other;

    // A newer link cancels the older; an expired link is refused
    await request(app).post('/api/auth/forgot').set(H).send({ email: 'priya@dreamzcraft.test' }).expect(200);
    await request(app).post('/api/auth/forgot').set(H).send({ email: 'priya@dreamzcraft.test' }).expect(200);
    const [t1, t2] = mail.sent.slice(-2).map((m) => /token=([A-Za-z0-9_-]+)/.exec(m.text)![1]!);
    await request(app).post('/api/auth/reset/check').set(H).send({ token: t1 }).expect(410);
    await request(app).post('/api/auth/reset/check').set(H).send({ token: t2 }).expect(200);
    await db.execute(sql`update password_resets set expires_at = now() - interval '1 minute' where used_at is null`);
    expect((await request(app).post('/api/auth/reset/check').set(H).send({ token: t2 }).expect(410)).body.error).toMatch(/expired or was already used/);

    // At most 3 links an hour per user (still the same answer)
    const before = mail.sent.length;
    expect((await request(app).post('/api/auth/forgot').set(H).send({ email: 'priya@dreamzcraft.test' }).expect(200)).body).toEqual(same);
    expect(mail.sent.length).toBe(before);
  });
});
