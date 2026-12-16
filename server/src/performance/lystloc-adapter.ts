/**
 * Lystloc's own API → check-ins, as used by the working Lystloc → ERPNext server script:
 *
 *   POST https://api.lystloc.com/v1.1/checkins/day   { api_key, timezone: "Asia/Kolkata", date: "YYYY-MM-DD" }
 *   → { responseCode: 1, responseMessage, response: [ { emp_id, name, logins: [
 *         { in_time, out_time, in_latitude, in_longitude, out_latitude, out_longitude,      ← day login (attendance)
 *           checkins: [ { in_time, out_time, in_latitude, in_longitude, out_latitude, out_longitude } ] } ← site visits
 *       ] } ] }
 *   Times are "YYYY-MM-DD HH:MM:SS" in the timezone sent. Lystloc's docs do not say JSON or form data,
 *   so (like the ERPNext script) JSON is tried first, then form data, and both timezone spellings.
 *
 * Only SITE VISITS (logins[].checkins[]) are used to verify visits. The day login is attendance:
 * using it would flag every visit with the office location.
 * Lystloc gives no event id, so one is made from employee + in/out + time (same visit again = same id).
 * The API key stays in server .env (LYSTLOC_API_KEY); it is never sent to the browser.
 */
export type LystlocSettings = { base: string; apiKey: string; timezone: string };
export type LystlocFetch = typeof fetch;
type Fetch = LystlocFetch;
type Body = { responseCode?: unknown; responseMessage?: unknown; response?: unknown; meta?: unknown };

export type LystlocRaw = {
  attendance?: unknown;
  emp_id?: unknown;
  name?: unknown;
  logins?: (Record<string, unknown> & { checkins?: Record<string, unknown>[] })[];
};
export type LystlocCheckin = {
  externalId: string;
  employeeId: string;
  type: 'check_in' | 'check_out';
  day: string; // YYYY-MM-DD in the Lystloc timezone
  time: string; // HH:MM:SS
  latitude: number | null;
  longitude: number | null;
  raw: Record<string, unknown>;
};

export class LystlocError extends Error {}

let workingFormat: { fmt: 'json' | 'form'; tz: string } | null = null; // remembered once Lystloc accepts one

/**
 * One Lystloc call. Lystloc's docs list every endpoint as POST with api_key (+ timezone) but do not say
 * JSON or form data, so JSON is tried first, then form data, and both "Asia/Kolkata" spellings.
 */
