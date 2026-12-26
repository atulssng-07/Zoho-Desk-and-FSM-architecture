import type { MailMessage } from '../src/communications/comms.service.js';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth/auth.js';
import { eq } from 'drizzle-orm';
import { loadConfig, type Config } from '../src/config.js';
import { createDatabase } from '../src/db/client.js';
import { contacts, customers, roles, userRoles, users } from '../src/db/schema.js';
import type { FetchFn } from '../src/erpnext/client.js';
import { writeContact } from '../src/customers/contacts.service.js';
import { TEST_DATABASE_URL, assertTestDatabase } from './test-db.js';
import os from 'node:os';
import path from 'node:path';

export const TEST_UPLOAD_DIR = path.join(os.tmpdir(), 'helpdesk-test-uploads');

assertTestDatabase(TEST_DATABASE_URL);
export const { db, pool } = createDatabase(TEST_DATABASE_URL);

/** Zone ids after every reset (same order as the seed below). */
export const ZONE = { dehradun: 1, rishikesh: 2, kumaon: 3, delhi: 4, mumbai: 5, gujarat: 6, other: 7 } as const;

export async function resetDb() {
  await pool.query('truncate runo_api_reservations, runo_api_budget, runo_sync_state, erp_projects, erp_wo_sync_log, password_resets, user_guide_prefs, module_guides, feedback_events, feedback_requests, assignment_audits, skill_relations, erp_serial_syncs, erp_serials, permission_audit_logs, permission_snapshots, permission_levels, permission_level_fields, service_report_approvals, service_report_revisions, service_report_signatures, service_report_materials, service_report_photos, service_reports, lystloc_customer_contacts, lystloc_customers, lystloc_employees, lystloc_attendance, visit_verifications, lystloc_events, email_templates, communications, ticket_engineer_ratings, record_activity, record_comments, record_assignments, call_reschedules, call_visit_days, travel_claims, engineer_locations, location_requests, route_cache, notifications, push_subscriptions, call_activities, service_charge_lines, call_engineers, service_calls, charge_rates, attachments, ticket_activities, ticket_assets, tickets, holidays, sla_policy_rules, sla_policies, ticket_categories, engineer_skills, engineers, skills, amc_contract_sites, amc_contracts, doc_counters, assets, sites, contacts, customers, zones, sync_logs, select_options, users, role_profiles, roles restart identity cascade');
  await pool.query('insert into roles select * from seed.roles; insert into doc_permissions select * from seed.doc_permissions; insert into permission_levels select * from seed.permission_levels; insert into permission_level_fields select * from seed.permission_level_fields; insert into select_options select * from seed.select_options; delete from app_settings; insert into app_settings select * from seed.app_settings; insert into email_templates (name, subject, body, is_shared) select name, subject, body, is_shared from seed.email_templates order by id;');
  await pool.query("select setval('roles_id_seq', (select max(id) from roles)), setval('doc_permissions_id_seq', (select max(id) from doc_permissions)), setval('select_options_id_seq', (select max(id) from select_options)), setval('permission_levels_id_seq', greatest(1, (select max(id) from permission_levels))), setval('permission_level_fields_id_seq', greatest(1, (select max(id) from permission_level_fields)))");
  await pool.query('alter sequence site_code_seq restart with 1');
  await pool.query('alter sequence asset_code_seq restart with 1');
  await pool.query(
    "insert into zones (name) values ('Dehradun'), ('Rishikesh-Haridwar'), ('Kumaon'), ('Delhi NCR'), ('Mumbai'), ('Gujarat'), ('Other')",
  );
  await pool.query(
    "insert into business_hours (day_of_week, is_working, start_time, end_time) select d, d between 1 and 5, '09:30', '18:00' from generate_series(0, 6) d",
  );
}

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    UPLOAD_DIR: TEST_UPLOAD_DIR,
    MAX_UPLOAD_MB: '1',
    ERPNEXT_URL: 'https://erp.test',
    ERPNEXT_API_KEY: 'key',
    ERPNEXT_API_SECRET: 'secret',
    ...env,
  });
}

