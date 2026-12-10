/**
 * 1.13 User: logins (Users screen).
 *
 * Rules:
 *  - full name, email (unique, also the login), mobile (valid Indian mobile, for alerts) required
 *  - roles: one or more roles and/or a Role Profile; an active user needs at least one role
 *  - new users: username = the email; password at least 10 characters with a letter and a digit
 *  - Telegram Chat ID optional, digits (a group id may start with -)
 *  - linked engineer: an engineer not linked to another login (kept on the engineer record)
 *  - there must always be at least one active Admin; you cannot switch yourself off or remove your own Admin
 *  - users are never deleted (tickets and history point to them); switch them off instead
 */
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { ADMIN_ROLE, engineers, roleProfileRoles, roleProfiles, roles, userRoles, users, type User } from '../db/schema.js';
import { hashPassword } from '../auth/auth.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isValidMobile, normalizePhone } from '../lib/phone.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function passwordProblem(pw: string) {
  if (pw.length < 10) return 'Password must be at least 10 characters.';
  if (pw.length > 200) return 'Password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Use at least one letter and one digit.';
  return null;
}

export async function listUsers(db: Db) {
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      fullName: users.fullName,
      email: users.email,
      mobile: users.mobile,
      telegramChatId: users.telegramChatId,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      roleProfileId: users.roleProfileId,
      roleProfileName: roleProfiles.name,
      engineerId: sql<number | null>`(select e.id::int from engineers e where e.user_id = "users"."id" and e.deleted_at is null limit 1)`,
      engineerName: sql<string | null>`(select e.engineer_name from engineers e where e.user_id = "users"."id" and e.deleted_at is null limit 1)`,
    })
    .from(users)
    .leftJoin(roleProfiles, eq(roleProfiles.id, users.roleProfileId))
    .orderBy(sql`${users.isActive} desc`, asc(users.fullName), asc(users.username));
  const links = rows.length
    ? await db.select({ userId: userRoles.userId, roleId: roles.id, name: roles.name }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId)).where(inArray(userRoles.userId, rows.map((r) => r.id)))
    : [];
  return rows.map((r) => ({
    ...r,
    roleIds: links.filter((l) => l.userId === r.id).map((l) => l.roleId),
    roles: links.filter((l) => l.userId === r.id).map((l) => l.name).sort(),
  }));
}

export async function getUser(db: Db, id: number): Promise<User> {
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!u) throw notFound('User');
  return u;
}

/** Active users who have Admin, directly or through their role profile. */
export async function activeAdminIds(db: Db | Tx): Promise<number[]> {
  const rows = await db.execute<{ id: number }>(sql`
    select distinct u.id from users u
    join roles r on r.name = ${ADMIN_ROLE} and r.is_active
    where u.is_active and (
      exists (select 1 from user_roles ur where ur.user_id = u.id and ur.role_id = r.id)
      or exists (select 1 from role_profile_roles pr where pr.profile_id = u.role_profile_id and pr.role_id = r.id))`);
  return rows.rows.map((r) => Number(r.id));
}

/** Throws if the change left no active Admin. Called inside the transaction, after the change. */
export async function assertAdminLeft(tx: Db | Tx) {
  if ((await activeAdminIds(tx)).length === 0) throw invalid({ roleIds: 'There must always be at least one active Admin. Give Admin to someone else first.' });
}

const inputSchema = z.object({
  fullName: z.string().default(''),
  email: z.string().default(''),
  mobile: z.string().default(''),
  telegramChatId: z.string().default(''),
  roleIds: z.array(z.number().int()).max(100).default([]),
  roleProfileId: z.number().int().nullable().optional(),
  engineerId: z.union([z.number(), z.string()]).nullable().optional(),
  isActive: z.boolean().default(true),
  password: z.string().optional(),
});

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

  if (!f.email) {
    const [dup] = await db
      .select({ id: users.id, fullName: users.fullName })
      .from(users)
      .where(and(sql`(lower(${users.email}) = ${email} or ${users.username} = ${email})`, current ? ne(users.id, current.id) : sql`true`))
      .limit(1);
    if (dup) f.email = `Already used by ${dup.fullName || 'another user'}.`;
  }

  // Roles and role profile
  const roleIds = [...new Set(i.roleIds)];
  const roleProfileId = i.roleProfileId ?? null;
  if (roleIds.length && (await db.select({ id: roles.id }).from(roles).where(inArray(roles.id, roleIds))).length !== roleIds.length) f.roleIds = 'Choose roles from the list.';
  let profileRoleIds: number[] = [];
  if (roleProfileId) {
    const [p] = await db.select().from(roleProfiles).where(eq(roleProfiles.id, roleProfileId)).limit(1);
    if (!p) f.roleProfileId = 'Choose a role profile from the list.';
    else profileRoleIds = (await db.select({ id: roleProfileRoles.roleId }).from(roleProfileRoles).where(eq(roleProfileRoles.profileId, p.id))).map((r) => r.id);
  }
  if (i.isActive && !f.roleIds && !roleIds.length && !profileRoleIds.length) f.roleIds = 'Give at least one role, or a role profile.';

  if (!current) {
    const problem = passwordProblem(i.password ?? '');
    if (problem) f.password = problem;
  }

  if (current && current.id === me.id && !i.isActive) f.isActive = 'You cannot switch off your own login.';
  if (current && current.id === me.id && !f.roleIds) {
    const [admin] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, ADMIN_ROLE)).limit(1);
    const wasAdmin = (await activeAdminIds(db)).includes(me.id);
    if (wasAdmin && admin && !roleIds.includes(admin.id) && !profileRoleIds.includes(admin.id)) f.roleIds = 'You cannot remove your own Admin role. Ask another Admin.';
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
  return { values: { fullName, email, mobile, telegramChatId, isActive: i.isActive, roleProfileId }, roleIds, engineerId, password: i.password ?? '' };
}

async function setLinks(tx: Tx, userId: number, roleIds: number[], engineerId: number | null) {
  await tx.delete(userRoles).where(eq(userRoles.userId, userId));
  if (roleIds.length) await tx.insert(userRoles).values(roleIds.map((roleId) => ({ userId, roleId })));
  await tx.update(engineers).set({ userId: null }).where(and(eq(engineers.userId, userId), engineerId ? ne(engineers.id, engineerId) : sql`true`));
  if (engineerId) await tx.update(engineers).set({ userId }).where(eq(engineers.id, engineerId));
}

const publicRow = ({ passwordHash: _p, ...rest }: User, roleIds: number[]) => ({ ...rest, roleIds });

export async function createUser(db: Db, raw: unknown, me: User) {
  const { values, roleIds, engineerId, password } = await validate(db, raw, me);
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ ...values, username: values.email, passwordHash }).returning();
    await setLinks(tx, u!.id, roleIds, engineerId);
    return publicRow(u!, roleIds);
  });
}

export async function updateUser(db: Db, id: number, raw: unknown, me: User) {
  await getUser(db, id);
  const { values, roleIds, engineerId } = await validate(db, raw, me, await getUser(db, id));
  return db.transaction(async (tx) => {
    const [u] = await tx.update(users).set({ ...values, updatedAt: new Date() }).where(eq(users.id, id)).returning();
    await setLinks(tx, id, roleIds, engineerId);
    await assertAdminLeft(tx);
    return publicRow(u!, roleIds);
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
