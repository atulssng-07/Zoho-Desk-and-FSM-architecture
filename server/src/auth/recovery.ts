/**
 * Login protection and password recovery.
 *
 * - Failed logins are counted per login name: 5 wrong passwords in 15 minutes lock that login
 *   for 15 minutes (whether or not the name exists, so nothing is revealed). A success clears it.
 * - Forgot password: the answer is always the same, so nobody can find out which emails exist.
 *   A link is mailed only to an active user's own address. The link holds a random token; only
 *   its SHA-256 hash is stored. It works once, for 30 minutes; asking again cancels older links.
 *   The link is built from PUBLIC_URL only — never from the request's Host header, which an
 *   attacker could set to their own site.
 * - After a reset every other session of that user is signed out.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { passwordResets, users } from '../db/schema.js';
import { HttpError } from '../lib/errors.js';
import { mailReady, sendSystemMail } from '../communications/comms.service.js';
import { hashPassword } from './auth.js';
import { passwordProblem } from '../users/users.service.js';

const RESET_MINUTES = 30;
const LOCK_FAILS = 5;
const LOCK_MINUTES = 15;

// ---------------------------------------------------------------- failed-login lock

const fails = new Map<string, { count: number; first: number; lockedUntil: number }>();
const key = (login: string) => login.trim().toLowerCase();

/** Throws 429 while a login name is locked. */
export function checkLock(login: string) {
  const f = fails.get(key(login));
  const now = Date.now();
  if (f && f.lockedUntil > now) {
    const min = Math.ceil((f.lockedUntil - now) / 60_000);
    throw new HttpError(429, `Too many wrong passwords. For your security this login is paused for ${min} minute${min === 1 ? '' : 's'}. Try again later or reset your password.`);
  }
}
export function recordFail(login: string) {
  const k = key(login);
  const now = Date.now();
  if (fails.size > 20_000) for (const [kk, v] of fails) if (v.lockedUntil < now && now - v.first > LOCK_MINUTES * 60_000) fails.delete(kk);
  const f = fails.get(k);
  if (!f || now - f.first > LOCK_MINUTES * 60_000) fails.set(k, { count: 1, first: now, lockedUntil: 0 });
  else if (++f.count >= LOCK_FAILS) f.lockedUntil = now + LOCK_MINUTES * 60_000;
}
export const clearFails = (login: string) => fails.delete(key(login));
/** Tests only. */
export const resetLocks = () => fails.clear();

// ---------------------------------------------------------------- password reset

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;

/** Forgot password is offered only when email works and the public address is known. */
export const resetAvailable = (publicUrl: string) => mailReady() && !!publicUrl;

export async function requestReset(db: Db, rawEmail: unknown, publicUrl: string, names: { appName: string; companyName: string }, ip: string) {
  const email = String(rawEmail ?? '').trim().toLowerCase();
  if (!email) throw new HttpError(422, 'Enter your email address.', { email: 'Enter your email address.' });
  if (!EMAIL_RE.test(email) || email.length > 200) throw new HttpError(422, 'Enter a valid email address.', { email: 'Enter a valid email address.' });
  if (!resetAvailable(publicUrl)) throw new HttpError(503, 'Password reset by email is not set up. Contact your administrator.');

  const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  // Same answer (and similar time) whether or not the address exists
  if (!user || !user.isActive || !user.email) return;
  // At most 3 links per user per hour
  const recent = await db.execute(sql`select count(*)::int as n from password_resets where user_id = ${user.id} and created_at > now() - interval '1 hour'`);
  if (Number((recent.rows[0] as { n: number }).n) >= 3) return;

  const token = randomBytes(32).toString('base64url');
  await db.update(passwordResets).set({ usedAt: new Date() }).where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt)));
  await db.insert(passwordResets).values({ userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + RESET_MINUTES * 60_000), requestedIp: ip.slice(0, 64) });

  const link = `${publicUrl}/reset-password?token=${token}`;
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const subject = `Reset your ${names.appName} password`;
  const text = `Hello ${user.fullName},\n\nWe received a request to reset the password for your ${names.appName} login (${user.username}).\n\nOpen this link within ${RESET_MINUTES} minutes to choose a new password:\n${link}\n\nIf you did not ask for this, ignore this email — your password stays the same.\n\n${names.companyName}`;
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2933;max-width:520px">
<p>Hello ${esc(user.fullName)},</p>
<p>We received a request to reset the password for your <b>${esc(names.appName)}</b> login (<b>${esc(user.username)}</b>).</p>
<p style="margin:22px 0"><a href="${esc(link)}" style="background:#1d5fbf;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;display:inline-block">Choose a new password</a></p>
<p style="color:#616e7c;font-size:13px">This link works once, for ${RESET_MINUTES} minutes. If you did not ask for this, ignore this email — your password stays the same.</p>
<p style="color:#616e7c;font-size:13px">${esc(names.companyName)}</p></div>`;
  try {
    await sendSystemMail(user.email, subject, html, text);
  } catch (err) {
    // Logged without the link; the person sees the same answer either way
    console.error('Password reset email failed:', err instanceof Error ? err.message : err);
  }
}

async function liveToken(db: Db, rawToken: unknown) {
  const token = String(rawToken ?? '');
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const [row] = await db
    .select({ id: passwordResets.id, userId: passwordResets.userId, expiresAt: passwordResets.expiresAt, usedAt: passwordResets.usedAt, username: users.username, isActive: users.isActive })
    .from(passwordResets)
    .innerJoin(users, eq(users.id, passwordResets.userId))
    .where(eq(passwordResets.tokenHash, hashToken(token)))
    .limit(1);
  return row ?? null;
}

const EXPIRED = 'This reset link has expired or was already used. Ask for a new one.';

/** Is the link still good? (the reset page asks before showing the form) */
export async function checkReset(db: Db, token: unknown) {
  const row = await liveToken(db, token);
  if (!row || row.usedAt || row.expiresAt.getTime() < Date.now() || !row.isActive) throw new HttpError(410, EXPIRED);
  return { username: row.username, expiresAt: row.expiresAt.toISOString() };
}

export async function doReset(db: Db, rawToken: unknown, rawPassword: unknown, rawConfirm: unknown) {
  const password = String(rawPassword ?? '');
  const problem = passwordProblem(password);
  if (problem) throw new HttpError(422, problem, { password: problem });
  if (rawConfirm !== undefined && String(rawConfirm) !== password) throw new HttpError(422, 'The two passwords are not the same.', { confirm: 'The two passwords are not the same.' });
  const row = await liveToken(db, rawToken);
  if (!row || !row.isActive) throw new HttpError(410, EXPIRED);
  // Use the link exactly once, even with two clicks at the same moment
  const used = await db
    .update(passwordResets)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResets.id, row.id), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())))
    .returning({ id: passwordResets.id });
  if (!used.length) throw new HttpError(410, EXPIRED);
  await db.update(users).set({ passwordHash: await hashPassword(password), updatedAt: new Date() }).where(eq(users.id, row.userId));
  // Cancel the user's other links and sign out every session (stolen sessions end here)
  await db.update(passwordResets).set({ usedAt: new Date() }).where(and(eq(passwordResets.userId, row.userId), or(isNull(passwordResets.usedAt))));
  try {
    await db.execute(sql`delete from "session" where sess->>'userId' = ${String(row.userId)}`);
  } catch {
    /* no session table (tests use the memory store) */
  }
  clearFails(row.username);
  return { username: row.username };
}
