/**
 * SERVICE COMPLETION REPORT (A4 PDF): company header and page footer on every page,
 * report and work order facts, work performed, photos, materials, visit, charges,
 * feedback, signatures, verification. Stored as a PDF attachment of the work order
 * (or the visit, if it has no work order) and linked from the report.
 */
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appSettings, attachments, serviceCalls, serviceReportMaterials, serviceReportPhotos, serviceReports, serviceReportSignatures, users } from '../db/schema.js';
import { getCompany } from '../settings/company.service.js';
import { reportContext } from './reports.service.js';

const require = createRequire(import.meta.url);
/** DejaVu has ₹ ★ ✓; if the font package is missing (npm install not run), fall back to the built-in Helvetica. */
function fonts(): { R: string; B: string; unicode: boolean } {
  try {
    const dir = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
    return { R: path.join(dir, 'DejaVuSans.ttf'), B: path.join(dir, 'DejaVuSans-Bold.ttf'), unicode: true };
  } catch {
    return { R: 'Helvetica', B: 'Helvetica-Bold', unicode: false };
  }
}

const NAVY = '#14213d';
const BLUE = '#1d5fbf';
const MUTED = '#5b6575';
const LINE = '#d5dbe3';
const SOFT = '#f3f6fa';

/** opts.charges=false: leave the charges out (user without the Commercial level); opts.store=false: only return the file. */
export async function makeReportPdf(db: Db, reportId: number, uploadDir: string, timezone: string, opts: { charges?: boolean; store?: boolean } = {}) {
  const [r] = await db.select().from(serviceReports).where(eq(serviceReports.id, reportId)).limit(1);
  if (!r) throw new Error('Report not found');
  const [c] = await db.select().from(serviceCalls).where(eq(serviceCalls.id, r.callId)).limit(1);
  const ctx = await reportContext(db, c!);
  const company = await getCompany(db);
  const photos = await db.select().from(serviceReportPhotos).where(eq(serviceReportPhotos.reportId, reportId)).orderBy(asc(serviceReportPhotos.id));
  const mats = await db.select().from(serviceReportMaterials).where(eq(serviceReportMaterials.reportId, reportId)).orderBy(asc(serviceReportMaterials.sortOrder));
  const sigs = await db.select().from(serviceReportSignatures).where(eq(serviceReportSignatures.reportId, reportId));
  const people = await db.select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, [r.submittedBy, r.verifiedBy].filter((x): x is number => !!x).concat(0)));
  const nameOf = (id: number | null) => people.find((p) => p.id === id)?.name ?? '';
  const [logoRow] = await db.select().from(appSettings).where(eq(appSettings.key, 'company_logo')).limit(1);
  const logoMatch = logoRow?.value.match(/^data:image\/(png|jpeg);base64,(.+)$/);
  const logo = logoMatch ? Buffer.from(logoMatch[2]!, 'base64') : null;
  const file = (rel: string) => readFile(path.join(path.resolve(uploadDir), rel)).catch(() => null);

  const dt = (v: Date | string | null | undefined, withTime = true) =>
    v ? new Date(v).toLocaleString('en-IN', { timeZone: timezone, day: '2-digit', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) }) : '—';
  const day = (v: string | null | undefined) => (v ? new Date(`${v}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
  const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const yn = (b: boolean | null | undefined) => (b == null ? '—' : b ? 'Yes' : 'No');

  const doc = new PDFDocument({ size: 'A4', margins: { top: 108, bottom: 56, left: 42, right: 42 }, bufferPages: true, info: { Title: `Service Report ${r.reportNo}`, Author: company.companyName, Subject: ctx.workOrder?.no ?? c!.callNo } });
  const f = fonts();
  doc.registerFont('R', f.R);
  doc.registerFont('B', f.B);
  if (!f.unicode) {
    // Helvetica has no ₹ ★ ☆ ☑: write them in plain text
    const text = doc.text.bind(doc);
    const plain = (v: unknown) => (typeof v === 'string' ? v.replace(/₹/g, 'Rs. ').replace(/★/g, '*').replace(/☆/g, '-').replace(/☑/g, '[x]') : v);
    (doc as unknown as { text: (...a: unknown[]) => unknown }).text = (...a: unknown[]) => (text as (...x: unknown[]) => unknown)(...a.map((v, i) => (i === 0 ? plain(v) : v)));
  }
  doc.font('R');
  const chunks: Buffer[] = [];
  doc.on('data', (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const L = doc.page.margins.left;
  const W = doc.page.width - L - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const room = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage();
  };

  const title = (text: string) => {
    room(46);
    doc.moveDown(0.6);
    const y = doc.y;
    doc.rect(L, y, W, 20).fill(NAVY);
    doc.fillColor('#fff').font('B').fontSize(10).text(text.toUpperCase(), L + 8, y + 5, { width: W - 16 });
    doc.fillColor('#000').font('R');
    doc.y = y + 26;
  };
  /** Two-column facts table: [label, value] pairs. */
  const facts = (rows: [string, string][], cols = 2) => {
    const colW = W / cols;
    const labelW = cols === 2 ? 92 : 120;
    for (let i = 0; i < rows.length; i += cols) {
      const slice = rows.slice(i, i + cols);
      const h = Math.max(...slice.map(([, v]) => doc.font('R').fontSize(9).heightOfString(v || '—', { width: colW - labelW - 10 }))) + 7;
      room(h);
      const y = doc.y;
      slice.forEach(([k, v], j) => {
        const x = L + j * colW;
        doc.font('B').fontSize(8).fillColor(MUTED).text(k, x, y + 3, { width: labelW - 4 });
        doc.font('R').fontSize(9).fillColor('#000').text(v || '—', x + labelW, y + 3, { width: colW - labelW - 10 });
      });
      doc.moveTo(L, y + h).lineTo(L + W, y + h).strokeColor(LINE).lineWidth(0.5).stroke();
      doc.y = y + h;
    }
  };
  const para = (label: string, text: string) => {
    const v = text.trim() || '—';
    doc.font('R').fontSize(9.5);
    const h = doc.heightOfString(v, { width: W }) + 16;
    room(Math.min(h, 120));
    doc.font('B').fontSize(8.5).fillColor(MUTED).text(label.toUpperCase(), L, doc.y + 2);
    doc.font('R').fontSize(9.5).fillColor('#000').text(v, L, doc.y + 1, { width: W });
    doc.moveDown(0.5);
  };
  const table = (head: string[], widths: number[], rows: string[][], align: ('left' | 'right')[] = []) => {
    const draw = (cells: string[], bold: boolean, fill?: string) => {
      doc.font(bold ? 'B' : 'R').fontSize(8.5);
      const h = Math.max(...cells.map((t, i) => doc.heightOfString(t || '—', { width: widths[i]! - 8 }))) + 8;
      room(h);
      const y = doc.y;
      if (fill) doc.rect(L, y, W, h).fill(fill);
      let x = L;
      cells.forEach((t, i) => {
        doc.fillColor(bold ? NAVY : '#000').text(t || '—', x + 4, y + 4, { width: widths[i]! - 8, align: align[i] ?? 'left' });
        x += widths[i]!;
      });
      doc.moveTo(L, y + h).lineTo(L + W, y + h).strokeColor(LINE).lineWidth(0.5).stroke();
      doc.y = y + h;
    };
    draw(head, true, SOFT);
    rows.forEach((r2) => draw(r2, false));
    doc.fillColor('#000');
  };

  // ---- Page 1: report, customer, site, work order, complaint, assets
  doc.font('B').fontSize(15).fillColor(NAVY).text('SERVICE COMPLETION REPORT', L, doc.y, { width: W, align: 'center' });
  doc.font('R').fontSize(9).fillColor(MUTED).text(`${r.reportNo}${r.revision > 1 ? ` · revision ${r.revision}` : ''} · ${r.status === 'Verified' ? 'Verified' : r.status === 'Submitted' ? 'Submitted, awaiting verification' : r.status}`, { width: W, align: 'center' });
  doc.fillColor('#000');
  title('Report');
  facts([
    ['Report no.', r.reportNo],
    ['Report date', dt(r.submittedAt ?? r.createdAt, false)],
    ['Work order', ctx.workOrder ? `${ctx.workOrder.no} (logged ${dt(ctx.workOrder.createdAt, false)})` : '—'],
    ['Service visit', `${c!.callNo} · ${c!.callType}`],
  ]);
  title('Customer & site');
  facts([
    ['Customer', ctx.customer?.name ?? ''],
    ['Customer code', ctx.customer?.code ?? ''],
    ['Site', `${ctx.site?.name ?? ''}${ctx.site?.code ? ` (${ctx.site.code})` : ''}`],
    ['GSTIN', ctx.customer?.gstin ?? ''],
    ['Site address', [ctx.site?.address, ctx.site?.city, ctx.site?.state, ctx.site?.pincode].filter(Boolean).join(', ')],
    ['Contact', ctx.contact ? `${ctx.contact.name}${ctx.contact.designation ? `, ${ctx.contact.designation}` : ''}` : ''],
    ['Mobile', ctx.contact?.mobile ?? ''],
    ['Email', ctx.contact?.email ?? ''],
    ...(r.altContactName ? ([['Site contact today', `${r.altContactName}${r.altContactDesignation ? `, ${r.altContactDesignation}` : ''}${r.altContactMobile ? ` · ${r.altContactMobile}` : ''}`]] as [string, string][]) : []),
  ]);
  title('Work order');
  facts([
    ['Subject', ctx.workOrder?.subject ?? c!.subject],
    ['Category', [ctx.category, ctx.subcategory].filter(Boolean).join(' › ')],
    ['Priority', c!.priority],
    ['Coverage', `${ctx.charges.kind}${ctx.amc ? ` · AMC ${ctx.amc.no} (till ${day(ctx.amc.endDate)})` : ''}`],
    ['Scheduled', `${day(c!.scheduledDate)}${c!.slotStart ? ` ${c!.slotStart}–${c!.slotEnd}` : ''}`],
    ['Engineers', ctx.team.map((t) => `${t.name}${t.isLead ? ' (lead)' : ''}`).join(', ')],
  ]);
  para('Complaint / reported problem', ctx.workOrder?.description || c!.description || '');
  if (ctx.assets.length) {
    title('Assets');
    table(
      ['Asset', 'Category', 'Brand / model', 'Serial no.', 'Location', 'Warranty till'],
      [70, 70, 110, 90, 105, 66].map((w) => (w * W) / 511),
      ctx.assets.map((a) => [a.code, a.category, [a.brand, a.model].filter(Boolean).join(' '), a.serial ?? '', a.location ?? '', day(a.warrantyEnd)]),
    );
  }
  if (r.technicalNotes) para('Additional technical information', r.technicalNotes);

  // ---- Page 2: work performed
  doc.addPage();
  title('Work done');
  para('Problem observed', r.problemObserved);
  para('Work performed', r.workPerformed);
  facts([['Final equipment status', r.equipmentStatus]]);
  para('Pending issues', r.pendingIssues || (r.equipmentStatus === 'Fully Operational' ? 'None' : ''));
  // Older reports (before the simpler form): print what was filled in, nothing is lost
  if (r.initialInspection) para('Initial inspection', r.initialInspection);
  if (r.diagnosis) para('Root cause / diagnosis', r.diagnosis);
  if (r.rectification) para('Repair / rectification', r.rectification);
  if (r.testing) para('Testing performed', r.testing);
  if (r.statusReason) para('Why not fully operational', r.statusReason);
  if (r.followUpRequired && r.followUpNote && r.followUpNote !== r.pendingIssues) para('Further visit', r.followUpNote);
  if (r.recommendations) para('Recommendations', r.recommendations);
  if (r.additionalWorkNote) para('Additional work needing approval (not charged without customer approval)', r.additionalWorkNote);
  if (r.remarks) para('Additional remarks', r.remarks);

  // ---- Photos
  if (photos.length || r.photoException) {
    title('Photographs');
    if (!photos.length) para('No completion photographs', r.photoException);
    for (const cat of ['Before', 'After', 'Equipment', 'During', 'Additional']) {
      const list = photos.filter((p) => p.category === cat);
      if (!list.length) continue;
      room(30);
      doc.font('B').fontSize(9).fillColor(NAVY).text(`${cat === 'Equipment' ? 'Equipment / installation' : cat === 'Additional' ? 'Additional evidence' : `${cat} service`} (${list.length})`, L, doc.y + 4);
      doc.fillColor('#000').moveDown(0.3);
      const boxW = (W - 12) / 2;
      const boxH = 190;
      for (let i = 0; i < list.length; i += 2) {
        room(boxH + 26);
        const y = doc.y;
        for (let j = 0; j < 2 && i + j < list.length; j++) {
          const p = list[i + j]!;
          const x = L + j * (boxW + 12);
          const img = await file(p.filePath);
          doc.rect(x, y, boxW, boxH).strokeColor(LINE).lineWidth(0.5).stroke();
          if (img) {
            try {
              doc.image(img, x + 3, y + 3, { fit: [boxW - 6, boxH - 6], align: 'center', valign: 'center' });
            } catch {
              doc.fontSize(8).fillColor(MUTED).text('Photo could not be read', x + 6, y + boxH / 2, { width: boxW - 12, align: 'center' });
            }
          }
          doc.font('R').fontSize(7.5).fillColor(MUTED).text(`${p.caption ? `${p.caption} · ` : ''}${dt(p.uploadedAt)}`, x, y + boxH + 3, { width: boxW, height: 18, ellipsis: true });
        }
        doc.fillColor('#000');
        doc.y = y + boxH + 22;
      }
    }
    if (photos.length && r.photoException) para('Note on photos', r.photoException);
  }

  // ---- Materials, labour, charges
  title('Materials & spare parts used');
  if (!mats.length) para('', 'No materials used.');
  else
    table(
      ['#', 'Item code', 'Item', 'Qty', 'UOM', 'Serial no.', 'Remarks'],
      [22, 70, 140, 45, 40, 80, 114].map((w) => (w * W) / 511),
      mats.map((m, i) => [String(i + 1), m.itemCode, `${m.itemName}${m.description ? `\n${m.description}` : ''}`, String(m.qty), m.uom, m.serialNo, m.remarks]),
      ['left', 'left', 'left', 'right', 'left', 'left', 'left'],
    );
  title('Labour & visit');
  const mins = r.workStartAt && r.workEndAt ? Math.round((r.workEndAt.getTime() - r.workStartAt.getTime()) / 60000) : null;
  facts([
    ['Arrived', dt(r.arrivalAt)],
    ['Checked out', dt(r.checkoutAt)],
    ['Work started', dt(r.workStartAt)],
    ['Work ended', dt(r.workEndAt)],
    ['Work duration', mins == null ? '—' : `${Math.floor(mins / 60)} h ${mins % 60} min`],
    ['Labour hours', r.labourHours == null ? '—' : String(r.labourHours)],
    ['Travel time', r.travelMinutes == null ? '—' : `${r.travelMinutes} min`],
    ['Technicians', String(r.technicians)],
  ]);
  if (opts.charges !== false) {
  title('Service charges');
  const ch = ctx.charges;
  facts([
    ['Service type', ch.kind],
    ['Charge type', ch.coverage === 'Chargeable' ? ch.chargeType : 'Free (no charge)'],
    ['Estimated', ch.coverage === 'Chargeable' ? inr(ch.estimated) : '—'],
    ['Approved', ch.coverage === 'Chargeable' ? `${inr(ch.approved)} (${ch.approvalStatus})` : '—'],
    ['Final charge', ch.coverage === 'Chargeable' ? `${inr(ch.actual ?? ch.approved ?? ch.estimated)} + GST ${ch.taxRate}%` : '—'],
    ['Invoice / payment', `${ch.invoiceStatus} / ${ch.paymentStatus}`],
  ]);
  doc.font('R').fontSize(7.5).fillColor(MUTED).text('Charges are as recorded and approved in the work order. The customer\u2019s signature on this report confirms the work performed; it is not a receipt of payment or an acceptance of additional charges.', L, doc.y + 2, { width: W });
  doc.fillColor('#000').moveDown(0.5);
  }

  // ---- Feedback, signatures, verification
  title('Customer feedback');
  if (r.customerNotAvailable) para('Customer not available', r.notAvailableReason);
  else {
    facts([
      ['Rating', r.rating ? `${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}  ${['', 'Very poor', 'Poor', 'Average', 'Good', 'Excellent'][r.rating]}` : '—'],
      ['Issue resolved', yn(r.issueResolved)],
      ['Working properly', yn(r.equipmentWorking)],
      ['Another visit', yn(r.anotherVisit)],
      ['Would recommend', yn(r.wouldRecommend)],
      ['Given by', `${r.feedbackName}${r.feedbackDesignation ? `, ${r.feedbackDesignation}` : ''}`],
    ]);
    if (r.feedback) para('Customer feedback', r.feedback);
    if (r.customerRemarks) para('Customer remarks', r.customerRemarks);
  }
  title('Acknowledgement & signatures');
  if (!r.customerNotAvailable && !r.signatureRefused && r.ackConfirmed) {
    doc.font('R').fontSize(8.5).text('☑ I confirm that the above service activity was performed and the details recorded in this report are correct.', L, doc.y, { width: W });
    doc.moveDown(0.4);
  }
  room(130);
  const sy = doc.y;
  const sw = (W - 20) / 2;
  for (const [i, type] of (['Customer', 'Engineer'] as const).entries()) {
    const s = sigs.find((x) => x.signerType === type);
    const x = L + i * (sw + 20);
    doc.rect(x, sy, sw, 76).strokeColor(LINE).lineWidth(0.5).stroke();
    const img = s ? await file(s.filePath) : null;
    if (img) doc.image(img, x + 6, sy + 4, { fit: [sw - 12, 68], align: 'center', valign: 'center' });
    else
      doc
        .font('R')
        .fontSize(8.5)
        .fillColor(MUTED)
        .text(type === 'Customer' ? (r.customerNotAvailable ? 'Customer not available' : r.signatureRefused ? `Refused to sign: ${r.refusalReason}` : 'Not signed') : 'Not signed', x + 8, sy + 30, { width: sw - 16, align: 'center' });
    doc.font('B').fontSize(8.5).fillColor('#000').text(`${type}: ${s?.signerName ?? '—'}${s?.designation ? `, ${s.designation}` : ''}`, x, sy + 80, { width: sw });
    doc.font('R').fontSize(7.5).fillColor(MUTED).text(s ? `Signed ${dt(s.signedAt)}` : '', x, doc.y, { width: sw });
  }
  doc.fillColor('#000');
  doc.y = sy + 112;
  title('Submission & verification');
  facts([
    ['Submitted', `${dt(r.submittedAt)}${r.submittedBy ? ` by ${nameOf(r.submittedBy)}` : ''}`],
    ['Verification', r.status === 'Verified' ? `Verified ${dt(r.verifiedAt)} by ${nameOf(r.verifiedBy)}` : r.status === 'Submitted' ? 'Awaiting coordinator verification' : r.status],
    ...(r.reviewRemarks ? ([['Review remarks', r.reviewRemarks]] as [string, string][]) : []),
  ]);

  // ---- Header and footer on every page
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const top = 28;
    let tx = L;
    if (logo) {
      try {
        doc.image(logo, L, top, { fit: [120, 44] });
        tx = L + 130;
      } catch {
        tx = L;
      }
    }
    doc.font('B').fontSize(11).fillColor(NAVY).text(company.companyName.toUpperCase(), tx, top, { width: W - (tx - L), lineBreak: false });
    doc.font('R').fontSize(7.5).fillColor(MUTED);
    const line2 = [company.address.replace(/\s*\n\s*/g, ', '), company.phone && `Ph ${company.phone}`].filter(Boolean).join(' · ');
    const line3 = [company.email, company.website, company.gstin && `GSTIN ${company.gstin}`].filter(Boolean).join(' · ');
    if (line2) doc.text(line2, tx, top + 15, { width: W - (tx - L), lineBreak: false, ellipsis: true });
    if (line3) doc.text(line3, tx, top + 25, { width: W - (tx - L), lineBreak: false, ellipsis: true });
    doc.moveTo(L, 84).lineTo(L + W, 84).strokeColor(BLUE).lineWidth(1.2).stroke();
    const fy = doc.page.height - 40;
    doc.moveTo(L, fy - 6).lineTo(L + W, fy - 6).strokeColor(LINE).lineWidth(0.5).stroke();
    doc.font('R').fontSize(7.5).fillColor(MUTED);
    doc.text(`${r.reportNo} · ${ctx.workOrder?.no ?? c!.callNo} · ${ctx.customer?.name ?? ''}`, L, fy, { width: W * 0.7, lineBreak: false, ellipsis: true });
    doc.text(`Page ${i + 1} of ${range.count}`, L, fy, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
  const pdf = await done;
  if (opts.store === false) return pdf;

  // ---- Store as an attachment of the work order (or the visit) and link it
  const module = r.ticketId ? ('Ticket' as const) : ('Call' as const);
  const refId = r.ticketId ?? r.callId;
  const now = new Date();
  const rel = path.posix.join(String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), `${randomUUID()}.pdf`);
  const full = path.join(path.resolve(uploadDir), rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, pdf, { flag: 'wx' });
  const fileName = `Service_Report_${(ctx.workOrder?.no ?? c!.callNo).replace(/[^A-Za-z0-9-]/g, '')}_${r.reportNo}.pdf`;
  const old = r.pdfAttachmentId ? (await db.select().from(attachments).where(eq(attachments.id, r.pdfAttachmentId)).limit(1))[0] : null;
  await db.transaction(async (tx) => {
    const [a] = await tx.insert(attachments).values({ refModule: module, refId, filePath: rel, fileName, fileType: 'Document', mimeType: 'application/pdf', sizeBytes: pdf.length, caption: `Service report ${r.reportNo}${r.revision > 1 ? ` (revision ${r.revision})` : ''}${r.status === 'Verified' ? ' – verified' : ''}`, uploadedBy: r.submittedBy ?? r.createdBy }).returning();
    await tx.update(serviceReports).set({ pdfAttachmentId: a!.id, pdfError: '' }).where(eq(serviceReports.id, reportId));
    if (old) await tx.delete(attachments).where(and(eq(attachments.id, old.id)));
  });
  if (old) await unlink(path.join(path.resolve(uploadDir), old.filePath)).catch(() => undefined);
  return pdf;
}
