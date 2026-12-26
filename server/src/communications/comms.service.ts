/**
 * WhatsApp / Email / Call from a customer's page (and WhatsApp on tickets).
 *
 *  - Who may use each one: Role Permissions → Communication (whatsapp, email, call; read = history)
 *  - Email is sent from our server — Microsoft 365 (Graph, .env MS_*) or SMTP (.env SMTP_*) — like the ERPNext email box:
 *    From, To, CC, BCC, Subject, rich text, signature, send me a copy, read receipt,
 *    attachments (customer / ticket files) and a printed PDF of the customer summary
 *  - WhatsApp opens wa.me and Call opens the phone dialer (tel:); both are only noted here
 *  - Everything sent is kept in the customer's communication history
 */
import { fieldReadable } from '../auth/permissions.js';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import nodemailer from 'nodemailer';
import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { attachments, communications, contacts, customers, serviceCalls, sites, tickets, users } from '../db/schema.js';
import type { Access } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isValidMobile, normalizePhone } from '../lib/phone.js';
import { storedPath } from '../attachments/attachments.service.js';
import { customerSummaryPdf } from './print.js';
import { createGraphSender, type GraphSettings } from './graph.js';

export type MailMessage = {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  attachments: { filename: string; content: Buffer; contentType?: string }[];
};
export type MailSender = (m: MailMessage) => Promise<{ messageId: string }>;
type MailSettings = { host: string; port: number; secure: boolean; user: string; pass: string; from: string[]; graph?: GraphSettings | null };

let sender: MailSender | null = null;
let fromList: string[] = [];

/** Called once at start-up (or by tests with a fake). */
export function configureMail(mail: MailSettings, fake?: MailSender) {
  fromList = mail.from.length ? mail.from : fake ? ['Dreamzcraft Service <service@dreamzcraft.test>'] : [];
  if (fake) {
    sender = fake;
    return;
  }
  // Microsoft 365 through Graph (app login), when set
  if (mail.graph) {
    sender = fromList.length ? createGraphSender(mail.graph) : null;
    return;
  }
  if (!mail.host || !mail.user || !mail.pass) {
    sender = null;
    return;
  }
  const t = nodemailer.createTransport({ host: mail.host, port: mail.port, secure: mail.secure, auth: { user: mail.user, pass: mail.pass }, connectionTimeout: 15_000, socketTimeout: 30_000 });
  sender = async (m) => {
    const r = await t.sendMail(m);
    return { messageId: String(r.messageId ?? '') };
  };
}

/** Can the server send email at all (SMTP or Microsoft 365)? */
export const mailReady = () => !!sender && fromList.length > 0;

/** A system email (password reset…) from the first allowed sender address. */
export async function sendSystemMail(to: string, subject: string, html: string, text: string) {
  if (!sender || !fromList.length) throw new Error('Email is not configured.');
  return sender({ from: fromList[0]!, to: [to], cc: [], bcc: [], subject, html, text, attachments: [] });
}

type Viewer = { userId: number; access: Access };
const can = (v: Viewer, action: 'read' | 'whatsapp' | 'email' | 'call') => v.access.isAdmin || !!v.access.perms.Communication?.[action];
const refuse = (v: Viewer, what: string) =>
  new HttpError(403, `Not permitted: ${what}. Your roles: ${v.access.roles.join(', ') || 'no role'}. Ask an Admin to allow it in Role Permissions → Communication.`);

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
const MAX_RECIPIENTS = 20;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024; // what most mail servers accept

async function loadCustomer(db: Db, id: number) {
  const [c] = await db.select().from(customers).where(and(eq(customers.id, id), isNull(customers.deletedAt))).limit(1);
  if (!c) throw notFound('Customer');
  return c;
}

/** Files that may go with an email about this customer: its own, its sites' and its tickets'. */
async function customerFiles(db: Db, customerId: number) {
  return db
    .select({ id: attachments.id, name: attachments.fileName, size: attachments.sizeBytes, module: attachments.refModule, refId: attachments.refId, filePath: attachments.filePath, mimeType: attachments.mimeType, createdAt: attachments.createdAt })
    .from(attachments)
    .where(
      or(
        and(eq(attachments.refModule, 'Customer'), eq(attachments.refId, customerId)),
        and(eq(attachments.refModule, 'Ticket'), inArray(attachments.refId, db.select({ id: tickets.id }).from(tickets).where(eq(tickets.customerId, customerId)))),
        and(eq(attachments.refModule, 'Site'), inArray(attachments.refId, db.select({ id: sites.id }).from(sites).where(eq(sites.customerId, customerId)))),
      ),
    )
    .orderBy(desc(attachments.createdAt))
    .limit(200);
}

