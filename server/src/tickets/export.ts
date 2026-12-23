/** Work Orders → Excel (.xlsx), same filters and sort as the list (or the selected rows). */
import ExcelJS from 'exceljs';
import type { listTickets } from './tickets.service.js';

type Items = Awaited<ReturnType<typeof listTickets>>['items'];

export async function ticketsWorkbook(items: Items, o: { company: string; by: string; filters: string; timezone: string; hideCharge?: boolean }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = o.company;
  wb.created = new Date();
  const ws = wb.addWorksheet('Work Orders', { views: [{ state: 'frozen', ySplit: 4 }] });
  const fmt = (d: Date | string | null) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: o.timezone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const cols: { header: string; key: string; width: number; num?: boolean }[] = [
    { header: 'Work Order', key: 'ticketNo', width: 16 },
    { header: 'Logged', key: 'createdAt', width: 19 },
    { header: 'Customer', key: 'customerName', width: 28 },
    { header: 'Site', key: 'siteName', width: 22 },
    { header: 'City', key: 'siteCity', width: 14 },
    { header: 'Contact', key: 'contactName', width: 20 },
    { header: 'Mobile', key: 'contactMobile', width: 14 },
    { header: 'Subject', key: 'subject', width: 36 },
    { header: 'Project', key: 'projectName', width: 26 },
    { header: 'Project ID', key: 'projectId', width: 14 },
    { header: 'Category', key: 'categoryName', width: 18 },
    { header: 'Priority', key: 'priority', width: 9 },
    { header: 'Coverage', key: 'coverage', width: 12 },
    { header: 'Charge type', key: 'chargeType', width: 16 },
    { header: 'Service charge (₹)', key: 'serviceCharge', width: 16, num: true },
    { header: 'Engineers', key: 'engineers', width: 24 },
    { header: 'Visit date', key: 'scheduledDate', width: 12 },
    { header: 'Status', key: 'status', width: 16 },
    { header: 'SLA', key: 'slaStatus', width: 11 },
    { header: 'Agent', key: 'agentName', width: 18 },
    { header: 'Last updated', key: 'updatedAt', width: 19 },
  ].filter((c) => !(o.hideCharge && c.key === 'serviceCharge')); // permission level: not for this user
  ws.columns = cols.map((c) => ({ key: c.key, width: c.width }));
  ws.mergeCells(1, 1, 1, cols.length);
  ws.getCell(1, 1).value = `${o.company} — Work Orders`;
  ws.getCell(1, 1).font = { bold: true, size: 14 };
  ws.mergeCells(2, 1, 2, cols.length);
  ws.getCell(2, 1).value = `${items.length} work order${items.length === 1 ? '' : 's'} · exported ${fmt(new Date())} by ${o.by}${o.filters ? ` · ${o.filters}` : ''}`;
  ws.getCell(2, 1).font = { color: { argb: 'FF616E7C' } };
  const head = ws.getRow(4);
  cols.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14213D' } };
    cell.alignment = { vertical: 'middle', horizontal: c.num ? 'right' : 'left' };
  });
  head.height = 20;
  for (const it of items) {
    const row = ws.addRow({
      ...it,
      createdAt: fmt(it.createdAt),
      updatedAt: fmt(it.updatedAt),
      serviceCharge: it.serviceCharge ?? null,
      engineers: it.engineers ?? '',
      projectName: it.projectName ?? '',
      projectId: it.projectId ?? '',
      agentName: it.agentName ?? '',
      contactName: it.contactName ?? '',
      contactMobile: it.contactMobile ?? '',
      scheduledDate: it.scheduledDate ?? '',
    });
    if (!o.hideCharge) row.getCell('serviceCharge').numFmt = '₹#,##,##0.00';
  }
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: cols.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
