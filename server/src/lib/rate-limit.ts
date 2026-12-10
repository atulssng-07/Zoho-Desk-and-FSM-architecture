/** Simple in-memory limiter for the public links (one server process). */
import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './errors.js';

export function rateLimit(max: number, windowMs: number, keyOf: (req: Request) => string = (req) => req.ip ?? 'unknown') {
  const hits = new Map<string, { count: number; until: number }>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    const key = keyOf(req);
    const h = hits.get(key);
    if (!h || h.until < now) hits.set(key, { count: 1, until: now + windowMs });
    else if (++h.count > max) throw new HttpError(429, 'Too many requests. Please wait a few minutes and try again.');
    next();
  };
}