export const PRINT_FORMATS = [{ key: 'customer-summary', label: 'Customer Summary (contacts, sites, AMC, open work orders)' }] as const;

/** What the email box needs. */
export async function emailContext(db: Db, customerId: number, v: Viewer, ticketId?: number) {
  if (!can(v, 'email')) throw refuse(v, 'Send email');
  const c = await loadCustomer(db, customerId);
  const people = await db
    .select({ id: contacts.id, name: contacts.contactName, email: contacts.email, designation: contacts.designation, isPrimary: contacts.isPrimary })
    .from(contacts)
    .where(and(eq(contacts.customerId, customerId), isNull(contacts.deletedAt), ne(contacts.email, '')))
    .orderBy(desc(contacts.isPrimary), asc(contacts.contactName));
  const [me] = await db.select({ signature: users.emailSignature, email: users.email, name: users.fullName }).from(users).where(eq(users.id, v.userId)).limit(1);
  const files = (await customerFiles(db, customerId)).map(({ filePath: _p, ...f }) => f);
  let subject = '';
  // Values for {{…}} in templates
  const vars: Record<string, string> = {
    customer_name: c.customerName,
    contact_name: people.find((p) => p.isPrimary)?.name ?? people[0]?.name ?? 'Sir/Madam',
    site_name: '',
    ticket_no: '',
    ticket_subject: '',
    visit_date: '',
    my_name: me?.name ?? '',
    today: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }),
  };
  if (ticketId) {
    const [t] = await db
      .select({ no: tickets.ticketNo, subject: tickets.subject, siteName: sites.siteName, contactName: contacts.contactName })
      .from(tickets)
      .leftJoin(sites, eq(sites.id, tickets.siteId))
      .leftJoin(contacts, eq(contacts.id, tickets.contactId))
      .where(and(eq(tickets.id, ticketId), eq(tickets.customerId, customerId)))
      .limit(1);
    if (t) {
      subject = `${t.no}: ${t.subject}`;
      Object.assign(vars, { ticket_no: t.no, ticket_subject: t.subject, site_name: t.siteName ?? '', contact_name: t.contactName ?? vars.contact_name });
      const [v] = await db
        .select({ date: serviceCalls.scheduledDate, start: serviceCalls.slotStart, end: serviceCalls.slotEnd })
        .from(serviceCalls)
        .where(and(eq(serviceCalls.ticketId, ticketId), isNull(serviceCalls.deletedAt), inArray(serviceCalls.status, ['Scheduled', 'In Progress'])))
        .orderBy(asc(serviceCalls.scheduledDate))
        .limit(1);
      if (v?.date) vars.visit_date = `${new Date(`${v.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}${v.start ? `, ${v.start.slice(0, 5)}–${(v.end ?? '').slice(0, 5)}` : ''}`;
    }
  }
  return {
    configured: !!sender,
    from: fromList,
    customerName: c.customerName,
    contacts: people,
    signature: me?.signature ?? '',
    myEmail: me?.email ?? null,
    files,
    printFormats: PRINT_FORMATS,
    subject,
    vars,
  };
}

const list = z.array(z.string()).max(MAX_RECIPIENTS).default([]);
const emailSchema = z.object({
  from: z.string().default(''),
  to: list,
  cc: list,
  bcc: list,
  subject: z.string().default(''),
  html: z.string().max(500_000).default(''),
  sendMeCopy: z.boolean().default(false),
  readReceipt: z.boolean().default(false),
  attachmentIds: z.array(z.number().int().positive()).max(20).default([]),
  printFormat: z.string().nullable().optional(),
  ticketId: z.number().int().positive().nullable().optional(),
});

/** Only safe formatting reaches the mail (the editor's bold, lists, tables, links, colours, images by URL). */
export function cleanHtml(html: string) {
  return sanitizeHtml(html, {
    allowedTags: ['p', 'br', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'blockquote', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'font', 'sub', 'sup'],
    allowedAttributes: { a: ['href', 'target'], img: ['src', 'alt', 'width', 'height'], '*': ['style'], font: ['color'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedStyles: {
      '*': {
        color: [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i],
        'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i],
        'text-align': [/^(left|right|center|justify)$/],
        'margin-left': [/^\d+(px|em)$/],
        'padding-left': [/^\d+(px|em)$/],
        border: [/^[\w\s#.]+$/],
        'border-collapse': [/^collapse$/],
        padding: [/^\d+(px|em)$/],
        'font-weight': [/^(bold|normal|\d{3})$/],
      },
    },
    transformTags: { a: sanitizeHtml.simpleTransform('a', { target: '_blank' }) },
  });
}
const textOf = (html: string) => sanitizeHtml(html.replace(/<\/(p|div|h\d|li|tr|blockquote)>|<br\s*\/?>/gi, '\n'), { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
const bare = (addr: string) => (addr.match(/<([^>]+)>/)?.[1] ?? addr).trim();

export async function sendEmail(db: Db, uploadDir: string, customerId: number, raw: unknown, v: Viewer) {
  if (!can(v, 'email')) throw refuse(v, 'Send email');
  const customer = await loadCustomer(db, customerId);
  if (!sender) throw new HttpError(409, 'Email is not set up yet. Ask the Admin to fill MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET and MAIL_FROM (Microsoft 365) in .env and restart.');
  const parsed = emailSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  const clean = (xs: string[]) => [...new Set(xs.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  const to = clean(i.to);
  const cc = clean(i.cc);
  const bcc = clean(i.bcc);
  if (!fromList.includes(i.from)) f.from = 'Choose a From address.';
  if (!to.length) f.to = 'Add at least one email address.';
  for (const [k, xs] of [['to', to], ['cc', cc], ['bcc', bcc]] as const) {
    const bad = xs.find((x) => !EMAIL_RE.test(x));
    if (bad) f[k] = `"${bad}" is not an email address.`;
  }
  const subject = i.subject.trim().replace(/\s+/g, ' ');
  if (!subject) f.subject = 'Write a subject.';
  else if (subject.length > 300) f.subject = 'At most 300 characters.';
  const html = cleanHtml(i.html);
  const text = textOf(html);
  if (!text && !i.attachmentIds.length && !i.printFormat) f.html = 'Write a message.';
  if (i.printFormat && !PRINT_FORMATS.some((p) => p.key === i.printFormat)) f.printFormat = 'Choose a print format.';
  let ticketId: number | null = null;
  if (i.ticketId) {
    const [t] = await db.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.id, i.ticketId), eq(tickets.customerId, customerId))).limit(1);
    if (!t) f.ticketId = 'Work Order not found for this customer.';
    else ticketId = t.id;
  }
  // Files: only this customer's
  const allowed = await customerFiles(db, customerId);
  const picked = i.attachmentIds.map((id) => allowed.find((a) => a.id === id));
  if (picked.some((p) => !p)) f.attachments = 'A chosen file does not belong to this customer.';
  if (Object.keys(f).length) throw invalid(f);

  const files: MailMessage['attachments'] = [];
  for (const p of picked) files.push({ filename: p!.name, content: await readFile(storedPath(uploadDir, p!.filePath)), contentType: p!.mimeType });
  if (i.printFormat) files.push({ filename: `${customer.customerName.replace(/[^\w\- ]+/g, '').trim() || 'Customer'} - Summary.pdf`, content: await customerSummaryPdf(db, customerId, { contractValue: fieldReadable(v.access, 'AMC Contract', 'contractValue') }), contentType: 'application/pdf' });
  const total = files.reduce((s, x) => s + x.content.length, 0);
  if (total > MAX_TOTAL_BYTES) throw invalid({ attachments: `Attachments are ${Math.round(total / 1024 / 1024)} MB; the limit is 20 MB.` });

  const [me] = await db.select({ email: users.email, name: users.fullName }).from(users).where(eq(users.id, v.userId)).limit(1);
  const myEmail = me?.email && EMAIL_RE.test(me.email) ? me.email : null;
  const bccAll = [...bcc];
  if (i.sendMeCopy) {
    if (!myEmail) throw invalid({ sendMeCopy: 'Your user has no email address. Add it in My Account first.' });
    if (!bccAll.includes(myEmail.toLowerCase())) bccAll.push(myEmail.toLowerCase());
  }
  const msg: MailMessage = {
    from: i.from,
    to,
    cc,
    bcc: bccAll,
    replyTo: myEmail ?? undefined,
    subject,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1c2433">${html}</div>`,
    text,
    headers: i.readReceipt ? { 'Disposition-Notification-To': bare(i.from), 'Return-Receipt-To': bare(i.from) } : undefined,
    attachments: files,
  };
  const base = {
    channel: 'Email' as const,
    customerId,
    ticketId,
    fromAddress: i.from.slice(0, 200),
    toAddress: to.join(', '),
    cc,
    bcc: bccAll,
    subject: subject.slice(0, 300),
    body: html,
    files: files.map((x, n) => ({ name: x.filename, size: x.content.length, attachmentId: picked[n]?.id })),
    userId: v.userId,
  };
  try {
    const r = await sender(msg);
    const [row] = await db.insert(communications).values({ ...base, status: 'Sent', messageId: r.messageId.slice(0, 300) }).returning();
    return row!;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    await db.insert(communications).values({ ...base, status: 'Failed', error: why.slice(0, 1000) });
    throw new HttpError(502, `The mail server did not accept the email: ${why.slice(0, 200)}`);
  }
}

