/**
 * 1.12 Attachment: photos, videos and documents on a Ticket, Asset, AMC or Site.
 *
 * Rules:
 *  - files are kept on the server in UPLOAD_DIR (YYYY/MM/<random>.<ext>), never under the web folder
 *  - max size MAX_UPLOAD_MB (25 MB); empty files refused
 *  - only known types, and the file's first bytes must match its extension
 *    (a renamed .exe is refused):
 *      Photo: jpg, jpeg, png, webp, heic, heif
 *      Video: mp4, mov, m4v, 3gp, webm, mkv
 *      Document: pdf, doc, docx, xls, xlsx, ppt, pptx, csv, txt
 *  - the record must exist; a Closed or Cancelled ticket takes no new files
 *  - at most 100 files per record
 *  - only the person who uploaded a file, or an admin, can remove it
 *  - ticket uploads and removals are written to the ticket timeline
 */
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { amcContracts, assets, attachments, ATTACHMENT_MODULES, customers, engineers, serviceCalls, sites, ticketActivities, tickets, users, type AttachmentModule } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { canOnCall } from '../calls/calls.service.js';
import { can, canOnTicket, canWorkOnTicket, level, refuse, type Access, type Doctype } from '../auth/permissions.js';

type Viewer = { userId: number; access: Access };
const PARENT: Record<AttachmentModule, Doctype> = { Ticket: 'Ticket', Asset: 'Asset', AMC: 'AMC Contract', Site: 'Site', Call: 'Service Call', Customer: 'Customer', Engineer: 'Engineer' };

const MAX_PER_RECORD = 100;

type Kind = { type: 'Photo' | 'Video' | 'Document'; mime: string; check: (b: Buffer) => boolean };

const at = (b: Buffer, offset: number, hex: string) => b.subarray(offset, offset + hex.length / 2).equals(Buffer.from(hex, 'hex'));
const ftyp = (b: Buffer) => b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp';
const brand = (b: Buffer) => b.subarray(8, 12).toString('latin1');
const zip = (b: Buffer) => at(b, 0, '504b0304');
const ole = (b: Buffer) => at(b, 0, 'd0cf11e0a1b11ae1');
const text = (b: Buffer) => !b.subarray(0, 8192).includes(0);

