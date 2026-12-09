/** SLA clock: due times in office hours, Saturdays, holidays, 24x7. */
import { describe, expect, it } from 'vitest';
import { addSlaHours, type Calendar } from '../src/sla/clock.js';

const days = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, isWorking: d >= 1 && d <= 5, startTime: '09:30', endTime: '18:00' }));
const cal = (holidays: string[] = []): Calendar => ({ days, holidays: new Set(holidays), timezone: 'Asia/Kolkata' });
// IST wall time -> instant
const ist = (s: string) => new Date(`${s}:00+05:30`);
const due = (start: string, hours: number, o: { bh?: boolean; sat?: boolean; holidays?: string[] } = {}) =>
  addSlaHours(ist(start), hours, { businessHoursOnly: o.bh ?? true, includeSaturday: o.sat ?? false }, cal(o.holidays));

// 2026-12-07 is a Monday; 12-11 Friday; 12-12 Saturday; 12-13 Sunday
describe('SLA clock', () => {
  it('within the same working day', () => {
    expect(due('2026-12-07T10:00', 4)).toEqual(ist('2026-12-07T14:00'));
  });
  it('carries over to the next morning', () => {
    expect(due('2026-12-07T16:00', 4)).toEqual(ist('2026-12-08T11:30'));
  });
  it('before opening starts at opening; after closing starts next day', () => {
    expect(due('2026-12-07T07:00', 1)).toEqual(ist('2026-12-07T10:30'));
    expect(due('2026-12-07T20:00', 1)).toEqual(ist('2026-12-08T10:30'));
  });
  it('Friday evening skips Saturday and Sunday', () => {
    expect(due('2026-12-11T17:00', 2)).toEqual(ist('2026-12-14T10:30'));
  });
  it('Saturday counts when the rule includes it', () => {
    expect(due('2026-12-11T17:00', 2, { sat: true })).toEqual(ist('2026-12-12T10:30'));
    expect(due('2026-12-12T12:00', 1, { sat: true })).toEqual(ist('2026-12-12T13:00'));
  });
  it('skips holidays', () => {
    expect(due('2026-12-07T16:00', 4, { holidays: ['2026-12-08'] })).toEqual(ist('2026-12-09T11:30'));
  });
  it('a full 8.5-hour day and multi-day resolution', () => {
    expect(due('2026-12-07T09:30', 8.5)).toEqual(ist('2026-12-07T18:00'));
    expect(due('2026-12-07T09:30', 24)).toEqual(ist('2026-12-09T16:30'));
  });
  it('24x7 ignores office hours, weekends and holidays', () => {
    expect(due('2026-12-11T22:00', 4, { bh: false, holidays: ['2026-12-12'] })).toEqual(ist('2026-12-12T02:00'));
  });
  it('fails clearly when no day is a working day', () => {
    const none: Calendar = { days: days.map((d) => ({ ...d, isWorking: false })), holidays: new Set(), timezone: 'Asia/Kolkata' };
    expect(() => addSlaHours(ist('2026-12-07T10:00'), 1, { businessHoursOnly: true, includeSaturday: false }, none)).toThrow(/No working days/);
  });
});

import { slaMinutesBetween } from '../src/sla/clock.js';

describe('SLA minutes between', () => {
  const rule = { businessHoursOnly: true, includeSaturday: false };
  it('counts only office minutes', () => {
    expect(slaMinutesBetween(ist('2026-12-07T10:00'), ist('2026-12-07T12:30'), rule, cal())).toBe(150);
    expect(slaMinutesBetween(ist('2026-12-11T17:00'), ist('2026-12-14T10:30'), rule, cal())).toBe(120);
    expect(slaMinutesBetween(ist('2026-12-07T19:00'), ist('2026-12-08T08:00'), rule, cal())).toBe(0);
  });
  it('24x7 counts every minute; reversed times give 0', () => {
    expect(slaMinutesBetween(ist('2026-12-11T22:00'), ist('2026-12-12T02:00'), { businessHoursOnly: false, includeSaturday: false }, cal())).toBe(240);
    expect(slaMinutesBetween(ist('2026-12-12T02:00'), ist('2026-12-11T22:00'), rule, cal())).toBe(0);
  });
});
