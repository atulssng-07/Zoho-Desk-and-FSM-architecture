/**
 * npm run lystloc:check — asks Lystloc each API in a few ways and prints Lystloc's answer.
 * The API key is never printed. Paste the output to support (or to us) to see what Lystloc wants.
 */
import { loadConfig } from '../config.js';

const cfg = loadConfig();
const key = cfg.lystloc.apiKey;
const liveKey = cfg.lystloc.liveApiKey;
const custKey = cfg.lystloc.customerApiKey;
const base = cfg.lystloc.base.replace(/\/+$/, '');
if (!key) {
  console.log('LYSTLOC_API_KEY is not set in .env');
  process.exit(1);
}
const today = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timezone }).format(new Date());
const empId = process.argv[2] ?? '';

type Try = { label: string; path: string; body: Record<string, string>; as?: 'json' | 'form' | 'query'; headers?: Record<string, string> };
const tz = 'Asia/Kolkata';
const tries: Try[] = [
  { label: 'checkins/day (works today)', path: 'v1.1/checkins/day', body: { api_key: key, timezone: tz, date: today } },
  { label: 'lt_record', path: 'v1.0/get/lt_record', body: { api_key: liveKey, timezone: tz } },
  { label: 'lt_record + emp_id', path: 'v1.0/get/lt_record', body: { api_key: liveKey, timezone: tz, emp_id: empId } },
  { label: 'lt_record + date', path: 'v1.0/get/lt_record', body: { api_key: liveKey, timezone: tz, date: today } },
  { label: 'lt_record + emp_id + date', path: 'v1.0/get/lt_record', body: { api_key: liveKey, timezone: tz, emp_id: empId, date: today } },
  { label: 'lt_record as v1.1', path: 'v1.1/get/lt_record', body: { api_key: liveKey, timezone: tz } },
  { label: 'lt_record, key in header', path: 'v1.0/get/lt_record', body: { timezone: tz }, headers: { api_key: liveKey, 'x-api-key': liveKey } },
  { label: 'lt_record as query string', path: 'v1.0/get/lt_record', body: { api_key: liveKey, timezone: tz }, as: 'query' },
  { label: 'lt_record as form', path: 'v1.0/get/lt_record', body: { api_key: liveKey, timezone: tz }, as: 'form' },
  { label: 'customer_details', path: 'v1.1/get/customer_details', body: { api_key: custKey, timezone: tz, page: '1' } },
  { label: 'customer_details + date', path: 'v1.1/get/customer_details', body: { api_key: custKey, timezone: tz, date: today, page: '1' } },
  { label: 'customer_details + emp_id', path: 'v1.1/get/customer_details', body: { api_key: custKey, timezone: tz, emp_id: empId, page: '1' } },
  { label: 'customer_details as v1.0', path: 'v1.0/get/customer_details', body: { api_key: custKey, timezone: tz, page: '1' } },
  { label: 'contact_details (v1.0)', path: 'v1.0/get/contact_details', body: { api_key: custKey, timezone: tz, date: today } },
  { label: 'attendance/day (v1.0)', path: 'v1.0/attendance/day', body: { api_key: key, timezone: tz, date: today } },
];

const hide = (t: string) => [key, liveKey, custKey].reduce((x, k) => (k ? x.replaceAll(k, '***') : x), t);
console.log(`Lystloc check · ${base} · ${today}${liveKey !== key ? ' · own live key' : ''}${custKey !== key ? ' · own customer key' : ''}${empId ? ` · emp_id ${empId}` : ' · (add an emp_id: npm run lystloc:check -- 0098)'}\n`);
for (const t of tries) {
  if (t.label.includes('emp_id') && !empId) continue;
  const url = `${base}/${t.path}`;
  try {
    const res =
      t.as === 'query'
        ? await fetch(`${url}?${new URLSearchParams(t.body)}`, { method: 'POST', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
        : t.as === 'form'
          ? await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...t.headers }, body: new URLSearchParams(t.body).toString(), signal: AbortSignal.timeout(20_000) })
          : await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...t.headers }, body: JSON.stringify(t.body), signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    let summary = text.slice(0, 200);
    try {
      const j = JSON.parse(text) as { responseCode?: unknown; responseMessage?: unknown; response?: unknown };
      const n = Array.isArray(j.response) ? ` · ${j.response.length} rows` : '';
      const sample = Array.isArray(j.response) && j.response[0] ? ` · first: ${JSON.stringify(j.response[0]).slice(0, 160)}` : '';
      summary = `code ${String(j.responseCode)} · ${String(j.responseMessage ?? '')}${n}${sample}`;
    } catch {
      /* not JSON: show text */
    }
    console.log(`${/code 1 /.test(summary) ? '✅' : '❌'} ${t.label.padEnd(30)} HTTP ${res.status} · ${hide(summary)}`);
  } catch (err) {
    console.log(`❌ ${t.label.padEnd(30)} ${hide(err instanceof Error ? err.message : String(err))}`);
  }
}