const KINDS: Record<string, Kind> = {
  jpg: { type: 'Photo', mime: 'image/jpeg', check: (b) => at(b, 0, 'ffd8ff') },
  jpeg: { type: 'Photo', mime: 'image/jpeg', check: (b) => at(b, 0, 'ffd8ff') },
  png: { type: 'Photo', mime: 'image/png', check: (b) => at(b, 0, '89504e470d0a1a0a') },
  webp: { type: 'Photo', mime: 'image/webp', check: (b) => at(b, 0, '52494646') && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  heic: { type: 'Photo', mime: 'image/heic', check: (b) => ftyp(b) && /^(heic|heix|hevc|mif1|msf1)$/.test(brand(b)) },
  heif: { type: 'Photo', mime: 'image/heif', check: (b) => ftyp(b) && /^(heic|heix|hevc|mif1|msf1)$/.test(brand(b)) },
  mp4: { type: 'Video', mime: 'video/mp4', check: ftyp },
  m4v: { type: 'Video', mime: 'video/mp4', check: ftyp },
  mov: { type: 'Video', mime: 'video/quicktime', check: (b) => ftyp(b) || b.subarray(4, 8).toString('latin1') === 'moov' || b.subarray(4, 8).toString('latin1') === 'wide' },
  '3gp': { type: 'Video', mime: 'video/3gpp', check: ftyp },
  webm: { type: 'Video', mime: 'video/webm', check: (b) => at(b, 0, '1a45dfa3') },
  mkv: { type: 'Video', mime: 'video/x-matroska', check: (b) => at(b, 0, '1a45dfa3') },
  pdf: { type: 'Document', mime: 'application/pdf', check: (b) => b.subarray(0, 1024).includes(Buffer.from('%PDF-')) },
  doc: { type: 'Document', mime: 'application/msword', check: ole },
  xls: { type: 'Document', mime: 'application/vnd.ms-excel', check: ole },
  ppt: { type: 'Document', mime: 'application/vnd.ms-powerpoint', check: ole },
  docx: { type: 'Document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', check: zip },
  xlsx: { type: 'Document', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', check: zip },
  pptx: { type: 'Document', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', check: zip },
  csv: { type: 'Document', mime: 'text/csv', check: text },
  txt: { type: 'Document', mime: 'text/plain', check: text },
};
export const ALLOWED_EXTENSIONS = Object.keys(KINDS);

/** File names: keep letters, digits, spaces and . _ - ( ); at most 150 characters. */
function cleanName(raw: string) {
  const base = path.basename(raw.replace(/\\/g, '/')).normalize('NFC');
  const cleaned = base.replace(/[^\p{L}\p{N} ._()-]+/gu, '_').replace(/\s+/g, ' ').trim();
  return cleaned.slice(-150) || 'file';
}

type RefInfo = { label: string; closedTicket?: string };

/** Checks the record exists; returns a label for messages. */
async function findRecord(db: Db, module: AttachmentModule, refId: number): Promise<RefInfo> {
  if (module === 'Ticket') {
    const [t] = await db.select({ no: tickets.ticketNo, status: tickets.status }).from(tickets).where(and(eq(tickets.id, refId), isNull(tickets.deletedAt))).limit(1);
    if (!t) throw notFound('Ticket');
    return { label: t.no, closedTicket: t.status === 'Closed' || t.status === 'Cancelled' ? t.status : undefined };
  }
  if (module === 'Asset') {
    const [a] = await db.select({ code: assets.assetCode }).from(assets).where(and(eq(assets.id, refId), isNull(assets.deletedAt))).limit(1);
    if (!a) throw notFound('Asset');
    return { label: a.code };
  }
  if (module === 'AMC') {
    const [c] = await db.select({ no: amcContracts.contractNo }).from(amcContracts).where(and(eq(amcContracts.id, refId), isNull(amcContracts.deletedAt))).limit(1);
    if (!c) throw notFound('AMC contract');
    return { label: c.no };
  }
  if (module === 'Call') {
    const [c] = await db.select({ no: serviceCalls.callNo, status: serviceCalls.status }).from(serviceCalls).where(and(eq(serviceCalls.id, refId), isNull(serviceCalls.deletedAt))).limit(1);
    if (!c) throw notFound('Service call');
    return { label: c.no, closedTicket: c.status === 'Cancelled' ? 'Cancelled' : undefined };
  }
  if (module === 'Customer') {
    const [c] = await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, refId)).limit(1);
    if (!c) throw notFound('Customer');
    return { label: c.name };
  }
  if (module === 'Engineer') {
    const [e] = await db.select({ name: engineers.engineerName }).from(engineers).where(and(eq(engineers.id, refId), isNull(engineers.deletedAt))).limit(1);
    if (!e) throw notFound('Engineer');
    return { label: e.name };
  }
  const [s] = await db.select({ code: sites.siteCode }).from(sites).where(and(eq(sites.id, refId), isNull(sites.deletedAt))).limit(1);
  if (!s) throw notFound('Site');
  return { label: s.code };
}

/**
 * See: read on the parent record (tickets: own or all).
 * Work: Attachment create/delete AND the right to work on the parent
 * (tickets: write or change status; others: write on that document type).
 */
export async function checkAttachmentAccess(db: Db, module: AttachmentModule, refId: number, viewer: Viewer, mode: 'see' | 'create' | 'delete') {
  const { access, userId } = viewer;
  if (mode !== 'see' && !can(access, 'Attachment', mode)) refuse(access, 'Attachment', mode);
  if (module === 'Ticket') {
    const [t] = await db.select({ agentId: tickets.agentId, createdBy: tickets.createdBy }).from(tickets).where(eq(tickets.id, refId)).limit(1);
    if (!t) throw notFound('Ticket');
    if (!canOnTicket(access, userId, t, 'read')) throw notFound('Ticket');
    if (mode !== 'see' && !canWorkOnTicket(access, userId, t)) refuse(access, 'Ticket', 'write');
    return;
  }
  if (module === 'Call') {
    const [c] = await db.select().from(serviceCalls).where(eq(serviceCalls.id, refId)).limit(1);
    if (!c || !(await canOnCall(db, viewer, c, 'read'))) throw notFound('Service call');
    if (mode !== 'see' && !(await canOnCall(db, viewer, c, 'write'))) refuse(access, 'Service Call', 'write');
    return;
  }
  const parent = PARENT[module];
  if (!can(access, parent, 'read')) refuse(access, parent, 'read');
  // Customers come from ERPNext and have no Write here: reading the customer is enough to add files
  if (mode !== 'see' && module !== 'Customer' && !can(access, parent, 'write')) refuse(access, parent, 'write');
}

export function parseRef(moduleRaw: unknown, idRaw: unknown): { module: AttachmentModule; refId: number } {
  const module = String(moduleRaw ?? '') as AttachmentModule;
  const refId = Number(idRaw);
  if (!(ATTACHMENT_MODULES as readonly string[]).includes(module)) throw invalid({ refModule: 'Unknown record type.' });
  if (!Number.isInteger(refId) || refId <= 0) throw invalid({ refId: 'Record not found.' });
  return { module, refId };
}

export async function listAttachments(db: Db, module: AttachmentModule, refId: number, viewer: Viewer) {
  await findRecord(db, module, refId);
  await checkAttachmentAccess(db, module, refId, viewer, 'see');
  return db
    .select({
      id: attachments.id,
      fileName: attachments.fileName,
      fileType: attachments.fileType,
      mimeType: attachments.mimeType,
      sizeBytes: attachments.sizeBytes,
      caption: attachments.caption,
      createdAt: attachments.createdAt,
      uploadedBy: attachments.uploadedBy,
      uploadedByName: users.fullName,
    })
    .from(attachments)
    .leftJoin(users, eq(users.id, attachments.uploadedBy))
    .where(and(eq(attachments.refModule, module), eq(attachments.refId, refId)))
    .orderBy(asc(attachments.createdAt), asc(attachments.id));
}

export type UploadInput = { module: AttachmentModule; refId: number; fileName: string; caption: string; body: Buffer; userId: number; viewer: Viewer };

export async function saveAttachment(db: Db, uploadDir: string, maxBytes: number, input: UploadInput) {
  const record = await findRecord(db, input.module, input.refId);
  await checkAttachmentAccess(db, input.module, input.refId, input.viewer, 'create');
  if (record.closedTicket) throw new HttpError(409, `${record.label} is ${record.closedTicket}. Reopen it to add files.`);

  const fileName = cleanName(input.fileName);
  const ext = path.extname(fileName).slice(1).toLowerCase();
  const kind = KINDS[ext];
  const caption = input.caption.trim().replace(/\s+/g, ' ');
  const f: Record<string, string> = {};
  if (!kind) f.file = `This file type is not allowed. Use photos (jpg, png, webp, heic), videos (mp4, mov, webm) or documents (pdf, Word, Excel, PowerPoint, csv, txt).`;
  else if (input.body.length === 0) f.file = 'The file is empty.';
  else if (input.body.length > maxBytes) f.file = `The file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`;
  else if (!kind.check(input.body)) f.file = `The file's contents are not a real .${ext} file.`;
  if (caption.length > 300) f.caption = 'Caption can be at most 300 characters.';
  if (Object.keys(f).length) throw invalid(f);

  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(attachments)
    .where(and(eq(attachments.refModule, input.module), eq(attachments.refId, input.refId)));
  if (n >= MAX_PER_RECORD) throw invalid({ file: `${record.label} already has ${MAX_PER_RECORD} files. Remove some first.` });

  const now = new Date();
  const rel = path.posix.join(String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), `${randomUUID()}.${ext}`);
  const full = path.join(path.resolve(uploadDir), rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, input.body, { flag: 'wx' });

  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(attachments)
        .values({ refModule: input.module, refId: input.refId, filePath: rel, fileName, fileType: kind!.type, mimeType: kind!.mime, sizeBytes: input.body.length, caption, uploadedBy: input.userId })
        .returning();
      if (input.module === 'Ticket') {
        await tx.insert(ticketActivities).values({ ticketId: input.refId, activityType: 'System', message: `${kind!.type} added: ${fileName}${caption ? ` – ${caption}` : ''}`, userId: input.userId });
      }
      return row!;
    });
  } catch (err) {
    await unlink(full).catch(() => undefined); // no orphan files
    throw err;
  }
}

