/**
 * Reading check-ins straight from Lystloc's own API — NOT WIRED YET.
 *
 * Lystloc's API contract (base URL, sign-in method, endpoint for check-ins, response fields) is not available here,
 * so nothing is guessed. Today check-ins arrive by:
 *  - push: POST /api/integrations/lystloc/events (our format, see README), e.g. from n8n or a small script, or
 *  - ERPNext: the Lystloc → ERPNext Employee Checkin sync that already runs.
 *
 * To finish this adapter, we need from Lystloc:
 *  1. Base URL and how to sign in (API key header? OAuth? token lifetime?)
 *  2. The endpoint that lists check-ins / check-outs for a date range, with paging
 *  3. A sample response: event id, employee id, type (in/out), time with timezone, latitude, longitude, accuracy
 *  4. Rate limits, and whether webhooks are offered (then Lystloc can call our push URL directly)
 * Credentials will live only in server .env (LYSTLOC_API_URL, LYSTLOC_API_KEY), never in the browser.
 */
export type LystlocCheckin = {
  id: string;
  employeeId: string;
  type: 'check_in' | 'check_out';
  time: string; // ISO with offset
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
};

export interface LystlocSource {
  /** Check-ins from `from` to `to` (YYYY-MM-DD, app timezone). */
  fetchCheckins(from: string, to: string): Promise<LystlocCheckin[]>;
}

export const LYSTLOC_DIRECT = {
  available: false,
  missing: [
    'Base URL and sign-in method',
    'Check-in list endpoint with paging',
    'Sample response (event id, employee id, in/out, time, latitude, longitude, accuracy)',
    'Rate limits / webhook support',
  ],
} as const;
