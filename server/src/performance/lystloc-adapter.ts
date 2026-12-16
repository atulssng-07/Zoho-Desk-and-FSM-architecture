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
export type LystlocSettings = { url: string; apiKey: string; timezone: string };
export type LystlocFetch = typeof fetch;
type Fetch = LystlocFetch;
type Body = { responseCode?: unknown; responseMessage?: unknown; response?: unknown };

export type LystlocRaw = { emp_id?: unknown; name?: unknown; logins?: { checkins?: Record<string, unknown>[] }[] };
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

/** All site-visit check-ins / check-outs for one day. */
export async function fetchLystlocDay(s: LystlocSettings, day: string, fetchImpl: Fetch = fetch): Promise<{ rows: LystlocCheckin[]; employees: number; format: string }> {
  if (!s.apiKey) throw new LystlocError('Lystloc API key is not set. Add LYSTLOC_API_KEY to .env and restart.');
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
    const key = `${t.fmt}/${t.tz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const payload = { api_key: s.apiKey.trim(), timezone: t.tz, date: day };
    let res: Response;
    try {
      res =
        t.fmt === 'json'
          ? await fetchImpl(s.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000) })
          : await fetchImpl(s.url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(payload).toString(), signal: AbortSignal.timeout(30_000) });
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
      problems.push(`${key}: ${String(body?.responseMessage ?? `HTTP ${res.status}`)}`.slice(0, 160));
      continue;
    }
    workingFormat = t;
    const list = Array.isArray(body!.response) ? (body!.response as LystlocRaw[]) : [];
    return { rows: parse(list, day), employees: list.length, format: key };
  }
  // Never echo the key back
  throw new LystlocError(`Lystloc did not accept the request for ${day}: ${problems.join(' | ').replaceAll(s.apiKey, '***')}`);
}

const TIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/;
const coord = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
};

/** Site visits only (logins[].checkins[]), one row per in and per out. */
export function parse(list: LystlocRaw[], day: string): LystlocCheckin[] {
  const out: LystlocCheckin[] = [];
  for (const emp of list) {
    const employeeId = String(emp.emp_id ?? '').trim();
    if (!employeeId) continue;
    for (const login of emp.logins ?? []) {
      for (const v of login.checkins ?? []) {
        for (const side of ['in', 'out'] as const) {
          const m = String(v[`${side}_time`] ?? '').match(TIME_RE);
          if (!m) continue; // not checked out yet, or no time
          const lat = coord(v[`${side}_latitude`]);
          const lng = coord(v[`${side}_longitude`]);
          const gps = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
          const time = m[2]!.length === 5 ? `${m[2]}:00` : m[2]!;
          out.push({
            externalId: `site|${employeeId}|${side}|${m[1]} ${time}`.slice(0, 140),
            employeeId,
            type: side === 'in' ? 'check_in' : 'check_out',
            day: m[1] ?? day,
            time,
            latitude: gps ? lat : null,
            longitude: gps ? lng : null,
            raw: { emp_id: employeeId, name: emp.name ?? '', ...v },
          });
        }
      }
    }
  }
  return out;
}
