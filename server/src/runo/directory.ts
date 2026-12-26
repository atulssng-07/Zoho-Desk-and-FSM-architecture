import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { engineers, roles, runoUserDirectory, runoUserMappings, userRoles, users } from '../db/schema.js';
import { HttpError, notFound } from '../lib/errors.js';
import type { RunoUser } from './contract.js';

/**
 * Idempotently cache Runo users into runo_user_directory inside a single transaction.
 * Never creates HelpDesk Pro login accounts, grants permissions, or overwrites runo_user_mappings.
 */
export async function syncRunoUserDirectory(db: Db, directory: readonly RunoUser[]) {
  const now = new Date();
  let upserted = 0;
  await db.transaction(async (tx) => {
    for (const u of directory) {
      await tx
        .insert(runoUserDirectory)
        .values({
          runoUserId: u.userId.trim(),
          displayName: u.name.trim(),
          phoneNumber: u.phoneNumber.trim(),
          email: (u.email ?? '').trim(),
          designation: (u.designation ?? '').trim(),
          processes: (u.process ?? []).map((p) => p.trim()).filter(Boolean),
          syncedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: runoUserDirectory.runoUserId,
          set: {
            displayName: u.name.trim(),
            phoneNumber: u.phoneNumber.trim(),
            email: (u.email ?? '').trim(),
            designation: (u.designation ?? '').trim(),
            processes: (u.process ?? []).map((p) => p.trim()).filter(Boolean),
            updatedAt: now,
          },
        });
      upserted += 1;
    }
  });
  return { upserted, syncedAt: now.toISOString() };
}

/** Read-only local directory joined with reviewed employee mappings (zero external API calls). */
export async function listRunoUserDirectory(db: Db) {
  return db
    .select({
      runoUserId: runoUserDirectory.runoUserId,
      displayName: runoUserDirectory.displayName,
      phoneNumber: runoUserDirectory.phoneNumber,
      email: runoUserDirectory.email,
      designation: runoUserDirectory.designation,
      processes: runoUserDirectory.processes,
      syncedAt: runoUserDirectory.syncedAt,
      mappedUserId: runoUserMappings.userId,
      mappedUsername: users.username,
      mappedFullName: users.fullName,
      mappedEngineerId: runoUserMappings.engineerId,
      mappedEngineerName: engineers.engineerName,
      reviewedAt: runoUserMappings.reviewedAt,
    })
    .from(runoUserDirectory)
    .leftJoin(runoUserMappings, eq(runoUserMappings.runoUserId, runoUserDirectory.runoUserId))
    .leftJoin(users, eq(users.id, runoUserMappings.userId))
    .leftJoin(engineers, eq(engineers.id, runoUserMappings.engineerId))
    .orderBy(asc(runoUserDirectory.displayName), asc(runoUserDirectory.runoUserId));
}

/** Eligible active HelpDesk Pro users for manual Runo mapping dropdown (local DB only). */
export async function listEligibleHelpdeskUsers(db: Db) {
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      fullName: users.fullName,
      email: users.email,
      roles: sql<string[]>`coalesce(array_agg(distinct ${roles.name}) filter (where ${roles.name} is not null), '{}'::text[])`,
      mappedRunoUserId: sql<string | null>`max(${runoUserMappings.runoUserId})`,
    })
    .from(users)
    .leftJoin(userRoles, eq(userRoles.userId, users.id))
    .leftJoin(roles, eq(roles.id, userRoles.roleId))
    .leftJoin(runoUserMappings, eq(runoUserMappings.userId, users.id))
    .where(eq(users.isActive, true))
    .groupBy(users.id, users.username, users.fullName, users.email)
    .orderBy(asc(users.fullName), asc(users.username));
  return rows;
}

/** Local PostgreSQL counts for Runo Integration Status (zero external API calls). */
export async function getRunoDirectoryStats(db: Db) {
  const res = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM runo_user_directory) AS cached_users,
      (SELECT count(*)::int FROM runo_user_mappings) AS mapped_users,
      (SELECT max(synced_at) FROM runo_user_directory) AS last_directory_sync_at,
      (SELECT count(*)::int FROM runo_call_logs) AS cached_calls
  `);
  const r = (res.rows[0] ?? {}) as {
    cached_users?: number;
    mapped_users?: number;
    last_directory_sync_at?: Date | string | null;
    cached_calls?: number;
  };
  const cachedUsersCount = Number(r.cached_users ?? 0);
  const mappedUsersCount = Number(r.mapped_users ?? 0);
  return {
    cachedUsersCount,
    mappedUsersCount,
    unmappedUsersCount: Math.max(0, cachedUsersCount - mappedUsersCount),
    lastDirectorySyncAt: r.last_directory_sync_at ? new Date(r.last_directory_sync_at).toISOString() : null,
    cachedCallsCount: Number(r.cached_calls ?? 0),
  };
}

/**
 * Admin-controlled reviewed mapping between a Runo user ID and an existing HelpDesk Pro user/engineer.
 * Refuses to overwrite an existing mapping unless `overwrite: true` is explicitly passed.
 */
export async function upsertRunoUserMapping(
  db: Db,
  runoUserId: string,
  input: { userId?: number | null; engineerId?: number | null; overwrite?: boolean },
  reviewerUserId: number,
) {
  const id = runoUserId.trim();
  if (!id || id.length > 140) throw new HttpError(400, 'Invalid Runo user ID.');

  if (input.userId !== undefined && input.userId !== null) {
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).limit(1);
    if (!u) throw notFound('HelpDesk Pro user');
  }
  if (input.engineerId !== undefined && input.engineerId !== null) {
    const [e] = await db.select({ id: engineers.id }).from(engineers).where(eq(engineers.id, input.engineerId)).limit(1);
    if (!e) throw notFound('Engineer');
  }

  const [existing] = await db
    .select()
    .from(runoUserMappings)
    .where(eq(runoUserMappings.runoUserId, id))
    .limit(1);

  if (existing && !input.overwrite) {
    throw new HttpError(409, 'Mapping already exists for this Runo user. Pass overwrite: true to replace it.');
  }

  const now = new Date();
  await db
    .insert(runoUserMappings)
    .values({
      runoUserId: id,
      userId: input.userId ?? null,
      engineerId: input.engineerId ?? null,
      reviewedBy: reviewerUserId,
      reviewedAt: now,
    })
    .onConflictDoUpdate({
      target: runoUserMappings.runoUserId,
      set: {
        userId: input.userId === undefined ? existing?.userId ?? null : input.userId,
        engineerId: input.engineerId === undefined ? existing?.engineerId ?? null : input.engineerId,
        reviewedBy: reviewerUserId,
        reviewedAt: now,
      },
    });

  return {
    runoUserId: id,
    userId: input.userId === undefined ? existing?.userId ?? null : input.userId,
    engineerId: input.engineerId === undefined ? existing?.engineerId ?? null : input.engineerId,
    reviewedBy: reviewerUserId,
    reviewedAt: now.toISOString(),
  };
}
