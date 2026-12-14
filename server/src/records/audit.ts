/**
 * Activity log for every record page: wraps the API so each successful change writes
 * "created" or "changed: field from → to" for that record, before the answer is sent.
 * One place for all modules, so no save can forget to log.
 */
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { attachments, type RecordKey } from '../db/schema.js';
import { diffRows, loadRecord, logActivity } from './records.service.js';

type Rule = { re: RegExp; key: RecordKey; create?: boolean; idGroup?: number; message?: (req: Request, body: unknown) => string };

const RULES: Rule[] = [
  { re: /^\/tickets$/, key: 'ticket', create: true },
  { re: /^\/tickets\/(\d+)(\/(status|feedback))?$/, key: 'ticket' },
  { re: /^\/calls$/, key: 'call', create: true },
  { re: /^\/calls\/(\d+)(\/(schedule|status|leave|charges|approval|billing))?$/, key: 'call' },
  { re: /^\/customers\/\d+\/sites$/, key: 'site', create: true },
  { re: /^\/customers\/\d+\/sites\/(\d+)$/, key: 'site' },
  { re: /^\/sites\/(\d+)\/location\/device$/, key: 'site' },
  { re: /^\/customers\/\d+\/assets$/, key: 'asset', create: true },
  { re: /^\/customers\/\d+\/assets\/(\d+)$/, key: 'asset' },
  { re: /^\/customers\/\d+\/amc$/, key: 'amc', create: true },
  { re: /^\/customers\/\d+\/amc\/(\d+)(\/(renew|link-assets))?$/, key: 'amc' },
  { re: /^\/engineers$/, key: 'engineer', create: true },
  { re: /^\/engineers\/(\d+)$/, key: 'engineer' },
  // Contacts live on the customer page: log them there
  {
    re: /^\/customers\/(\d+)\/contacts(\/\d+(\/primary)?)?$/,
    key: 'customer',
    message: (req, body) => {
      const name = (body as { contactName?: string } | undefined)?.contactName;
      if (req.path.endsWith('/primary')) return `Primary contact changed${name ? ` to ${name}` : ''}`;
      return req.method === 'POST' ? `Contact added${name ? `: ${name}` : ''}` : req.method === 'DELETE' ? 'Contact removed' : `Contact updated${name ? `: ${name}` : ''}`;
    },
  },
];

const FILE_KEYS: Record<string, RecordKey> = { Ticket: 'ticket', Call: 'call', Site: 'site', Asset: 'asset', AMC: 'amc', Customer: 'customer', Engineer: 'engineer' };

export function auditMiddleware(db: Db) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || !req.user) return next();
    const userId = req.user.id;

    // Files: log on the record they belong to
    let fileRef: { key: RecordKey; id: number; name: string; removed: boolean } | null = null;
    if (req.path === '/attachments' && req.method === 'POST') {
      const key = FILE_KEYS[String(req.query.refModule ?? '')];
      const id = Number(req.query.refId);
      if (key && id) fileRef = { key, id, name: decodeURIComponent(String(req.get('X-File-Name') ?? 'file')), removed: false };
    } else if (/^\/attachments\/\d+$/.test(req.path) && req.method === 'DELETE') {
      const [a] = await db.select().from(attachments).where(eq(attachments.id, Number(req.path.split('/')[2]))).limit(1).catch(() => []);
      const key = a ? FILE_KEYS[a.refModule] : undefined;
      if (a && key) fileRef = { key, id: a.refId, name: a.fileName, removed: true };
    }

    const rule = fileRef ? null : RULES.find((r) => r.re.test(req.path));
    if (!rule && !fileRef) return next();
    const id = rule && !rule.create ? Number(req.path.match(rule.re)![1]) : 0;
    let before: Record<string, unknown> | null = null;
    if (rule && !rule.create && !rule.message) before = await loadRecord(db, rule.key, id).catch(() => null);

    const record = async (body: unknown) => {
      try {
        if (fileRef) {
          await logActivity(db, fileRef.key, fileRef.id, userId, 'attachment', `${fileRef.removed ? 'Removed' : 'Added'} file ${fileRef.name}`);
        } else if (rule?.message) {
          await logActivity(db, rule.key, id, userId, 'changed', rule.message(req, body));
        } else if (rule?.create) {
          const newId = Number((body as { id?: unknown } | undefined)?.id);
          if (newId) await logActivity(db, rule.key, newId, userId, 'created', 'Created');
        } else if (rule && before) {
          const after = await loadRecord(db, rule.key, id);
          if (!after || (after.deletedAt && !before.deletedAt)) await logActivity(db, rule.key, id, userId, 'deleted', 'Deleted');
          else {
            const changes = await diffRows(db, before, after);
            if (changes.length) await logActivity(db, rule.key, id, userId, 'changed', '', changes);
          }
        }
      } catch (err) {
        console.error('Activity log failed:', err);
      }
    };

    // Log before the answer goes out, so the page sees it straight away
    let done = false;
    const json = res.json.bind(res);
    const end = res.end.bind(res) as (...a: unknown[]) => Response;
    res.json = ((body: unknown) => {
      if (res.statusCode >= 300 || done) return json(body);
      done = true;
      void record(body).finally(() => json(body));
      return res;
    }) as Response['json'];
    res.end = ((...args: unknown[]) => {
      if (res.statusCode >= 300 || done) return end(...args);
      done = true;
      void record(undefined).finally(() => end(...args));
      return res;
    }) as Response['end'];
    next();
  };
}
