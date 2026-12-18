/** Printed PDF that can go with an email ("Attach Document Print"). */
import PDFDocument from 'pdfkit';
import { and, asc, desc, eq, isNull, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { amcContracts, contacts, customers, sites, tickets } from '../db/schema.js';

const NAVY = '#14213d';
const MUTED = '#5b6575';
const LINE = '#d5dbe3';
const d = (v: string | Date | null) => (v ? new Date(typeof v === 'string' ? `${v.slice(0, 10)}T00:00:00` : v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

/** Customer Summary: contacts, sites, AMC contracts and open tickets. */
export async function customerSummaryPdf(db: Db, customerId: number, opts: { contractValue?: boolean } = {}): Promise<Buffer> {
  const [c] = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
  const people = await db.select().from(contacts).where(and(eq(contacts.customerId, customerId), isNull(contacts.deletedAt))).orderBy(desc(contacts.isPrimary), asc(contacts.contactName));
  const places = await db.select().from(sites).where(and(eq(sites.customerId, customerId), isNull(sites.deletedAt))).orderBy(asc(sites.siteName));
  const amcs = await db.select().from(amcContracts).where(and(eq(amcContracts.customerId, customerId), isNull(amcContracts.deletedAt), sql`${amcContracts.endDate} >= current_date - 90`)).orderBy(desc(amcContracts.endDate));
  const open = await db
    .select({ no: tickets.ticketNo, subject: tickets.subject, status: tickets.status, priority: tickets.priority, createdAt: tickets.createdAt })
    .from(tickets)
    .where(and(eq(tickets.customerId, customerId), isNull(tickets.deletedAt), notInArray(tickets.status, ['Resolved', 'Closed', 'Cancelled'])))
    .orderBy(desc(tickets.createdAt))
    .limit(30);

  const doc = new PDFDocument({ size: 'A4', margin: 42, info: { Title: `${c?.customerName ?? 'Customer'} – Summary`, Author: 'Dreamzcraft Infomatics' } });
  const chunks: Buffer[] = [];
  doc.on('data', (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const W = doc.page.width - 84;

  // Header
  doc.rect(0, 0, doc.page.width, 64).fill(NAVY);
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(16).text('Dreamzcraft Infomatics Pvt. Ltd.', 42, 18);
  doc.font('Helvetica').fontSize(9).text('Customer Summary', 42, 40);
  doc.text(d(new Date()), 42, 40, { width: W, align: 'right' });
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(18).text(c?.customerName ?? '', 42, 84);
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  const facts = [c?.customerGroup, c?.gstin ? `GSTIN ${c.gstin}` : '', c?.status].filter(Boolean).join('  ·  ');
  if (facts) doc.text(facts);
  if (c?.billingAddress) doc.text(c.billingAddress, { width: W });
  doc.moveDown(0.8);

  const section = (title: string) => {
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.moveDown(0.4).fillColor(NAVY).font('Helvetica-Bold').fontSize(12).text(title, 42);
    doc.moveTo(42, doc.y + 2).lineTo(42 + W, doc.y + 2).strokeColor(LINE).stroke();
    doc.moveDown(0.5);
  };
  const table = (cols: { h: string; w: number }[], rows: string[][]) => {
    const draw = (cells: string[], bold: boolean) => {
      if (doc.y > doc.page.height - 60) doc.addPage();
      const y = doc.y;
      let x = 42;
      let h = 0;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(bold ? MUTED : '#1c2433');
      cells.forEach((t, n) => {
        const w = cols[n]!.w * W;
        doc.text(t, x, y, { width: w - 6 });
        h = Math.max(h, doc.y - y);
        x += w;
      });
      doc.y = y + h + 4;
      doc.moveTo(42, doc.y - 2).lineTo(42 + W, doc.y - 2).strokeColor('#eef1f5').stroke();
    };
    draw(cols.map((c) => c.h.toUpperCase()), true);
    if (!rows.length) {
      doc.font('Helvetica-Oblique').fontSize(9).fillColor(MUTED).text('None', 42);
      return;
    }
    rows.forEach((r) => draw(r, false));
  };

  section('Contacts');
  table(
    [{ h: 'Name', w: 0.28 }, { h: 'Designation', w: 0.22 }, { h: 'Mobile', w: 0.18 }, { h: 'Email', w: 0.32 }],
    people.map((p) => [`${p.contactName}${p.isPrimary ? ' (primary)' : ''}`, p.designation, p.mobile, p.email]),
  );
  section('Sites');
  table(
    [{ h: 'Code', w: 0.13 }, { h: 'Site', w: 0.27 }, { h: 'Address', w: 0.45 }, { h: 'City', w: 0.15 }],
    places.map((s) => [s.siteCode, s.siteName, [s.address, s.pincode].filter(Boolean).join(' – '), s.city]),
  );
  section('AMC contracts');
  table(
    [{ h: 'Contract', w: 0.17 }, { h: 'Type', w: 0.18 }, { h: 'Period', w: 0.27 }, { h: 'Covers', w: 0.26 }, { h: 'Value (Rs)', w: 0.12 }],
    // Contract value only when the sender may see it (permission level)
    amcs.map((a) => [a.contractNo, a.contractType, `${d(a.startDate)} – ${d(a.endDate)}`, a.categories.join(', '), opts.contractValue === false ? '—' : Number(a.contractValue ?? 0).toLocaleString('en-IN')]),
  );
  section('Open work orders');
  table(
    [{ h: 'Ticket', w: 0.18 }, { h: 'Subject', w: 0.40 }, { h: 'Status', w: 0.18 }, { h: 'Priority', w: 0.12 }, { h: 'Logged', w: 0.12 }],
    open.map((t) => [t.no, t.subject, t.status, t.priority, d(t.createdAt)]),
  );

  doc.moveDown(1.5).font('Helvetica').fontSize(8).fillColor(MUTED).text('Dreamzcraft Infomatics Pvt. Ltd. · Manjushree Tower, Ballupur Chowk, Dehradun · www.dreamzcraft.com', 42, doc.y, { width: W, align: 'center' });
  doc.end();
  return done;
}
