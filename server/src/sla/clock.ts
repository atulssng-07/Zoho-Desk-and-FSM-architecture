/**
 * SLA clock: when is a response / resolution due?
 *
 *  - 24x7 (business hours off): start + hours.
 *  - Business hours: only working time counts. A day counts when it is a
 *    working weekday (business_hours) - or a Saturday when the rule says
 *    "include Saturday" - and is not a holiday. Time before opening moves
 *    to opening; time after closing moves to the next working day.
 *
 * All wall-clock times are in the app timezone (Asia/Kolkata).
 */

export type DayHours = { dayOfWeek: number; isWorking: boolean; startTime: string; endTime: string };
export type Calendar = { days: DayHours[]; holidays: Set<string>; timezone: string };
export type ClockRule = { businessHoursOnly: boolean; includeSaturday: boolean };

const MINUTE = 60_000;

/** Minutes between UTC and the zone's wall clock at this instant (IST = +330). */
function offsetMinutes(at: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / MINUTE);
}

/** Local calendar date (YYYY-MM-DD) and weekday of an instant. */
function localDay(at: Date, timezone: string) {
  const shifted = new Date(at.getTime() + offsetMinutes(at, timezone) * MINUTE);
  const iso = shifted.toISOString().slice(0, 10);
  return { iso, dayOfWeek: shifted.getUTCDay() };
}

/** The instant of a wall-clock time ("HH:MM") on a local date. */
function atLocal(isoDate: string, hhmm: string, timezone: string): Date {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const [hh, mm] = hhmm.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - offsetMinutes(new Date(guess), timezone) * MINUTE;
  return new Date(guess - offsetMinutes(new Date(first), timezone) * MINUTE);
}

const nextDate = (isoDate: string) => new Date(Date.parse(`${isoDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Working window of a local date, or null if the clock does not run that day. */
function windowOf(isoDate: string, dayOfWeek: number, rule: ClockRule, cal: Calendar): [Date, Date] | null {
  if (cal.holidays.has(isoDate)) return null;
  const day = cal.days.find((d) => d.dayOfWeek === dayOfWeek);
  if (!day) return null;
  const counts = day.isWorking || (dayOfWeek === 6 && rule.includeSaturday);
  if (!counts) return null;
  return [atLocal(isoDate, day.startTime, cal.timezone), atLocal(isoDate, day.endTime, cal.timezone)];
}

/** The moment `hours` of SLA time have passed after `start`. */
export function addSlaHours(start: Date, hours: number, rule: ClockRule, cal: Calendar): Date {
  let remaining = Math.round(hours * 60) * MINUTE;
  if (!rule.businessHoursOnly) return new Date(start.getTime() + remaining);

  let cursor = start;
  let { iso, dayOfWeek } = localDay(start, cal.timezone);
  // Two years of days is far more than any SLA; stops a loop if no day ever counts
  for (let i = 0; i < 730; i++) {
    const win = windowOf(iso, dayOfWeek, rule, cal);
    if (win) {
      const [open, close] = win;
      if (cursor < open) cursor = open;
      if (cursor < close) {
        const available = close.getTime() - cursor.getTime();
        if (remaining <= available) return new Date(cursor.getTime() + remaining);
        remaining -= available;
      }
    }
    iso = nextDate(iso);
    dayOfWeek = (dayOfWeek + 1) % 7;
    cursor = atLocal(iso, '00:00', cal.timezone);
  }
  throw new Error('No working days set up in Business Hours, so the SLA due time cannot be worked out.');
}

/** SLA minutes that pass between two moments (office minutes, or all minutes for 24x7). */
export function slaMinutesBetween(from: Date, to: Date, rule: ClockRule, cal: Calendar): number {
  if (to <= from) return 0;
  if (!rule.businessHoursOnly) return Math.floor((to.getTime() - from.getTime()) / MINUTE);

  let total = 0;
  let { iso, dayOfWeek } = localDay(from, cal.timezone);
  for (let i = 0; i < 3700; i++) {
    const dayStart = atLocal(iso, '00:00', cal.timezone);
    if (dayStart >= to) break;
    const win = windowOf(iso, dayOfWeek, rule, cal);
    if (win) {
      const start = Math.max(win[0].getTime(), from.getTime());
      const end = Math.min(win[1].getTime(), to.getTime());
      if (end > start) total += end - start;
    }
    iso = nextDate(iso);
    dayOfWeek = (dayOfWeek + 1) % 7;
  }
  return Math.floor(total / MINUTE);
}