export async function lystlocPost(
  s: LystlocSettings,
  path: string,
  params: Record<string, string>,
  fetchImpl: Fetch = fetch,
  opts: { noTimezone?: boolean } = {},
): Promise<{ response: unknown; meta: unknown; format: string }> {
  if (!s.apiKey) throw new LystlocError('Lystloc API key is not set. Add LYSTLOC_API_KEY to .env and restart.');
  const url = `${s.base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  const lower = s.timezone.replace(/\/(\w)/, (_m, c: string) => `/${c.toLowerCase()}`); // "Asia/kolkata" spelling
  const tries: { fmt: 'json' | 'form'; tz: string }[] = [
    ...(workingFormat ? [workingFormat] : []),
    { fmt: 'json', tz: s.timezone },
    { fmt: 'json', tz: lower },
    { fmt: 'form', tz: lower },
    { fmt: 'form', tz: s.timezone },
  ];
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const t of tries) {
    const key = opts.noTimezone ? `${t.fmt}/no timezone` : `${t.fmt}/${t.tz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const payload: Record<string, string> = { api_key: s.apiKey.trim(), ...(opts.noTimezone ? {} : { timezone: t.tz }), ...params };
    let res: Response;
    try {
      res =
        t.fmt === 'json'
          ? await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000) })
          : await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(payload).toString(), signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      problems.push(`${key}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160));
      continue;
    }
    let body: Body | null;
    try {
      body = (await res.json()) as Body | null;
    } catch {
      problems.push(`${key}: HTTP ${res.status}, not JSON`);
      continue;
    }
    if (Number(body?.responseCode) !== 1) {
      const m = String(body?.responseMessage ?? `HTTP ${res.status}`);
      // "No records" is an answer, not a format problem
      if (/no (record|data|customer|contact)|not found/i.test(m) && res.ok) {
        workingFormat = t;
        return { response: [], meta: null, format: key };
      }
      problems.push(`${key}: ${m}`.slice(0, 160));
      if (/invalid input/i.test(m) && !opts.noTimezone) workingFormat = t; // JSON was read; the fields were refused
      continue;
    }
    if (!opts.noTimezone) workingFormat = t;
    return { response: body!.response ?? [], meta: body!.meta ?? null, format: key };
  }
  // Never echo the key back
  throw new LystlocError(`Lystloc did not accept ${path}: ${problems.join(' | ').replaceAll(s.apiKey, '***')}`);
}

/** Whole day from v1.1/checkins/day: day logins (attendance) with their site visits. */
export async function fetchLystlocDayRaw(s: LystlocSettings, day: string, fetchImpl: Fetch = fetch) {
  const r = await lystlocPost(s, 'v1.1/checkins/day', { date: day }, fetchImpl);
  const list = Array.isArray(r.response) ? (r.response as LystlocRaw[]) : [];
  return { list, format: r.format };
}

/** All site-visit check-ins / check-outs for one day. */
export async function fetchLystlocDay(s: LystlocSettings, day: string, fetchImpl: Fetch = fetch): Promise<{ rows: LystlocCheckin[]; employees: number; format: string; list: LystlocRaw[] }> {
  const { list, format } = await fetchLystlocDayRaw(s, day, fetchImpl);
  return { rows: parse(list, day), employees: list.length, format, list };
}

const liveVariant: { all?: number; one?: number } = {}; // which request shape Lystloc accepted

export type LiveRecord = { empId: string; name: string; latitude: number | null; longitude: number | null; lastSeenAt: Date | null; shortAddress: string; longAddress: string };

/** v1.0/get/lt_record: every employee's last known position. */
export async function fetchLiveTracking(s: LystlocSettings, fetchImpl: Fetch = fetch, empId?: string): Promise<LiveRecord[]> {
  // The docs call emp_id and timezone optional but mark them required: try each way, keep the one that works
  const variants: { label: string; params: Record<string, string>; noTimezone?: boolean }[] = empId
    ? [
        { label: `emp_id ${empId}`, params: { emp_id: empId } },
        { label: `emp_id ${empId}, no timezone`, params: { emp_id: empId }, noTimezone: true },
      ]
    : [
        { label: 'emp_id blank', params: { emp_id: '' } },
        { label: 'no emp_id', params: {} },
        { label: 'emp_id blank, no timezone', params: { emp_id: '' }, noTimezone: true },
        { label: 'no emp_id, no timezone', params: {}, noTimezone: true },
      ];
  const key = empId ? 'one' : 'all';
  const order = liveVariant[key] !== undefined ? [variants[liveVariant[key]!]!, ...variants.filter((_v, i) => i !== liveVariant[key])] : variants;
  const problems: string[] = [];
  let r: Awaited<ReturnType<typeof lystlocPost>> | null = null;
  for (const v of order) {
    try {
      r = await lystlocPost(s, 'v1.0/get/lt_record', v.params, fetchImpl, { noTimezone: v.noTimezone });
      liveVariant[key] = variants.indexOf(v);
      break;
    } catch (err) {
      if (!(err instanceof LystlocError)) throw err;
      const body = err.message.replace(/^Lystloc did not accept [^:]+: /, '');
      const msgs = [...new Set(body.split(' | ').map((x) => x.slice(x.lastIndexOf(': ') + 2).trim()))];
      problems.push(`${v.label} → ${msgs.join(' / ') || err.message}`);
      if (/api key/i.test(err.message)) break; // a key problem will not change with other fields
    }
  }
  if (!r) throw new LystlocError(`Lystloc refused live tracking (v1.0/get/lt_record): ${problems.join('; ')}`);
  const list = Array.isArray(r.response) ? (r.response as Record<string, unknown>[]) : r.response && typeof r.response === 'object' ? [r.response as Record<string, unknown>] : [];
  return list
    .map((x) => {
      const lat = coord(x.latitude);
      const lng = coord(x.longitude);
      const ok = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      return {
        empId: String(x.emp_id ?? '').trim(),
        name: String(x.name ?? '').trim(),
        latitude: ok ? lat : null,
        longitude: ok ? lng : null,
        lastSeenAt: utcTime(x.last_seen_utc),
        shortAddress: String(x.short_address ?? '').slice(0, 300),
        longAddress: String(x.long_address ?? '').slice(0, 1000),
      };
    })
    .filter((x) => x.empId);
}

/** "2026-12-16 04:30:00" (UTC, as Lystloc names it), ISO, or epoch seconds/ms. */
export function utcTime(v: unknown): Date | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || /^\d{10,13}$/.test(String(v))) {
    const n = Number(v);
    const d = new Date(n < 1e12 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const t = String(v).trim();
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(t) ? t.replace(' ', 'T') : `${t.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type LystlocCustomer = { customerId: string; customerCode: string; customerName: string; address: string; latitude: number | null; longitude: number | null; addedOn: string; contactsCount: number; empId: string; empName: string };

/** v1.1/get/customer_details: customers added by each employee (all pages, at most 100). */
export async function fetchCustomers(s: LystlocSettings, fetchImpl: Fetch = fetch): Promise<{ customers: LystlocCustomer[]; pages: number }> {
  const out = new Map<string, LystlocCustomer>();
  let page = 1;
  let pages = 1;
  do {
    const r = await lystlocPost(s, 'v1.1/get/customer_details', { emp_id: '', date: '', page: String(page) }, fetchImpl);
    const list = Array.isArray(r.response) ? (r.response as Record<string, unknown>[]) : [];
    for (const emp of list) {
      const details = Array.isArray(emp.customer_details) ? (emp.customer_details as Record<string, unknown>[]) : [];
      for (const c of details) {
        const id = String(c.customer_id ?? '').trim();
        if (!id) continue;
        const lat = coord(c.latitude);
        const lng = coord(c.longitude);
        const ok = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
        out.set(id, {
          customerId: id.slice(0, 60),
          customerCode: String(c.customer_code ?? '').slice(0, 60),
          customerName: String(c.customer_name ?? '').trim().slice(0, 200) || `Customer ${id}`,
          address: String(c.customer_address ?? '').slice(0, 1000),
          latitude: ok ? lat : null,
          longitude: ok ? lng : null,
          addedOn: String(c.date ?? '').slice(0, 30),
          contactsCount: Number(c.no_of_contacts) || 0,
          empId: String(emp.emp_id ?? '').slice(0, 140),
          empName: String(emp.name ?? '').slice(0, 140),
        });
      }
    }
    const meta = (r.meta ?? {}) as Record<string, unknown>;
    pages = Math.min(Number(meta.total_pages) || 1, 100);
    page += 1;
  } while (page <= pages);
  return { customers: [...out.values()], pages };
}

export type LystlocContact = { date: string; name: string; phone: string; email: string; address: string; website: string; cardImage: string };

/** v1.1/get/customer_contact_details: contacts of one customer (all pages, at most 20). */
export async function fetchCustomerContacts(s: LystlocSettings, customerId: string, fetchImpl: Fetch = fetch): Promise<LystlocContact[]> {
  const out: LystlocContact[] = [];
  let page = 1;
  let pages = 1;
  do {
    const r = await lystlocPost(s, 'v1.1/get/customer_contact_details', { customer_id: customerId, page: String(page) }, fetchImpl);
    const list = Array.isArray(r.response) ? (r.response as Record<string, unknown>[]) : [];
    for (const c of list) {
      out.push({
        date: String(c.date ?? '').slice(0, 30),
        name: String(c.contact_name ?? '').slice(0, 200),
        phone: String(c.contact_phone ?? '').slice(0, 40),
        email: String(c.contact_email ?? '').slice(0, 200),
        address: String(c.contact_address ?? '').slice(0, 1000),
        website: String(c.contact_website ?? '').slice(0, 300),
        cardImage: /^https?:\/\//.test(String(c.business_card_img ?? '')) ? String(c.business_card_img).slice(0, 500) : '',
      });
    }
    const meta = (r.meta ?? {}) as Record<string, unknown>;
    pages = Math.min(Number(meta.total_pages) || 1, 20);
    page += 1;
  } while (page <= pages);
  return out;
}

const coord = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
};

/** Site visits only (logins[].checkins[]), one row per in and per out. */
/**
 * A Lystloc time as local day + HH:MM:SS. Documented as "YYYY-MM-DD HH:MM:SS"; also accepts
 * "DD-MM-YYYY HH:MM", "DD/MM/YYYY", AM/PM, a time alone (= that day) and epoch seconds/ms.
 */
export function lyLocal(v: unknown, day: string): { day: string; time: string } | null {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  if (!t || t === '0' || /^0000-00-00/.test(t) || /^(null|none|-|na)$/i.test(t)) return null;
  const hms = (h: string, m: string, sec: string | undefined, ap: string | undefined) => {
    let hh = Number(h);
    if (ap) {
      const pm = /p/i.test(ap);
      if (hh === 12) hh = pm ? 12 : 0;
      else if (pm) hh += 12;
    }
    if (hh > 23 || Number(m) > 59 || Number(sec ?? 0) > 59) return null;
    return `${String(hh).padStart(2, '0')}:${m}:${(sec ?? '00').padStart(2, '0')}`;
  };
  const T = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp][Mm])?`;
  let m = t.match(new RegExp(String.raw`^(\d{4})-(\d{2})-(\d{2})(?:[ T]${T})?`));
  if (m) {
    const time = m[4] ? hms(m[4], m[5]!, m[6], m[7]) : null;
    return time ? { day: `${m[1]}-${m[2]}-${m[3]}`, time } : null;
  }
  m = t.match(new RegExp(String.raw`^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})[ T,]+${T}`));
  if (m) {
    const time = hms(m[4]!, m[5]!, m[6], m[7]);
    return time ? { day: `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`, time } : null;
  }
  m = t.match(new RegExp(String.raw`^${T}$`));
  if (m) {
    const time = hms(m[1]!, m[2]!, m[3], m[4]);
    return time ? { day, time } : null;
  }
  return null;
}

/** Site visits of one employee: nested in each login (documented example) or at the employee level. */
export function visitsOf(emp: LystlocRaw): Record<string, unknown>[] {
  const nested = (emp.logins ?? []).flatMap((l) => (Array.isArray(l.checkins) ? l.checkins : []));
  const top = Array.isArray((emp as Record<string, unknown>).checkins) ? ((emp as Record<string, unknown>).checkins as Record<string, unknown>[]) : [];
  const seen = new Set<string>();
  return [...nested, ...top].filter((c) => {
    const k = `${String(c.in_time ?? '')}|${String(c.out_time ?? '')}|${String(c.in_latitude ?? '')}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Site visits only (logins[].checkins[] or checkins[]), one row per in and per out. */
export function parse(list: LystlocRaw[], day: string): LystlocCheckin[] {
  const out: LystlocCheckin[] = [];
  for (const emp of list) {
    const employeeId = String(emp.emp_id ?? '').trim();
    if (!employeeId) continue;
    for (const v of visitsOf(emp)) {
      for (const side of ['in', 'out'] as const) {
        const lt = lyLocal(v[`${side}_time`], day);
        if (!lt) continue; // not checked out yet, or no time
        const lat = coord(v[`${side}_latitude`]);
        const lng = coord(v[`${side}_longitude`]);
        const gps = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
        out.push({
          externalId: `site|${employeeId}|${side}|${lt.day} ${lt.time}`.slice(0, 140),
          employeeId,
          type: side === 'in' ? 'check_in' : 'check_out',
          day: lt.day,
          time: lt.time,
          latitude: gps ? lat : null,
          longitude: gps ? lng : null,
          raw: { emp_id: employeeId, name: emp.name ?? '', ...v },
        });
      }
    }
  }
  return out;
}