export async function getAttachment(db: Db, id: number) {
  const [row] = await db.select().from(attachments).where(eq(attachments.id, id)).limit(1);
  if (!row) throw notFound('File');
  return row;
}

/** Full path of a stored file, checked to stay inside the upload folder. */
export function storedPath(uploadDir: string, filePath: string) {
  const root = path.resolve(uploadDir);
  const full = path.resolve(root, filePath);
  if (!full.startsWith(root + path.sep)) throw notFound('File');
  return full;
}

export async function removeAttachment(db: Db, uploadDir: string, id: number, viewer: Viewer) {
  const row = await getAttachment(db, id);
  await checkAttachmentAccess(db, row.refModule, row.refId, viewer, 'delete');
  // "Only If Creator" on Attachment delete: only files the user added
  if (level(viewer.access, 'Attachment', 'delete') === 'own' && row.uploadedBy !== viewer.userId) {
    throw new HttpError(403, 'You can remove only files you added.');
  }
  const user = { id: viewer.userId };
  const record = await findRecord(db, row.refModule, row.refId).catch(() => null);
  if (record?.closedTicket) throw new HttpError(409, `${record.label} is ${record.closedTicket}. Its files can't be removed.`);
  await db.transaction(async (tx) => {
    await tx.delete(attachments).where(eq(attachments.id, id));
    if (row.refModule === 'Ticket' && record) {
      await tx.insert(ticketActivities).values({ ticketId: row.refId, activityType: 'System', message: `${row.fileType} removed: ${row.fileName}`, userId: user.id });
    }
  });
  await unlink(storedPath(uploadDir, row.filePath)).catch(() => undefined);
}
