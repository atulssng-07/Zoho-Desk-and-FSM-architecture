/**
 * Notifications: saved for the bell (in-app) and pushed to the user's phones (Web Push).
 *
 *  - the person who did the action is never notified about it
 *  - push needs VAPID keys in .env (npm run vapid); without them notifications still show in the app
 *  - a phone that the push service says is gone (404/410) is removed; other failures are counted
 *    and the phone is removed after 5 failures in a row
 *  - every notification keeps its delivery result (sent / failed / none = no phone set up)
 */
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import webpush from 'web-push';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { notifications, pushSubscriptions } from '../db/schema.js';
import { invalid } from '../lib/errors.js';

export type PushPayload = { title: string; body: string; link: string; tag: string };
/** Sends one push; resolves on success; rejects with { statusCode } on failure. */
export type PushSender = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<unknown>;

let sender: PushSender | null = null;
let publicKey = '';

/** Called once at start-up (or by tests with a fake). */
export function configurePush(vapid: { publicKey: string; privateKey: string; subject: string } | null, fake?: PushSender) {
  if (fake) {
    sender = fake;
    publicKey = 'test-public-key';
    return;
  }
  if (!vapid?.publicKey || !vapid.privateKey) {
    sender = null;
    publicKey = '';
    return;
  }
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  publicKey = vapid.publicKey;
  sender = (sub, payload) => webpush.sendNotification(sub, payload, { TTL: 24 * 3600, urgency: 'high', timeout: 8000 });
}
export const pushPublicKey = () => publicKey;

export type Notice = { kind: string; title: string; body: string; link: string; refModule?: string; refId?: number };

/** Save and push one notice to several users (leaving out the actor). Never throws. */
export async function notify(db: Db, userIds: (number | null | undefined)[], notice: Notice, actorId: number | null) {
  const targets = [...new Set(userIds.filter((u): u is number => !!u && u !== actorId))];
  if (!targets.length) return;
  try {
    const rows = await db
      .insert(notifications)
      .values(targets.map((userId) => ({ userId, kind: notice.kind, title: notice.title.slice(0, 140), body: notice.body.slice(0, 1000), link: notice.link, refModule: notice.refModule ?? null, refId: notice.refId ?? null, actorId })))
      .returning({ id: notifications.id, userId: notifications.userId });
    if (!sender) return;
    const subs = await db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.userId, targets));
    await Promise.all(
      rows.map(async (n) => {
        const mine = subs.filter((s) => s.userId === n.userId);
        if (!mine.length) return;
        const payload = JSON.stringify({ title: notice.title, body: notice.body, link: notice.link, tag: `${notice.refModule ?? 'n'}-${notice.refId ?? n.id}`, id: n.id } satisfies PushPayload & { id: number });
        const results = await Promise.all(mine.map((s) => sendOne(db, s, payload)));
        const ok = results.some((r) => r === null);
        await db
          .update(notifications)
          .set({ pushStatus: ok ? 'sent' : 'failed', pushError: ok ? '' : (results.find((r) => r) ?? '').slice(0, 300) })
          .where(eq(notifications.id, n.id));
      }),
    );
  } catch (err) {
    console.error('Notification failed', err); // a notification must never break the action itself
  }
}

/** null on success, or the error text. */
async function sendOne(db: Db, s: typeof pushSubscriptions.$inferSelect, payload: string): Promise<string | null> {
  try {
    await sender!({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
    await db.update(pushSubscriptions).set({ failedCount: 0, lastSentAt: new Date() }).where(eq(pushSubscriptions.id, s.id));
    return null;
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410 || s.failedCount + 1 >= 5) {
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
    } else {
      await db.update(pushSubscriptions).set({ failedCount: s.failedCount + 1 }).where(eq(pushSubscriptions.id, s.id));
    }
    return `${code ?? ''} ${(err as Error).message ?? 'push failed'}`.trim();
  }
}

// ---- The user's own notifications --------------------------------------------------------

export async function listMine(db: Db, userId: number, opts: { unreadOnly?: boolean; limit?: number }) {
  const where = and(eq(notifications.userId, userId), opts.unreadOnly ? isNull(notifications.readAt) : sql`true`);
  const items = await db
    .select({ id: notifications.id, kind: notifications.kind, title: notifications.title, body: notifications.body, link: notifications.link, readAt: notifications.readAt, createdAt: notifications.createdAt })
    .from(notifications)
    .where(where)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(Math.min(opts.limit ?? 30, 200));
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return { unread: n, items };
}

export async function markRead(db: Db, userId: number, raw: unknown) {
  const parsed = z.object({ ids: z.array(z.number().int()).max(500).optional(), all: z.boolean().optional() }).safeParse(raw ?? {});
  if (!parsed.success || (!parsed.data.all && !parsed.data.ids?.length)) throw invalid({ ids: 'Choose notifications to mark as read.' });
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), parsed.data.all ? sql`true` : inArray(notifications.id, parsed.data.ids!)));
  return listMine(db, userId, { limit: 1 }).then((r) => ({ unread: r.unread }));
}

// ---- Phones ---------------------------------------------------------------------------------

const subSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }),
  deviceLabel: z.string().max(200).default(''),
});

/** Save this phone for the user (a phone moved to another login is taken over). */
export async function subscribe(db: Db, userId: number, raw: unknown) {
  const parsed = subSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ endpoint: 'This browser did not give a valid push subscription.' });
  if (!/^https:\/\//.test(parsed.data.endpoint)) throw invalid({ endpoint: 'Push address must be https.' });
  const { endpoint, keys, deviceLabel } = parsed.data;
  await db
    .insert(pushSubscriptions)
    .values({ userId, endpoint, p256dh: keys.p256dh, auth: keys.auth, deviceLabel })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId, p256dh: keys.p256dh, auth: keys.auth, deviceLabel, failedCount: 0 } });
  return myDevices(db, userId);
}

export async function unsubscribe(db: Db, userId: number, raw: unknown) {
  const endpoint = String((raw as { endpoint?: unknown })?.endpoint ?? '');
  const id = Number((raw as { id?: unknown })?.id);
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), endpoint ? eq(pushSubscriptions.endpoint, endpoint) : eq(pushSubscriptions.id, Number.isInteger(id) ? id : -1)));
  return myDevices(db, userId);
}

export async function myDevices(db: Db, userId: number) {
  return db
    .select({ id: pushSubscriptions.id, deviceLabel: pushSubscriptions.deviceLabel, createdAt: pushSubscriptions.createdAt, lastSentAt: pushSubscriptions.lastSentAt, endpoint: pushSubscriptions.endpoint })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(desc(pushSubscriptions.createdAt));
}
