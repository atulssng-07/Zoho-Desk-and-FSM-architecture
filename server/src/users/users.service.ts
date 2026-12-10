/**
 * 1.13 User: logins and their roles (Admin only screen).
 *
 * Rules:
 *  - full name, email (unique, also the login), mobile (valid Indian mobile, for alerts) and role are required
 *  - new users: username = the email; password at least 10 characters with a letter and a digit
 *  - Telegram Chat ID optional, digits (a group id may start with -)
 *  - linked engineer: an engineer not linked to another login (kept on the engineer record)
 *  - there must always be at least one active Admin; you cannot switch off or demote yourself
 *  - users are never deleted (tickets and history point to them); switch them off instead
 */
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { engineers, ROLES, users, type Role, type User } from '../db/schema.js';
import { hashPassword } from '../auth/auth.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isValidMobile, normalizePhone } from '../lib/phone.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function passwordProblem(pw: string) {
  if (pw.length < 10) return 'Password must be at least 10 characters.';
  if (pw.length > 200) return 'Password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Use at least one letter and one digit.';
  return null;
}

export async function listUsers(db: Db) {
  return db
    .select({
      id: users.id,
      username: users.username,
      fullName: users.fullName,
      email: users.email,
      mobile: users.mobile,
      telegramChatId: users.telegramChatId,
      role: users.role,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      engineerId: sql<number | null>`(select e.id::int from engineers e where e.user_id = "users"."id" and e.deleted_at is null limit 1)`,
      engineerName: sql<string | null>`(select e.engineer_name from engineers e where e.user_id = "users"."id" and e.deleted_at is null limit 1)`,
    })
    .from(users)
    .orderBy(sql`${users.isActive} desc`, asc(users.fullName), asc(users.username));
}

export async function getUser(db: Db, id: number): Promise<User> {
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!u) throw notFound('User');
  return u;
}

const inputSchema = z.object({
  fullName: z.string().default(''),
  email: z.string().default(''),
  mobile: z.string().default(''),
  telegramChatId: z.string().default(''),
  role: z.string().default(''),
  engineerId: z.union([z.number(), z.string()]).nullable().optional(),
  isActive: z.boolean().default(true),
  password: z.string().optional(),
});

async function activeAdmins(db: Db, exceptId?: number) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.role, 'Admin'), eq(users.isActive, true), exceptId ? ne(users.id, exceptId) : sql`true`));
  return r?.n ?? 0;
}

async function validate(db: Db, raw: unknown, me: User, current?: User) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};

  const fullName = i.fullName.trim().replace(/\s+/g, ' ');
  const email = i.email.trim().toLowerCase();
  const mobile = normalizePhone(i.mobile);
  const telegramChatId = i.telegramChatId.trim();
  if (fullName.length < 2 || fullName.length > 140) f.fullName = 'Full name must be 2 to 140 characters.';
  if (!EMAIL_RE.test(email) || email.length > 140) f.email = 'Enter a valid email.';
  if (!mobile) f.mobile = 'Mobile is required (used for alerts).';
  else if (!isValidMobile(mobile)) f.mobile = 'Enter a valid 10-digit Indian mobile number.';
  if (telegramChatId && !/^-?\d{4,20}$/.test(telegramChatId)) f.telegramChatId = 'Telegram Chat ID is digits only (a group starts with -).';
  if (!(ROLES as readonly string[]).includes(i.role)) f.role = 'Choose a role.';

  if (!f.email) {
    const [dup] = await db
      .select({ id: users.id, fullName: users.fullName })
      .from(users)
      .where(and(sql`(lower(${users.email}) = ${email} or ${users.username} = ${email})`, current ? ne(users.id, current.id) : sql`true`))
      .limit(1);
    if (dup) f.email = `Already used by ${dup.fullName || 'another user'}.`;
  }

  if (!current) {
    const problem = passwordProblem(i.password ?? '');
    if (problem) f.password = problem;
  }

  // Never leave the app without an active Admin, and don't lock yourself out
  if (current) {
    const losingAdmin = current.role === 'Admin' && current.isActive && (i.role !== 'Admin' || !i.isActive);
    if (current.id === me.id && !i.isActive) f.isActive = 'You cannot switch off your own login.';
    else if (current.id === me.id && i.role !== 'Admin' && current.role === 'Admin') f.role = 'You cannot remove your own Admin role. Ask another Admin.';
    else if (losingAdmin && (await activeAdmins(db, current.id)) === 0) f.role = 'This is the last active Admin. Make someone else Admin first.';
  }

  // Linked engineer (stored on the engineer record)
  const engineerId = i.engineerId === null || i.engineerId === undefined || i.engineerId === '' ? null : Number(i.engineerId);
  if (engineerId !== null) {
    const [e] = Number.isInteger(engineerId)
      ? await db.select().from(engineers).where(and(eq(engineers.id, engineerId), isNull(engineers.deletedAt))).limit(1)
      : [];
    if (!e) f.engineerId = 'Choose an engineer from the list.';
    else if (e.userId && e.userId !== current?.id) f.engineerId = `${e.engineerName} is already linked to another login.`;
  }

  if (Object.keys(f).length) throw invalid(f);
  return { values: { fullName, email, mobile, telegramChatId, role: i.role as Role, isActive: i.isActive }, engineerId, password: i.password ?? '' };
}

