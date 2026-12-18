import bcrypt from 'bcryptjs';
import { eq, or, sql } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import type { Db } from '../db/client.js';
import { users, type User } from '../db/schema.js';
import { HttpError } from '../lib/errors.js';
import { loadAccess, type Access, type Perms } from './permissions.js';

declare module 'express-session' {
  interface SessionData {
    userId?: number;
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

export type PublicUser = { id: number; username: string; fullName: string; email: string | null; roles: string[]; isAdmin: boolean; perms: Perms; noRead: Access['noRead']; noWrite: Access['noWrite'] };

export const toPublicUser = (u: User, access: Access): PublicUser => ({
  id: u.id,
  username: u.username,
  fullName: u.fullName,
  email: u.email,
  roles: access.roles,
  isAdmin: access.isAdmin,
  perms: access.perms,
  // Protected fields (permission levels) the user can't see / can't change: the screens hide or lock them
  noRead: access.noRead,
  noWrite: access.noWrite,
});

export const hashPassword = (password: string) => bcrypt.hash(password, 12);

// Compared against when the username does not exist, so a wrong username
// takes as long as a wrong password (no way to guess valid usernames).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

export async function verifyLogin(db: Db, username: string, password: string): Promise<User | null> {
  // Log in with the username or the email
  const login = username.trim().toLowerCase();
  const [user] = await db.select().from(users).where(or(eq(users.username, login), sql`lower(${users.email}) = ${login}`)).limit(1);
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!(user && ok && user.isActive)) return null;
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
  return user;
}

/** Every /api route after this needs a logged-in, active user. */
export function requireLogin(db: Db) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const userId = req.session.userId;
    if (!userId) throw new HttpError(401, 'Please log in.');

    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user || !user.isActive) {
      req.session.destroy(() => undefined);
      throw new HttpError(401, 'Please log in.');
    }
    req.user = user;
    req.access = await loadAccess(db, user);
    next();
  };
}

export const checkPassword = (hash: string, password: string) => bcrypt.compare(password, hash);
