/**
 * Email templates: standard texts picked in the email box.
 *  - Shared: everyone with email rights sees and uses it. Personal: only the owner.
 *  - Anyone who may send email can make templates; a template is changed or deleted by its owner or an Admin.
 *    The starting templates (no owner) are changed by an Admin only.
 *  - {{customer_name}}, {{contact_name}}, {{site_name}}, {{ticket_no}}, {{ticket_subject}}, {{visit_date}},
 *    {{my_name}}, {{today}} are filled in when the template is chosen; the text stays editable.
 */
import { and, asc, eq, or } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { emailTemplates, users } from '../db/schema.js';
import type { Access } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { cleanHtml } from './comms.service.js';

type Viewer = { userId: number; access: Access };
export const TEMPLATE_FIELDS = ['customer_name', 'contact_name', 'site_name', 'ticket_no', 'ticket_subject', 'visit_date', 'my_name', 'today'] as const;

const mayEmail = (v: Viewer) => v.access.isAdmin || !!v.access.perms.Communication?.email;
const refuse = (v: Viewer) => new HttpError(403, `Not permitted: email templates. Your roles: ${v.access.roles.join(', ') || 'no role'}. Ask an Admin to allow "Send email" in Role Permissions → Communication.`);
const mayChange = (v: Viewer, t: { createdBy: number | null }) => v.access.isAdmin || (t.createdBy !== null && t.createdBy === v.userId);

export async function listTemplates(db: Db, v: Viewer) {
  if (!mayEmail(v)) throw refuse(v);
  const rows = await db
    .select({ id: emailTemplates.id, name: emailTemplates.name, subject: emailTemplates.subject, body: emailTemplates.body, isShared: emailTemplates.isShared, createdBy: emailTemplates.createdBy, ownerName: users.fullName, updatedAt: emailTemplates.updatedAt })
    .from(emailTemplates)
    .leftJoin(users, eq(users.id, emailTemplates.createdBy))
    .where(or(eq(emailTemplates.isShared, true), eq(emailTemplates.createdBy, v.userId)))
    .orderBy(asc(emailTemplates.name));
  return rows.map((r) => ({ ...r, canEdit: mayChange(v, r) }));
}

const schema = z.object({ name: z.string().default(''), subject: z.string().default(''), body: z.string().max(200_000).default(''), isShared: z.boolean().default(true) });

async function check(db: Db, raw: unknown, exceptId?: number) {
  const p = schema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'The form data is not valid.' });
  const name = p.data.name.trim().replace(/\s+/g, ' ');
  const subject = p.data.subject.trim().replace(/\s+/g, ' ');
  const body = cleanHtml(p.data.body);
  const f: Record<string, string> = {};
  if (name.length < 2) f.name = 'Give the template a name.';
  else if (name.length > 100) f.name = 'At most 100 characters.';
  if (subject.length > 300) f.subject = 'At most 300 characters.';
  if (!subject && !body.replace(/<[^>]+>/g, '').trim()) f.body = 'Write the subject or the message.';
  if (!f.name) {
    const same = await db.select({ id: emailTemplates.id }).from(emailTemplates).where(eq(emailTemplates.name, name));
    if (same.some((s) => s.id !== exceptId)) f.name = 'A template with this name exists.';
  }
  if (Object.keys(f).length) throw invalid(f);
  return { name, subject, body, isShared: p.data.isShared };
}

export async function createTemplate(db: Db, raw: unknown, v: Viewer) {
  if (!mayEmail(v)) throw refuse(v);
  const values = await check(db, raw);
  const [row] = await db.insert(emailTemplates).values({ ...values, createdBy: v.userId }).returning();
  return { ...row!, canEdit: true };
}

async function load(db: Db, id: number, v: Viewer) {
  if (!mayEmail(v)) throw refuse(v);
  const [t] = await db.select().from(emailTemplates).where(eq(emailTemplates.id, id)).limit(1);
  if (!t || (!t.isShared && t.createdBy !== v.userId)) throw notFound('Template');
  if (!mayChange(v, t)) throw new HttpError(403, t.createdBy === null ? 'Only an Admin can change the standard templates.' : 'Only the person who made this template (or an Admin) can change it.');
  return t;
}

export async function updateTemplate(db: Db, id: number, raw: unknown, v: Viewer) {
  await load(db, id, v);
  const values = await check(db, raw, id);
  const [row] = await db.update(emailTemplates).set({ ...values, updatedAt: new Date() }).where(eq(emailTemplates.id, id)).returning();
  return { ...row!, canEdit: true };
}

export async function deleteTemplate(db: Db, id: number, v: Viewer) {
  await load(db, id, v);
  await db.delete(emailTemplates).where(and(eq(emailTemplates.id, id)));
  return { ok: true };
}
