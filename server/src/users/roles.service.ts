/**
 * Roles, Role Profiles and the Role Permission Manager (ERPNext style).
 *
 *  - Role: name 2-60 characters, unique. Admin is a system role: it can't be renamed,
 *    switched off or deleted, and always has every permission.
 *  - A role can be deleted only when no user and no role profile uses it; otherwise switch it off.
 *  - Role Profile: a named set of roles given to users together.
 *  - Permission row: role x document type -> ticked actions + "Only If Creator".
 *    Only actions that exist for that document type are kept. No ticks = row removed.
 */
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { roleProfileRoles, roleProfiles, roles, userRoles, users } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';

const NAME_RE = /^[\p{L}\p{N} .&()'/-]+$/u;
const cleanName = (s: string) => s.trim().replace(/\s+/g, ' ');

// ---- Roles --------------------------------------------------------------------

export async function listRoles(db: Db) {
  return db
    .select({
      id: roles.id,
      name: roles.name,
      description: roles.description,
      isSystem: roles.isSystem,
      isActive: roles.isActive,
      usersCount: sql<number>`(select count(*)::int from user_roles ur join users u on u.id = ur.user_id where ur.role_id = "roles"."id" and u.is_active)`,
      profilesCount: sql<number>`(select count(*)::int from role_profile_roles p where p.role_id = "roles"."id")`,
    })
    .from(roles)
    .orderBy(sql`${roles.isSystem} desc`, asc(roles.name));
}

async function getRole(db: Db, id: number) {
  const [r] = await db.select().from(roles).where(eq(roles.id, id)).limit(1);
  if (!r) throw notFound('Role');
  return r;
}

const roleSchema = z.object({ name: z.string().default(''), description: z.string().default(''), isActive: z.boolean().default(true) });

async function validateRole(db: Db, raw: unknown, ownId?: number) {
  const parsed = roleSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const name = cleanName(parsed.data.name);
  const description = parsed.data.description.trim();
  const f: Record<string, string> = {};
  if (name.length < 2 || name.length > 60) f.name = 'Role name must be 2 to 60 characters.';
  else if (!NAME_RE.test(name)) f.name = "Use letters, numbers, spaces and . & ( ) ' / - only.";
  else {
    const [dup] = await db.select({ id: roles.id }).from(roles).where(and(sql`lower(${roles.name}) = lower(${name})`, ownId ? ne(roles.id, ownId) : sql`true`)).limit(1);
    if (dup) f.name = `Role "${name}" already exists.`;
  }
  if (description.length > 300) f.description = 'At most 300 characters.';
  if (Object.keys(f).length) throw invalid(f);
  return { name, description, isActive: parsed.data.isActive };
}

export async function createRole(db: Db, raw: unknown) {
  const v = await validateRole(db, raw);
  const [r] = await db.insert(roles).values(v).returning();
  return r!;
}

export async function updateRole(db: Db, id: number, raw: unknown) {
  const current = await getRole(db, id);
  const v = await validateRole(db, raw, id);
  if (current.isSystem && (v.name !== current.name || !v.isActive)) throw invalid({ name: `${current.name} is a system role: it can't be renamed or switched off.` });
  const [r] = await db.update(roles).set({ ...v, updatedAt: new Date() }).where(eq(roles.id, id)).returning();
  return r!;
}

export async function deleteRole(db: Db, id: number) {
  const r = await getRole(db, id);
  if (r.isSystem) throw new HttpError(409, `${r.name} is a system role and can't be deleted.`);
  const [u] = await db.select({ n: sql<number>`count(*)::int` }).from(userRoles).where(eq(userRoles.roleId, id));
  const [p] = await db.select({ n: sql<number>`count(*)::int` }).from(roleProfileRoles).where(eq(roleProfileRoles.roleId, id));
  if ((u?.n ?? 0) > 0 || (p?.n ?? 0) > 0) throw new HttpError(409, `${r.name} is given to ${u?.n ?? 0} user(s) and ${p?.n ?? 0} role profile(s). Remove it from them first, or switch the role off.`);
  await db.delete(roles).where(eq(roles.id, id));
}

// ---- Role profiles ------------------------------------------------------------

export async function listProfiles(db: Db) {
  const rows = await db.select().from(roleProfiles).orderBy(asc(roleProfiles.name));
  const links = rows.length ? await db.select().from(roleProfileRoles).where(inArray(roleProfileRoles.profileId, rows.map((r) => r.id))) : [];
  const counts = rows.length
    ? await db.select({ id: users.roleProfileId, n: sql<number>`count(*)::int` }).from(users).where(inArray(users.roleProfileId, rows.map((r) => r.id))).groupBy(users.roleProfileId)
    : [];
  return rows.map((p) => ({
    ...p,
    roleIds: links.filter((l) => l.profileId === p.id).map((l) => l.roleId),
    usersCount: counts.find((c) => c.id === p.id)?.n ?? 0,
  }));
}

const profileSchema = z.object({ name: z.string().default(''), description: z.string().default(''), roleIds: z.array(z.number().int()).max(100).default([]) });

async function validateProfile(db: Db, raw: unknown, ownId?: number) {
  const parsed = profileSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const name = cleanName(parsed.data.name);
  const roleIds = [...new Set(parsed.data.roleIds)];
  const f: Record<string, string> = {};
  if (name.length < 2 || name.length > 60) f.name = 'Profile name must be 2 to 60 characters.';
  else {
    const [dup] = await db.select({ id: roleProfiles.id }).from(roleProfiles).where(and(sql`lower(${roleProfiles.name}) = lower(${name})`, ownId ? ne(roleProfiles.id, ownId) : sql`true`)).limit(1);
    if (dup) f.name = `Profile "${name}" already exists.`;
  }
  if (!roleIds.length) f.roleIds = 'Tick at least one role.';
  else if ((await db.select({ id: roles.id }).from(roles).where(inArray(roles.id, roleIds))).length !== roleIds.length) f.roleIds = 'Choose roles from the list.';
  if (Object.keys(f).length) throw invalid(f);
  return { name, description: parsed.data.description.trim().slice(0, 300), roleIds };
}

export async function saveProfile(db: Db, raw: unknown, id?: number, guard?: () => Promise<void>) {
  if (id) {
    const [p] = await db.select().from(roleProfiles).where(eq(roleProfiles.id, id)).limit(1);
    if (!p) throw notFound('Role profile');
  }
  const { roleIds, ...v } = await validateProfile(db, raw, id);
  return db.transaction(async (tx) => {
    const [p] = id
      ? await tx.update(roleProfiles).set({ ...v, updatedAt: new Date() }).where(eq(roleProfiles.id, id)).returning()
      : await tx.insert(roleProfiles).values(v).returning();
    await tx.delete(roleProfileRoles).where(eq(roleProfileRoles.profileId, p!.id));
    await tx.insert(roleProfileRoles).values(roleIds.map((roleId) => ({ profileId: p!.id, roleId })));
    if (guard) await guard();
    return { ...p!, roleIds };
  });
}

export async function deleteProfile(db: Db, id: number) {
  const [p] = await db.select().from(roleProfiles).where(eq(roleProfiles.id, id)).limit(1);
  if (!p) throw notFound('Role profile');
  const [u] = await db.select({ n: sql<number>`count(*)::int` }).from(users).where(eq(users.roleProfileId, id));
  if ((u?.n ?? 0) > 0) throw new HttpError(409, `${p.name} is used by ${u!.n} user(s). Change their profile first.`);
  await db.delete(roleProfiles).where(eq(roleProfiles.id, id));
}

// The Role Permission Manager itself: permissions.service.ts
