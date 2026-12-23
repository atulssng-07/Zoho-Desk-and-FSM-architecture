/** Activity timeline shared by the 360° dashboards (customer, project …): newest first, 30 at a time. */
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { can } from '../auth/permissions.js';
import { inRange, parseRange, type DashCtx, type TimelineEvent } from './common.js';

export type TimelineSubject = {
  /** Row filters (viewer scope included) on alias t (tickets), c (service_calls), r (service_reports), m (communications); null = left out. */
  tickets: SQL | null;
  calls: SQL | null;
  reports: SQL | null;
  comms: SQL | null;
  commsHref: string;
  /** Put the customer's name before the site (a project can span customers). */
  withCustomer?: boolean;
};

export const EVENT_TYPES = [
  { value: 'wo', label: 'Work Orders' },
  { value: 'visit', label: 'Visits & engineers' },
  { value: 'report', label: 'Service Reports' },
  { value: 'feedback', label: 'Feedback' },
  { value: 'comm', label: 'Interactions' },
];

export async function buildTimeline(db: Db, S: TimelineSubject, query: Record<string, unknown>, ctx: DashCtx, allTypes = EVENT_TYPES) {
  const tz = ctx.timezone;
  const range = parseRange(query, tz);
  const types = typeof query.types === 'string' && query.types ? query.types.split(',') : allTypes.map((t) => t.value);
  const offset = Math.max(0, Math.min(10_000, Number(query.offset) || 0));
  const limit = 30;
  const R = (col: SQL) => inRange(col, range.from, range.to, tz);
  const parts: SQL[] = [];
  const site = (customerCol: SQL) => (S.withCustomer ? sql`(select cu.customer_name from customers cu where cu.id = ${customerCol}) || ' · ' || si.site_name` : sql`si.site_name`);
  const name = (uid: SQL) => sql`(select coalesce(nullif(u.full_name, ''), u.username) from users u where u.id = ${uid})`;

  if (S.tickets && types.includes('wo')) {
    const W = S.tickets;
    parts.push(sql`
      select t.created_at as at, 'wo' as type, 'Work Order logged' as title, t.ticket_no as ref, '/tickets/' || t.id as href,
             ${name(sql`t.created_by`)} as who, t.status as status, t.subject as text, ${site(sql`t.customer_id`)} as site
      from tickets t join sites si on si.id = t.site_id where ${W} and ${R(sql`t.created_at`)}`);
    parts.push(sql`
      select a.created_at, 'wo', case a.activity_type when 'Status change' then 'Status changed' when 'Assignment' then 'Assigned' when 'Call' then 'Call logged' else a.activity_type end,
             t.ticket_no, '/tickets/' || t.id, ${name(sql`a.user_id`)}, t.status, left(a.message, 240), ${site(sql`t.customer_id`)}
      from ticket_activities a join tickets t on t.id = a.ticket_id join sites si on si.id = t.site_id
      where ${W} and a.activity_type in ('Status change', 'Assignment', 'Call', 'Note', 'WhatsApp', 'Email') and ${R(sql`a.created_at`)}`);
  }
  if (S.tickets && types.includes('feedback')) {
    const W = S.tickets;
    parts.push(sql`
      select t.feedback_at, 'feedback', 'Customer feedback received', t.ticket_no, '/tickets/' || t.id, nullif(t.feedback_by, ''),
             t.feedback_rating || ' ★', left(t.feedback_comment, 240), ${site(sql`t.customer_id`)}
      from tickets t join sites si on si.id = t.site_id where ${W} and t.feedback_at is not null and ${R(sql`t.feedback_at`)}`);
  }
  if (S.calls && types.includes('visit')) {
    const CW = S.calls;
    const eng = sql`(select string_agg(e.engineer_name, ', ' order by ce.is_lead desc) from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = c.id)`;
    parts.push(sql`
      select c.created_at, 'visit', case when c.parent_call_id is null then 'Visit created' else 'Follow-up visit created' end, c.call_no, '/calls/' || c.id,
             ${name(sql`c.created_by`)}, c.status, c.call_type || coalesce(' · ' || to_char(c.scheduled_date, 'DD Mon YYYY'), ' · not scheduled') || ' · ' || c.subject, ${site(sql`c.customer_id`)}
      from service_calls c join sites si on si.id = c.site_id where ${CW} and ${R(sql`c.created_at`)}`);
    parts.push(sql`
      select ce.assigned_at, 'visit', 'Engineer assigned', c.call_no, '/calls/' || c.id, e.engineer_name, c.status,
             case when ce.is_lead then 'Lead engineer' else 'Helper' end || coalesce(' · visit on ' || to_char(c.scheduled_date, 'DD Mon YYYY'), ''), ${site(sql`c.customer_id`)}
      from call_engineers ce join service_calls c on c.id = ce.call_id join engineers e on e.id = ce.engineer_id join sites si on si.id = c.site_id
      where ${CW} and ${R(sql`ce.assigned_at`)}`);
    parts.push(sql`
      select ce.on_the_way_at, 'visit', 'Engineer on the way', c.call_no, '/calls/' || c.id, e.engineer_name, c.status, c.subject, ${site(sql`c.customer_id`)}
      from call_engineers ce join service_calls c on c.id = ce.call_id join engineers e on e.id = ce.engineer_id join sites si on si.id = c.site_id
      where ${CW} and ce.on_the_way_at is not null and ${R(sql`ce.on_the_way_at`)}`);
    parts.push(sql`
      select ce.reached_at, 'visit', 'Engineer checked in at site', c.call_no, '/calls/' || c.id, e.engineer_name, c.status,
             coalesce(ce.reached_distance_m || ' m from the site pin', ''), ${site(sql`c.customer_id`)}
      from call_engineers ce join service_calls c on c.id = ce.call_id join engineers e on e.id = ce.engineer_id join sites si on si.id = c.site_id
      where ${CW} and ce.reached_at is not null and ${R(sql`ce.reached_at`)}`);
    parts.push(sql`
      select c.started_at, 'visit', 'Work started', c.call_no, '/calls/' || c.id, ${eng}, c.status, c.subject, ${site(sql`c.customer_id`)}
      from service_calls c join sites si on si.id = c.site_id where ${CW} and c.started_at is not null and ${R(sql`c.started_at`)}`);
    parts.push(sql`
      select c.completed_at, 'visit', 'Visit completed', c.call_no, '/calls/' || c.id, coalesce(${name(sql`c.completed_by`)}, ${eng}), c.status, left(c.work_done, 240), ${site(sql`c.customer_id`)}
      from service_calls c join sites si on si.id = c.site_id where ${CW} and c.completed_at is not null and ${R(sql`c.completed_at`)}`);
  }
  if (S.reports && types.includes('report')) {
    const RW = S.reports;
    parts.push(sql`
      select ap.action_at, 'report', 'Service Report ' || lower(ap.action), r.report_no, '/service-reports/' || r.id, ${name(sql`ap.action_by`)}, r.status,
             coalesce(nullif(r.equipment_status, ''), '') || case when ap.remarks <> '' then ' · ' || left(ap.remarks, 200) else '' end, ${site(sql`r.customer_id`)}
      from service_report_approvals ap join service_reports r on r.id = ap.report_id join sites si on si.id = r.site_id
      where ${RW} and ${R(sql`ap.action_at`)}`);
  }
  if (S.comms && (ctx.access.isAdmin || can(ctx.access, 'Communication', 'read')) && types.includes('comm')) {
    parts.push(sql`
      select m.created_at, 'comm', m.channel || case m.channel when 'Call' then ' logged' else ' sent' end, null, ${S.commsHref}, ${name(sql`m.user_id`)}, m.status,
             coalesce(nullif(m.subject, ''), left(regexp_replace(m.body, '<[^>]+>', ' ', 'g'), 200)), null
      from communications m where ${S.comms} and ${R(sql`m.created_at`)}`);
  }
  if (!parts.length) return { events: [] as TimelineEvent[], more: false };
  const rows = (await db.execute(sql`
    select * from (${sql.join(parts, sql` union all `)}) e(at, type, title, ref, href, who, status, text, site)
    order by at desc nulls last limit ${limit + 1} offset ${offset}`)).rows as Record<string, unknown>[];
  const events: TimelineEvent[] = rows.slice(0, limit).map((r) => ({
    at: new Date(r.at as string).toISOString(),
    type: String(r.type),
    title: String(r.title),
    ref: (r.ref as string) ?? null,
    href: (r.href as string) ?? null,
    who: (r.who as string) ?? null,
    status: (r.status as string) ?? null,
    text: String(r.text ?? '').trim(),
    site: (r.site as string) ?? null,
  }));
  return { events, more: rows.length > limit };
}
