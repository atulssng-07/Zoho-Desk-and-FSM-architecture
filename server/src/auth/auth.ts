import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import type { Db } from '../db/client.js';
import { users, type User } from '../db/schema.js';
import { HttpError } from '../lib/errors.js';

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

export type PublicUser = { id: number; username: string; fullName: string; isAdmin: boolean };

export const toPublicUser = (u: User): PublicUser => ({
  id: u.id,
  username: u.username,
  fullName: u.fullName,
  isAdmin: u.isAdmin,
});

export const hashPassword = (password: string) => bcrypt.hash(password, 12);

// Compared against when the username does not exist, so a wrong username
// takes as long as a wrong password (no way to guess valid usernames).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

export async function verifyLogin(db: Db, username: string, password: string): Promise<User | null> {
  const [user] = await db.select().from(users).where(eq(users.username, username.trim().toLowerCase())).limit(1);
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  return user && ok && user.isActive ? user : null;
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