/** WhatsApp opened or number dialled from the app: note it in the customer's history. */
export async function logContact(db: Db, customerId: number, raw: unknown, v: Viewer) {
  const p = z
    .object({ channel: z.enum(['WhatsApp', 'Call']), mobile: z.string().default(''), contactId: z.number().int().positive().nullable().optional(), message: z.string().max(5000).default(''), ticketId: z.number().int().positive().nullable().optional() })
    .safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'The form data is not valid.' });
  const i = p.data;
  if (!can(v, i.channel === 'WhatsApp' ? 'whatsapp' : 'call')) throw refuse(v, i.channel === 'WhatsApp' ? 'WhatsApp' : 'Call');
  await loadCustomer(db, customerId);
  const mobile = normalizePhone(i.mobile);
  if (!isValidMobile(mobile)) throw invalid({ mobile: 'Enter a 10-digit mobile number.' });
  let contactId: number | null = null;
  if (i.contactId) {
    const [c] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, i.contactId), eq(contacts.customerId, customerId))).limit(1);
    contactId = c?.id ?? null;
  }
  const [row] = await db
    .insert(communications)
    .values({ channel: i.channel, customerId, contactId, ticketId: i.ticketId ?? null, toAddress: mobile, body: i.message.trim(), userId: v.userId })
    .returning();
  return row!;
}