async function linkEngineer(tx: Parameters<Parameters<Db['transaction']>[0]>[0], userId: number, engineerId: number | null) {
  await tx.update(engineers).set({ userId: null }).where(and(eq(engineers.userId, userId), engineerId ? ne(engineers.id, engineerId) : sql`true`));
  if (engineerId) await tx.update(engineers).set({ userId }).where(eq(engineers.id, engineerId));
}

const publicRow = ({ passwordHash: _p, ...rest }: User) => rest;

export async function createUser(db: Db, raw: unknown, me: User) {
  const { values, engineerId, password } = await validate(db, raw, me);
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ ...values, username: values.email, passwordHash }).returning();
    await linkEngineer(tx, u!.id, engineerId);
    return publicRow(u!);
  });
}

export async function updateUser(db: Db, id: number, raw: unknown, me: User) {
  const current = await getUser(db, id);
  const { values, engineerId } = await validate(db, raw, me, current);
  return db.transaction(async (tx) => {
    const [u] = await tx.update(users).set({ ...values, updatedAt: new Date() }).where(eq(users.id, id)).returning();
    await linkEngineer(tx, id, engineerId);
    return publicRow(u!);
  });
}

/** Admin sets a new password for someone (e.g. forgotten password). */
export async function resetPassword(db: Db, id: number, raw: unknown) {
  await getUser(db, id);
  const password = String((raw as { password?: unknown })?.password ?? '');
  const problem = passwordProblem(password);
  if (problem) throw invalid({ password: problem });
  await db.update(users).set({ passwordHash: await hashPassword(password), updatedAt: new Date() }).where(eq(users.id, id));
}

/** A user changes their own password; the current one is checked first. */
export async function changeOwnPassword(db: Db, me: User, raw: unknown, verify: (hash: string, pw: string) => Promise<boolean>) {
  const body = (raw ?? {}) as { currentPassword?: unknown; newPassword?: unknown };
  const currentPassword = String(body.currentPassword ?? '');
  const newPassword = String(body.newPassword ?? '');
  if (!(await verify(me.passwordHash, currentPassword))) throw invalid({ currentPassword: 'The current password is wrong.' });
  const problem = passwordProblem(newPassword);
  if (problem) throw invalid({ newPassword: problem });
  if (newPassword === currentPassword) throw invalid({ newPassword: 'Choose a password different from the current one.' });
  await db.update(users).set({ passwordHash: await hashPassword(newPassword), updatedAt: new Date() }).where(eq(users.id, me.id));
}

export { HttpError };
