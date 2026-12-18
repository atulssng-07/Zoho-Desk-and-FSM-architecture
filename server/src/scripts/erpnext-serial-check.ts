/**
 * npm run erpnext:serials -- [a real serial number]
 *
 * READ-ONLY check of our ERPNext before building Serial Number & Warranty Verification:
 * which documents hold serial numbers, warranty dates and the Sales Order link, and what the
 * HelpDesk Pro API user may read. Changes nothing in ERPNext. Keys are never printed.
 * Paste the whole output back into the chat.
 */
import { loadConfig } from '../config.js';

const cfg = loadConfig();
const { url, apiKey, apiSecret } = cfg.erpnext;
if (!apiKey || !apiSecret) {
  console.log('ERPNEXT_API_KEY / ERPNEXT_API_SECRET are not set in .env');
  process.exit(1);
}
let serial = (process.argv[2] ?? '').trim();
const hide = (t: string) => t.replaceAll(apiKey, '***').replaceAll(apiSecret, '***');

async function call(path: string): Promise<{ ok: boolean; status: number; data: unknown; error: string }> {
  try {
    const r = await fetch(`${url}${path}`, { headers: { Authorization: `token ${apiKey}:${apiSecret}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    const text = await r.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    const err = r.ok ? '' : `${String(body.exc_type ?? '')} ${String(body.exception ?? body._server_messages ?? text).split('\n').filter(Boolean).at(-1) ?? ''}`.replace(/\s+/g, ' ').trim().slice(0, 220);
    return { ok: r.ok, status: r.status, data: body.data ?? body.message, error: hide(err) };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: (e as Error).message };
  }
}
const q = (o: Record<string, unknown>) => new URLSearchParams(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]))).toString();
const count = async (doctype: string, filters: unknown[] = []) => {
  const r = await call(`/api/method/frappe.client.get_count?${q({ doctype, filters })}`);
  return r.ok ? String(r.data) : `✗ ${r.status} ${r.error}`;
};
const list = (doctype: string, fields: string[], filters: unknown[] = [], limit = 5, parent?: string) => call(`/api/resource/${encodeURIComponent(doctype)}?${q({ fields, filters, limit_page_length: String(limit), order_by: 'modified desc', ...(parent ? { parent } : {}) })}`);
const filled = (doc: Record<string, unknown>) =>
  Object.entries(doc)
    .filter(([k, v]) => v !== null && v !== '' && v !== 0 && !Array.isArray(v) && !['doctype', 'owner', 'modified_by', 'idx', 'docstatus', 'creation', 'modified'].includes(k))
    .map(([k]) => k)
    .join(', ');

console.log(`ERPNext serial number check · ${url}${serial ? ` · serial "${serial}"` : ' · (add a real serial number: npm run erpnext:serials -- ABC123)'}\n`);

const v = await call('/api/method/frappe.utils.change_log.get_versions');
console.log('1. Versions:', v.ok ? Object.entries(v.data as Record<string, { version: string }>).map(([k, x]) => `${k} ${x.version}`).join(', ') : `✗ ${v.status} ${v.error}`);

console.log('\n2. How many records the API user can see');
for (const [d, f] of [
  ['Item', [['has_serial_no', '=', 1]]],
  ['Serial No', []],
  ['Serial and Batch Bundle', []],
  ['Sales Order', [['docstatus', '=', 1]]],
  ['Delivery Note', [['docstatus', '=', 1]]],
  ['Sales Invoice', [['docstatus', '=', 1]]],
  ['Purchase Receipt', [['docstatus', '=', 1]]],
  ['Installation Note', []],
  ['Warranty Claim', []],
  ['Maintenance Schedule', []],
  ['Maintenance Visit', []],
] as [string, unknown[]][])
  console.log(`   ${d}${d === 'Item' ? ' (has serial no)' : ''}: ${await count(d, f)}`);

console.log('\n3. Custom fields about serial numbers / warranty (any DocType)');
const cf = await list('Custom Field', ['dt', 'fieldname', 'label', 'fieldtype', 'options'], [['fieldname', 'like', '%serial%']], 50);
const cw = await list('Custom Field', ['dt', 'fieldname', 'label', 'fieldtype', 'options'], [['fieldname', 'like', '%warrant%']], 50);
for (const r of [cf, cw]) {
  if (!r.ok) console.log(`   ✗ ${r.status} ${r.error} (the API user may not read Custom Field; that is fine)`);
  else for (const x of r.data as Record<string, string>[]) console.log(`   ${x.dt} · ${x.fieldname} (${x.label}, ${x.fieldtype}${x.options ? ` → ${x.options}` : ''})`);
}
if (cf.ok && cw.ok && !(cf.data as unknown[]).length && !(cw.data as unknown[]).length) console.log('   none');

console.log('\n4. A recent Serial No: which fields are filled');
const sn = await list('Serial No', ['name'], [], 1);
if (!sn.ok) console.log(`   ✗ ${sn.status} ${sn.error}`);
else if (!(sn.data as unknown[]).length) console.log('   No Serial No records.');
else {
  const d = await call(`/api/resource/Serial%20No/${encodeURIComponent((sn.data as { name: string }[])[0]!.name)}`);
  console.log(`   ${d.ok ? filled(d.data as Record<string, unknown>) : `✗ ${d.status} ${d.error}`}`);
}

console.log('\n5. A recent submitted Sales Order: item fields that are filled (looking for serial / warranty)');
const so = await list('Sales Order', ['name'], [['docstatus', '=', 1]], 1);
if (so.ok && (so.data as unknown[]).length) {
  const d = await call(`/api/resource/Sales%20Order/${encodeURIComponent((so.data as { name: string }[])[0]!.name)}`);
  if (d.ok) {
    const doc = d.data as Record<string, unknown>;
    console.log(`   Sales Order: ${filled(doc)}`);
    const it = (doc.items as Record<string, unknown>[] | undefined)?.[0];
    if (it) console.log(`   Sales Order Item: ${filled(it)}`);
  } else console.log(`   ✗ ${d.status} ${d.error}`);
} else console.log(`   ${so.ok ? 'No submitted Sales Order.' : `✗ ${so.status} ${so.error}`}`);

// A real serial number from the latest submitted Delivery Note bundle, when none was given
console.log('\n6. Latest Delivery Note with serial numbers');
const dnb = await list('Serial and Batch Bundle', ['name', 'voucher_no', 'item_code'], [['voucher_type', '=', 'Delivery Note'], ['docstatus', '=', 1]], 1);
if (!dnb.ok) console.log(`   ✗ ${dnb.status} ${dnb.error}`);
else if (!(dnb.data as unknown[]).length) console.log('   No submitted Delivery Note bundle.');
else {
  const b = (dnb.data as Record<string, string>[])[0]!;
  const doc = await call(`/api/resource/Serial%20and%20Batch%20Bundle/${encodeURIComponent(b.name!)}`);
  const first = doc.ok ? ((doc.data as { entries?: { serial_no?: string }[] }).entries ?? []).map((e) => e.serial_no).filter(Boolean) : [];
  console.log(`   ${b.voucher_no} · item ${b.item_code} · bundle ${b.name} · serials: ${first.slice(0, 5).join(', ') || (doc.ok ? 'none' : `✗ ${doc.status} ${doc.error}`)}`);
  if (!serial && first[0]) {
    serial = first[0];
    console.log(`   Using "${serial}" for the next check.`);
  }
}

if (serial) {
  console.log(`\n7. Where "${serial}" appears (the way HelpDesk Pro searches)`);
  const tries: [string, string, string[], unknown[], string?][] = [
    ['Serial No (exact)', 'Serial No', ['name', 'item_code', 'status', 'customer', 'warranty_expiry_date', 'amc_expiry_date', 'warranty_period'], [['name', '=', serial]]],
    ['Bundle rows (Serial and Batch Entry)', 'Serial and Batch Entry', ['parent', 'serial_no'], [['serial_no', '=', serial]], 'Serial and Batch Bundle'],
    ['Delivery Note rows (serial no text)', 'Delivery Note Item', ['parent', 'item_code', 'against_sales_order'], [['serial_no', 'like', `%${serial}%`]], 'Delivery Note'],
    ['Sales Invoice rows (serial no text)', 'Sales Invoice Item', ['parent', 'item_code', 'sales_order'], [['serial_no', 'like', `%${serial}%`]], 'Sales Invoice'],
    ['Warranty Claim', 'Warranty Claim', ['name', 'customer', 'complaint_date', 'status', 'warranty_amc_status'], [['serial_no', '=', serial]]],
  ];
  for (const [label, d, f, filt, parent] of tries) {
    const r = await list(d, f, filt, 10, parent);
    console.log(`   ${label}: ${r.ok ? ((r.data as unknown[]).length ? JSON.stringify(r.data) : 'not found') : `✗ ${r.status} ${r.error}`}`);
    if (label.startsWith('Bundle') && r.ok) {
      for (const p of new Set((r.data as { parent: string }[]).map((x) => x.parent))) {
        const bd = await call(`/api/resource/Serial%20and%20Batch%20Bundle/${encodeURIComponent(p)}`);
        const x = bd.data as Record<string, unknown> | null;
        console.log(`      ${p}: ${bd.ok && x ? `${x.voucher_type} ${x.voucher_no} · ${x.type_of_transaction} · ${String(x.posting_datetime ?? x.posting_date ?? '').slice(0, 10)} · docstatus ${x.docstatus}${x.is_cancelled ? ' · cancelled' : ''}` : `✗ ${bd.status} ${bd.error}`}`);
        if (bd.ok && x?.voucher_type === 'Delivery Note') {
          const dn = await call(`/api/resource/Delivery%20Note/${encodeURIComponent(String(x.voucher_no))}`);
          const dd = dn.data as { customer?: string; posting_date?: string; is_return?: number; items?: Record<string, unknown>[] } | null;
          const row = dd?.items?.find((i) => i.name === x.voucher_detail_no || i.serial_and_batch_bundle === p);
          console.log(`      → Delivery Note ${x.voucher_no}: ${dn.ok && dd ? `customer ${dd.customer} · ${dd.posting_date}${dd.is_return ? ' · RETURN' : ''} · against Sales Order: ${row?.against_sales_order || '(none on the row)'}` : `✗ ${dn.status} ${dn.error}`}`);
        }
      }
    }
  }
  const it = await call(`/api/resource/Item?${q({ fields: ['name', 'item_name', 'warranty_period', 'has_serial_no'], filters: [['has_serial_no', '=', 1]], limit_page_length: '5' })}`);
  console.log(`\n8. Items with serial numbers (warranty period, days): ${it.ok ? (it.data as Record<string, unknown>[]).map((x) => `${x.name} = ${x.warranty_period || 'not set'}`).join(' · ') : `✗ ${it.status} ${it.error}`}`);
}
console.log('\nDone. Nothing was changed in ERPNext.');