/** The customer's communication history, newest first. */
export async function history(db: Db, customerId: number, v: Viewer, opts: { channel?: string; limit?: number } = {}) {
  if (!can(v, 'read')) throw refuse(v, 'Read communication history');
  await loadCustomer(db, customerId);
  const conds = [eq(communications.customerId, customerId)];
  if (opts.channel && ['Email', 'WhatsApp', 'Call'].includes(opts.channel)) conds.push(eq(communications.channel, opts.channel as 'Email'));
  return db
    .select({
      id: communications.id,
      channel: communications.channel,
      toAddress: communications.toAddress,
      cc: communications.cc,
      fromAddress: communications.fromAddress,
      subject: communications.subject,
      body: communications.body,
      files: communications.files,
      status: communications.status,
      error: communications.error,
      createdAt: communications.createdAt,
      ticketId: communications.ticketId,
      ticketNo: tickets.ticketNo,
      contactName: contacts.contactName,
      userName: sql<string>`coalesce(nullif(${users.fullName}, ''), ${users.username})`,
    })
    .from(communications)
    .leftJoin(users, eq(users.id, communications.userId))
    .leftJoin(contacts, eq(contacts.id, communications.contactId))
    .leftJoin(tickets, eq(tickets.id, communications.ticketId))
    .where(and(...conds))
    .orderBy(desc(communications.createdAt), desc(communications.id))
    .limit(Math.min(opts.limit ?? 100, 300));
}

/** My email signature (My Account). */
export async function saveSignature(db: Db, userId: number, raw: unknown) {
  const p = z.object({ signature: z.string().max(20_000).default('') }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ signature: 'Signature is too long.' });
  const signature = cleanHtml(p.data.signature);
  await db.update(users).set({ emailSignature: signature }).where(eq(users.id, userId));
  return { signature };
}