/** A fake ERPNext: tests set what it answers and read what it was asked. */
export function fakeErpnext() {
  const state = {
    customers: [] as Record<string, unknown>[],
    contacts: [] as Record<string, unknown>[],
    holidayLists: {} as Record<string, Record<string, unknown>[]>,
    checkins: [] as Record<string, unknown>[],
    addresses: [] as Record<string, unknown>[],
    addressNoGps: false, // a standard ERPNext Address (no latitude/longitude fields)
    checkinNoGps: false, // an older HRMS without latitude/longitude on Employee Checkin
    status: 200,
    calls: [] as { url: URL; headers: Record<string, string> }[],
    /** Any other DocType: docs[doctype][name] = document (child rows in items / entries / sales_team). */
    docs: {} as Record<string, Record<string, Record<string, unknown>>>,
    /** DocTypes this ERPNext does not have (e.g. 'Serial and Batch Bundle' on v14). */
    missing: [] as string[],
    /** DocTypes the API user may not read. */
    forbidden: [] as string[],
    /** Network failure (ERPNext unreachable). */
    down: false,
    /** ERPNext refuses to submit a Maintenance Visit with this message. */
    refuseSubmit: '',
  };
  const CHILD: Record<string, string> = { 'Delivery Note Item': 'items', 'Sales Invoice Item': 'items', 'Sales Order Item': 'items', 'Serial and Batch Entry': 'entries' };
  const test = (v: unknown, op: string, want: unknown) => {
    const a = String(v ?? '').toLowerCase();
    const b = String(want ?? '').toLowerCase();
    if (op === '=') return v === want || (typeof want !== 'number' && a === b);
    if (op === 'is') return want === 'set' ? a !== '' : a === '';
    if (op === 'like') return new RegExp(`^${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 's').test(a);
    return false;
  };
  const generic = (doctype: string, u: URL, name: string | null) => {
    if (state.missing.includes(doctype)) return new Response('{"exc_type":"DoesNotExistError"}', { status: 404 });
    if (state.forbidden.includes(doctype)) return new Response('{"exc_type":"PermissionError"}', { status: 403 });
    // A child table read directly (ERPNext v15: ?parent=<parent DocType>)
    const parent = u.searchParams.get('parent');
    if (CHILD[doctype]) {
      if (!parent) return new Response('{"exc_type":"PermissionError"}', { status: 403 });
      if (state.forbidden.includes(parent)) return new Response('{"exc_type":"PermissionError"}', { status: 403 });
      const filters = JSON.parse(u.searchParams.get('filters') ?? '[]') as unknown[][];
      const rows = Object.entries(state.docs[parent] ?? {}).flatMap(([n, d]) => ((d[CHILD[doctype]!] as Record<string, unknown>[] | undefined) ?? []).map((r) => ({ ...r, parent: n }) as Record<string, unknown>));
      return Response.json({ data: rows.filter((r) => filters.every((f) => test(r[f[0] as string], f[1] as string, f[2]))) });
    }
    const all = state.docs[doctype] ?? {};
    if (name !== null) {
      // MariaDB compares names without case, like ERPNext
      const key = Object.keys(all).find((k) => k.toLowerCase() === name.toLowerCase());
      return key ? Response.json({ data: { name: key, ...all[key] } }) : new Response('{"exc_type":"DoesNotExistError"}', { status: 404 });
    }
    const filters = JSON.parse(u.searchParams.get('filters') ?? '[]') as unknown[][];
    if ((JSON.parse(u.searchParams.get('filters') ?? '[]') as unknown[][]).some((f) => f.length === 4)) return new Response('{"exc_type":"OperationalError"}', { status: 500 });
    const rows = Object.entries(all)
      .map(([n, d]) => ({ name: n, ...d }) as Record<string, unknown>)
      .filter((d) =>
        filters.every((f) => {
          if (f.length === 4) throw new Error('child filter'); // like ERPNext 15.12x: refused (see below)
          return test(d[f[0] as string], f[1] as string, f[2]);
        }),
      );
    const start = Number(u.searchParams.get('limit_start'));
    const size = Number(u.searchParams.get('limit_page_length'));
    return Response.json({ data: rows.slice(start, start + size) });
  };
  // Writes (POST insert / PUT update), with the Maintenance Visit rules of ERPNext v15
  let seq = 0;
  const writes: { method: string; doctype: string; name: string | null; body: Record<string, unknown> }[] = [];
  const invalid = (msg: string) => new Response(JSON.stringify({ exc_type: 'ValidationError', _server_messages: JSON.stringify([JSON.stringify({ message: msg })]) }), { status: 417 });
  const write = (method: string, doctype: string, name: string | null, body: Record<string, unknown>) => {
    writes.push({ method, doctype, name, body });
    const all = (state.docs[doctype] ??= {});
    if (method === 'POST') {
      if (doctype === 'Maintenance Visit') {
        for (const f of ['customer', 'company', 'mntc_date', 'completion_status', 'maintenance_type']) if (!body[f]) return invalid(`Value missing for Maintenance Visit: ${f}`);
        const purposes = (body.purposes as Record<string, unknown>[] | undefined) ?? [];
        if (!purposes.length) return invalid('Add Items in the Purpose Table');
        if (purposes.some((p) => !p.service_person || !p.work_done)) return invalid('Purposes: Sales Person and Work Done are required');
        if (!state.docs.Customer?.[String(body.customer)] && !state.customers.some((c) => c.name === body.customer)) return invalid(`Could not find Customer: ${String(body.customer)}`);
      }
      const docName = doctype === 'Maintenance Visit' ? `MAT-MVS-2026-${String(++seq).padStart(5, '0')}` : doctype === 'Custom Field' ? `${String(body.dt)}-${String(body.fieldname)}` : `${doctype}-${++seq}`;
      const purposes = ((body.purposes as Record<string, unknown>[] | undefined) ?? []).map((p, i) => ({ name: `row-${seq}-${i}`, ...p }));
      all[docName] = { docstatus: 0, modified: new Date().toISOString(), ...body, ...(body.purposes ? { purposes } : {}) };
      return Response.json({ data: { name: docName, ...all[docName] } });
    }
    const key = Object.keys(all).find((k) => k.toLowerCase() === String(name).toLowerCase());
    if (!key) return new Response('{"exc_type":"DoesNotExistError"}', { status: 404 });
    const doc = all[key]!;
    const ds = Number(doc.docstatus ?? 0);
    if (ds === 2) return invalid('Cannot edit cancelled document');
    if (ds === 1) {
      const bad = Object.keys(body).filter((k) => !k.startsWith('custom_hdp_') && k !== 'docstatus');
      if (bad.length) return invalid(`Not allowed to change ${bad.join(', ')} after submission`);
    }
    if (body.docstatus === 1 && ds === 0 && state.refuseSubmit) return invalid(state.refuseSubmit);
    Object.assign(doc, body, { modified: new Date().toISOString() });
    return Response.json({ data: { name: key, ...doc } });
  };
  const fetch: FetchFn = async (url, init) => {
    const u = new URL(url);
    state.calls.push({ url: u, headers: (init?.headers ?? {}) as Record<string, string> });
    if (state.status !== 200) return new Response(JSON.stringify({ exc: 'Server error' }), { status: state.status });
    if (state.down) throw new TypeError('fetch failed: connect ECONNREFUSED');
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'POST' || method === 'PUT') {
      const wm = decodeURIComponent(u.pathname).match(/\/api\/resource\/([^/]+)(?:\/(.+))?$/);
      if (!wm) return new Response('{}', { status: 404 });
      if (state.forbidden.includes(wm[1]!)) return new Response('{"exc_type":"PermissionError"}', { status: 403 });
      return write(method, wm[1]!, wm[2] ?? null, JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    }

    const hl = decodeURIComponent(u.pathname).match(/\/Holiday List\/(.+)$/);
    if (hl) {
      const list = state.holidayLists[hl[1]!];
      return list ? Response.json({ data: { name: hl[1], holidays: list } }) : new Response('{"exc_type":"DoesNotExistError"}', { status: 404 });
    }
    if (decodeURIComponent(u.pathname).endsWith('/Employee Checkin')) {
      const fields = u.searchParams.get('fields') ?? '';
      if (state.checkinNoGps && fields.includes('latitude')) return new Response('{"exc_type":"DataError","exception":"Field not permitted in query: latitude"}', { status: 417 });
      const start = Number(u.searchParams.get('limit_start'));
      const size = Number(u.searchParams.get('limit_page_length'));
      return Response.json({ data: state.checkins.slice(start, start + size) });
    }
    if (u.pathname.endsWith('/Address')) {
      if (state.addressNoGps && (u.searchParams.get('fields') ?? '').includes('latitude')) return new Response('{"exc_type":"DataError","exception":"Field not permitted in query: latitude"}', { status: 417 });
      const start = Number(u.searchParams.get('limit_start'));
      const size = Number(u.searchParams.get('limit_page_length'));
      return Response.json({ data: state.addresses.slice(start, start + size) });
    }
    const gm = decodeURIComponent(u.pathname).match(/\/api\/resource\/([^/]+)(?:\/(.+))?$/);
    if (gm && !['Customer', 'Contact'].includes(gm[1]!)) return generic(gm[1]!, u, gm[2] ?? null);
    const all = u.pathname.endsWith('/Customer') ? state.customers : u.pathname.endsWith('/Contact') ? state.contacts : null;
    if (!all) return new Response('{}', { status: 404 });
    const start = Number(u.searchParams.get('limit_start'));
    const size = Number(u.searchParams.get('limit_page_length'));
    return Response.json({ data: all.slice(start, start + size) });
  };
  const callsTo = (doctype: string) => state.calls.filter((c) => c.url.pathname.endsWith(`/${doctype}`));
  return { state, fetch, callsTo, writes };
}

export const noWait = async () => undefined;

/** Fake push service: records what would go to phones; endpoints containing "gone" answer 410. */
export function fakePush() {
  const sent: { endpoint: string; payload: { title: string; body: string; link: string } }[] = [];
  const sender = async (sub: { endpoint: string }, payload: string) => {
    if (sub.endpoint.includes('gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
  };
  return { sent, sender };
}

/** Fake OSRM road server: road = straight line × 1.25, at 40 km/h. down = true fails like a dead server. */
export function fakeRouting() {
  const state = { down: false, calls: 0 };
  const fetch = async (url: string) => {
    state.calls++;
    if (state.down) throw new Error('connect ECONNREFUSED');
    const m = url.match(/driving\/(-?[\d.]+),(-?[\d.]+);(-?[\d.]+),(-?[\d.]+)/);
    if (!m) return new Response('{}', { status: 400 });
    const [lng1, lat1, lng2, lat2] = m.slice(1).map(Number) as [number, number, number, number];
    const rad = (d: number) => (d * Math.PI) / 180;
    const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
    const metres = 2 * 6_371_000 * Math.asin(Math.sqrt(h)) * 1.25;
    return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: metres, duration: (metres / 1000 / 40) * 3600, geometry: { coordinates: [[lng1, lat1], [lng2, lat2]] } }] }), { status: 200 });
  };
  return { state, fetch };
}

/** Fake Lystloc API (all POST). Accepts only form data with "Asia/kolkata", like a fussy server. */
export function fakeLystloc() {
  const state = {
    days: {} as Record<string, unknown[]>,
    live: [] as Record<string, unknown>[],
    customerPages: [] as Record<string, unknown>[][],
    contacts: {} as Record<string, Record<string, unknown>[]>,
    calls: [] as { url: string; type: string; body: string }[],
    key: 'LY-KEY-123',
    liveNeedsEmp: false,
    liveNoTimezone: false,
    liveRefuseAll: false,
  };
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const type = String((init?.headers as Record<string, string>)?.['Content-Type'] ?? '');
    const body = String(init?.body ?? '');
    state.calls.push({ url: u, type, body });
    const p = type.includes('json') ? (JSON.parse(body) as Record<string, string>) : Object.fromEntries(new URLSearchParams(body));
    if (p.api_key !== state.key) return Response.json({ responseCode: 0, responseMessage: 'Invalid API key' });
    if (type.includes('json') || (p.timezone !== 'Asia/kolkata' && !(u.endsWith('lt_record') && !('timezone' in p)))) return Response.json({ responseCode: 0, responseMessage: 'Invalid request' });
    const ok = (response: unknown, meta?: unknown) => Response.json({ responseCode: 1, responseMessage: 'Success', response, ...(meta ? { meta } : {}) });
    if (u.endsWith('/v1.1/checkins/day')) return ok(state.days[p.date!] ?? []);
    if (u.endsWith('/v1.0/get/lt_record')) {
      if (state.liveNoTimezone && 'timezone' in p) return Response.json({ responseCode: 0, responseMessage: 'Invalid Input' });
      if (state.liveRefuseAll) return Response.json({ responseCode: 0, responseMessage: 'Invalid Input' });
      if (!('emp_id' in p) || (state.liveNeedsEmp && !p.emp_id)) return Response.json({ responseCode: 0, responseMessage: 'Invalid Input' });
      return ok(p.emp_id ? state.live.filter((x) => x.emp_id === p.emp_id) : state.live);
    }
    if (u.endsWith('/v1.1/get/customer_details')) {
      const n = Number(p.page) || 1;
      return ok(state.customerPages[n - 1] ?? [], { total_pages: state.customerPages.length, total_customers: 0 });
    }
    if (u.endsWith('/v1.1/get/customer_contact_details')) return ok(state.contacts[p.customer_id!] ?? [], { total_pages: 1 });
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;
  return { state, fetch };
}

/** Fake mail server: keeps what was sent; set fail to make it refuse. */
export function fakeMail() {
  const sent: MailMessage[] = [];
  const state = { fail: '' };
  return {
    sent,
    state,
    sender: async (m: MailMessage) => {
      if (state.fail) throw new Error(state.fail);
      sent.push(m);
      return { messageId: `<test-${sent.length}@mail.test>` };
    },
  };
}

export function testApp(env: Record<string, string> = {}) {
  const erp = fakeErpnext();
  const push = fakePush();
  const routing = fakeRouting();
  const mail = fakeMail();
  const lystloc = fakeLystloc();
  const app = createApp({ db, pool, config: testConfig(env), erpnextFetch: erp.fetch, erpnextSleep: noWait, webDist: '/nonexistent', pushSender: push.sender, routingFetch: routing.fetch, mailSender: mail.sender, lystlocFetch: lystloc.fetch });
  return { app, erp, push, routing, mail, lystloc };
}

export async function makeUser(username = 'coordinator', password = 'test-pass-123', isActive = true, role = 'Service Coordinator') {
  const [user] = await db
    .insert(users)
    .values({ username: username.toLowerCase(), fullName: 'Test Coordinator', passwordHash: await hashPassword(password), isActive })
    .returning();
  if (role) {
    const [r] = await db.select().from(roles).where(eq(roles.name, role));
    if (!r) throw new Error(`No role ${role}`);
    await db.insert(userRoles).values({ userId: user!.id, roleId: r.id });
  }
  return user!;
}

/** A supertest agent that is logged in and sends the required header. */
/** Logs in; makes the 'coordinator' user unless an existing username is given. */
export async function loggedIn(app: ReturnType<typeof testApp>['app'], existingUsername?: string) {
  const user = existingUsername
    ? (await db.select().from(users).where(eq(users.username, existingUsername)))[0]!
    : await makeUser();
  const agent = request.agent(app);
  await agent
    .post('/api/auth/login')
    .set('X-Requested-With', 'HelpDeskPro')
    .send({ username: existingUsername ?? 'coordinator', password: 'test-pass-123' })
    .expect(200);
  const h = { 'X-Requested-With': 'HelpDeskPro' };
  return {
    user,
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) => agent.post(url).set(h).send(body ?? {}),
    put: (url: string, body?: object) => agent.put(url).set(h).send(body ?? {}),
    del: (url: string) => agent.delete(url).set(h),
    upload: (url: string, fileName: string, body: Buffer, caption = '') =>
      agent.post(url).set(h).set('Content-Type', 'application/octet-stream').set('X-File-Name', encodeURIComponent(fileName)).set('X-Caption', encodeURIComponent(caption)).send(body),
    agent,
  };
}

let counter = 0;
export async function makeCustomer(values: Partial<typeof customers.$inferInsert> = {}) {
  counter++;
  const [row] = await db
    .insert(customers)
    .values({ customerName: `Customer ${counter}`, erpnextId: `CUST-${String(counter).padStart(4, '0')}`, ...values })
    .returning();
  return row!;
}

export async function makeContact(customerId: number, values: Partial<Parameters<typeof writeContact>[1]> = {}) {
  counter++;
  return writeContact(db, {
    contactName: `Person ${counter}`,
    customerId,
    designation: '',
    mobile: `9${String(counter).padStart(9, '0')}`,
    whatsapp: '',
    email: '',
    isPrimary: false,
    ...values,
  });
}

export { contacts, customers };
