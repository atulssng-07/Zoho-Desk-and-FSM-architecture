import bcrypt from 'bcryptjs';
import { eq, or, sql } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import type { Db } from '../db/client.js';
import { users, type User } from '../db/schema.js';
import { HttpError } from '../lib/errors.js';
import { can, PERMISSIONS, type Permission } from './permissions.js';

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

export type PublicUser = { id: number; username: string; fullName: string; email: string | null; role: User['role']; isAdmin: boolean; permissions: string[] };

export const toPublicUser = (u: User): PublicUser => ({
  id: u.id,
  username: u.username,
  fullName: u.fullName,
  email: u.email,
  role: u.role,
  isAdmin: u.role === 'Admin',
  permissions: (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(u, p)),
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
    next();
  };
}

export const checkPassword = (hash: string, password: string) => bcrypt.compare(password, hash);
