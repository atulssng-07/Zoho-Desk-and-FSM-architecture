import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { docPermissions, runoCallLogs, runoSyncState, runoUserDirectory, runoUserMappings } from '../src/db/schema.js';
import { syncRunoUserDirectory } from '../src/runo/directory.js';
import { matchExistingContact, reviewedEmployee } from '../src/runo/matching.js';
import { db, loggedIn, makeContact, makeCustomer, makeUser, pool, testApp } from './helpers.js';

describe('Runo foundation database and permissions (isolated *_test database only)', () => {
  it('has additive Runo tables without default role grants', async () => {
    const migrations = await pool.query('select count(*)::int as count from drizzle.__drizzle_migrations');
    expect(migrations.rows[0]?.count).toBe(49);
    const tables = await pool.query(`select tablename from pg_tables where schemaname = 'public' and tablename like 'runo_%' order by tablename`);
    expect(tables.rows.map((row: { tablename: string }) => row.tablename)).toEqual([
      'runo_api_budget',
      'runo_api_reservations',
      'runo_call_follow_ups',
      'runo_call_logs',
      'runo_snapshot_customer_link_audit',
      'runo_snapshot_customer_links',
      'runo_snapshot_follow_ups',
      'runo_sync_state',
      'runo_user_directory',
      'runo_user_mappings',
    ]);
    const constraints = await pool.query(`
      select conname, contype, confrelid::regclass::text as referenced_table, confdeltype
      from pg_constraint where conrelid in ('runo_call_logs'::regclass, 'runo_sync_state'::regclass, 'runo_user_mappings'::regclass)
    `);
    const names = new Set(constraints.rows.map((row: { conname: string }) => row.conname));
    expect([...names].filter((name) => name.startsWith('runo_call_logs_') && name.endsWith('_fk'))).toHaveLength(3);
    expect([...names].filter((name) => name.startsWith('runo_user_mappings_') && name.endsWith('_fk'))).toHaveLength(3);
    for (const name of ['runo_call_logs_pkey', 'runo_call_logs_external_call_id_unique', 'runo_calls_duration_check',
      'runo_sync_state_pkey', 'runo_sync_state_process_name_unique', 'runo_user_mappings_pkey']) expect(names.has(name)).toBe(true);
    const foreignKeys = Object.fromEntries(constraints.rows.filter((row: { contype: string }) => row.contype === 'f')
      .map((row: { conname: string; referenced_table: string; confdeltype: string }) => [row.conname, [row.referenced_table, row.confdeltype]]));
    expect(foreignKeys).toMatchObject({
      runo_call_logs_customer_id_customers_id_fk: ['customers', 'n'],
      runo_call_logs_contact_id_contacts_id_fk: ['contacts', 'n'],
      runo_call_logs_engineer_id_engineers_id_fk: ['engineers', 'n'],
      runo_user_mappings_engineer_id_engineers_id_fk: ['engineers', 'r'],
      runo_user_mappings_user_id_users_id_fk: ['users', 'r'],
      runo_user_mappings_reviewed_by_users_id_fk: ['users', 'n'],
    });
    const indexes = await pool.query(`select indexname from pg_indexes where schemaname = 'public' and tablename in ('runo_call_logs', 'runo_sync_state', 'runo_user_mappings')`);
    const indexNames = new Set(indexes.rows.map((row: { indexname: string }) => row.indexname));
    for (const name of ['runo_calls_date_idx', 'runo_calls_customer_idx', 'runo_calls_engineer_idx', 'runo_calls_phone_idx',
      'runo_calls_direction_idx', 'runo_user_mapping_engineer_unique']) expect(indexNames.has(name)).toBe(true);
    const budgetFk = await pool.query(`select confrelid::regclass::text as parent, confdeltype as on_delete from pg_constraint
      where conname = 'runo_api_reservations_account_key_runo_api_budget_account_key_fk'`);
    expect(budgetFk.rows).toEqual([{ parent: 'runo_api_budget', on_delete: 'c' }]);
    const budgetIndex = await pool.query(`select indexname from pg_indexes where schemaname='public' and tablename='runo_api_reservations'`);
    expect(budgetIndex.rows.map((row: { indexname: string }) => row.indexname)).toContain('runo_api_reservations_window_idx');
    const columns = await pool.query(`select table_name, column_name from information_schema.columns where table_name in ('runo_call_logs', 'runo_sync_state')`);
    expect(columns.rows).toContainEqual({ table_name: 'runo_sync_state', column_name: 'lease_token' });
    expect(columns.rows).toContainEqual({ table_name: 'runo_call_logs', column_name: 'source_fingerprint' });
    expect(columns.rows).toContainEqual({ table_name: 'runo_call_logs', column_name: 'contact_match_status' });
    expect(await db.select().from(runoCallLogs)).toEqual([]);
    expect(await db.select().from(runoSyncState)).toEqual([]);
    expect(await db.select().from(runoUserMappings)).toEqual([]);
    expect(await db.select().from(docPermissions).where(eq(docPermissions.doctype, 'Call Management'))).toEqual([]);
  });
  it('denies status to guests and existing non-admin roles', async () => {
    const { app } = testApp();
    const request = (await import('supertest')).default;
    await request(app).get('/api/runo/status').expect(401);
    const api = await loggedIn(app);
    await api.get('/api/runo/status').expect(403);
  });
  it('shows disabled status to admin without credential or connection claims', async () => {
    const { app } = testApp();
    await makeUser('runo-admin', 'test-pass-123', true, 'Admin');
    const api = await loggedIn(app, 'runo-admin');
    const res = await api.get('/api/runo/status').expect(200);
    expect(res.body).toMatchObject({ state: 'disabled', connected: false, automaticSync: false });
    expect(res.headers['cache-control']).toBe('no-store');
  });
  it('matches one contact and preserves cross-customer ambiguity', async () => {
    const a = await makeCustomer();
    const b = await makeCustomer();
    await makeContact(a.id, { mobile: '9876543210' });
    expect(await matchExistingContact(db, '+91 98765 43210')).toMatchObject({ kind: 'matched', customerId: a.id });
    await makeContact(b.id, { mobile: '9876543210' });
    expect(await matchExistingContact(db, '9876543210')).toMatchObject({ kind: 'ambiguous', customerId: null });
  });
  it('does not map a Runo user without a reviewed row', async () => {
    expect(await reviewedEmployee(db, 'unknown')).toBeNull();
  });
  it('enforces backend row-level isolation on /api/runo/calls, /summary, and /mappings', async () => {
    const { app } = testApp();
    const request = (await import('supertest')).default;
    await request(app).get('/api/runo/calls').expect(401);
    await request(app).get('/api/runo/summary').expect(401);
    await request(app).get('/api/runo/mappings').expect(401);

    const unauthorized = await loggedIn(app);
    await unauthorized.get('/api/runo/calls').expect(403);
    await unauthorized.get('/api/runo/summary').expect(403);

    // Create a read-only Call Management role (no write, no Ticket:read) and a writable Service Call Agent role
    const roRoleRow = (await pool.query(
      `INSERT INTO roles (name, description, is_system, is_active) VALUES ('Call ReadOnly Test', 'Test', false, true) RETURNING id`,
    )).rows[0];
    await pool.query(
      `INSERT INTO doc_permissions (role_id, doctype, actions, only_if_owner, permlevel) VALUES ($1, 'Call Management', ARRAY['read']::text[], false, 0)`,
      [roRoleRow.id],
    );
    const roleRow = (await pool.query(
      `INSERT INTO roles (name, description, is_system, is_active) VALUES ('Call Agent Test', 'Test', false, true) RETURNING id`,
    )).rows[0];
    await pool.query(
      `INSERT INTO doc_permissions (role_id, doctype, actions, only_if_owner, permlevel) VALUES ($1, 'Call Management', ARRAY['read', 'write']::text[], false, 0)`,
      [roleRow.id],
    );
    await pool.query(
      `INSERT INTO doc_permissions (role_id, doctype, actions, only_if_owner, permlevel) VALUES ($1, 'Ticket', ARRAY['read', 'create']::text[], false, 0)`,
      [roleRow.id],
    );
    const mappedUser = await makeUser('call-emp-1', 'test-pass-123', true, 'Call Agent Test');
    const roMappedUser = await makeUser('call-emp-ro', 'test-pass-123', true, 'Call ReadOnly Test');
    const unmappedUser = await makeUser('call-emp-2', 'test-pass-123', true, 'Call ReadOnly Test');
    await makeUser('call-admin', 'test-pass-123', true, 'Admin');

    const custA = await makeCustomer();
    const custB = await makeCustomer();
    await pool.query(
      `INSERT INTO runo_user_mappings (runo_user_id, user_id, reviewed_at) VALUES ('runo-a', $1, now()), ('runo-ro', $2, now())`,
      [mappedUser.id, roMappedUser.id],
    );
    await pool.query(
      `INSERT INTO runo_call_logs (external_call_id, source_date, runo_user_id, phone_number, normalized_phone, contact_match_status, started_at, duration_seconds, direction, customer_id)
       VALUES
         ('c-a1', '2026-12-25', 'runo-a', '9800000001', '9800000001', 'matched', '2026-12-25T05:00:00Z', 120, 'incoming', $1),
         ('c-b1', '2026-12-25', 'runo-b', '9800000002', '9800000002', 'unmatched', '2026-12-25T06:00:00Z', 60, 'outgoing', NULL),
         ('c-ro1', '2026-12-25', 'runo-ro', '9800000003', '9800000003', 'matched', '2026-12-25T07:00:00Z', 90, 'incoming', $1)`,
      [custA.id],
    );

    const emp1 = await loggedIn(app, 'call-emp-1');
    const emp1Calls = await emp1.get('/api/runo/calls').expect(200);
    expect(emp1Calls.body.mapped).toBe(true);
    expect(emp1Calls.body.items.map((r: { externalCallId: string }) => r.externalCallId)).toEqual(['c-a1']);
    const emp1Summary = await emp1.get('/api/runo/summary').expect(200);
    expect(emp1Summary.body).toMatchObject({ mapped: true, total: 1, incoming: 1, outgoing: 0, totalDurationSeconds: 120 });
    await emp1.get('/api/runo/mappings').expect(403);
    await emp1.get('/api/runo/status').expect(403);

    const emp2 = await loggedIn(app, 'call-emp-2');
    const emp2Calls = await emp2.get('/api/runo/calls').expect(200);
    expect(emp2Calls.body).toMatchObject({ mapped: false, total: 0, items: [] });

    const admin = await loggedIn(app, 'call-admin');
    const adminCalls = await admin.get('/api/runo/calls').expect(200);
    expect(adminCalls.body.total).toBe(3);
    const adminSummary = await admin.get('/api/runo/summary').expect(200);
    expect(adminSummary.body).toMatchObject({ mapped: true, total: 3, incoming: 2, outgoing: 1, totalDurationSeconds: 270 });
    const adminMappings = await admin.get('/api/runo/mappings').expect(200);
    expect(adminMappings.body.items).toHaveLength(2);
    expect(unmappedUser.id).toBeGreaterThan(0);

    // Persistent local follow-up, note, and Work Order linking security checks
    const emp1CallId = emp1Calls.body.items[0].id as number;
    const empBCallId = (adminCalls.body.items.find((r: { externalCallId: string }) => r.externalCallId === 'c-b1') as { id: number }).id;
    const roCallId = (adminCalls.body.items.find((r: { externalCallId: string }) => r.externalCallId === 'c-ro1') as { id: number }).id;

    // Auth, CSRF, and read-only enforcement
    await request(app).put(`/api/runo/calls/${emp1CallId}/workflow`).set('X-Requested-With', 'HelpDeskPro').send({ followUpStatus: 'pending' }).expect(401);
    await request(app).put(`/api/runo/calls/${emp1CallId}/workflow`).send({ followUpStatus: 'pending' }).expect(403); // missing CSRF
    await unauthorized.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ followUpStatus: 'pending' }).expect(403);
    await emp1.put(`/api/runo/calls/${empBCallId}/workflow`).send({ followUpStatus: 'pending' }).expect(403);

    const empRo = await loggedIn(app, 'call-emp-ro');
    await empRo.put(`/api/runo/calls/${roCallId}/workflow`).send({ followUpStatus: 'pending', note: 'blocked' }).expect(403);

    // Invalid inputs
    await emp1.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ followUpStatus: 'bogus' }).expect(400);
    await emp1.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ followUpAt: 'not-a-date' }).expect(400);
    await emp1.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ linkedTicketId: -5 }).expect(400);
    await emp1.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ note: 'x'.repeat(2005) }).expect(400);

    // Mismatched customer & duplicate Work Order link checks
    const zoneRow = (await pool.query(`SELECT id FROM zones LIMIT 1`)).rows[0]
      ?? (await pool.query(`INSERT INTO zones (name) VALUES ('Test Zone') RETURNING id`)).rows[0];
    const cat = (await pool.query(`SELECT id FROM ticket_categories WHERE parent_id IS NULL LIMIT 1`)).rows[0]
      ?? (await pool.query(`INSERT INTO ticket_categories (category_name, default_priority) VALUES ('CCTV', 'P3') RETURNING id`)).rows[0];
    const subcat = (await pool.query(`SELECT id FROM ticket_categories WHERE parent_id = $1 LIMIT 1`, [cat.id])).rows[0]
      ?? (await pool.query(`INSERT INTO ticket_categories (category_name, parent_id, default_priority) VALUES ('Camera', $1, 'P3') RETURNING id`, [cat.id])).rows[0];
    const contactA = await makeContact(custA.id, { mobile: '9800000001' });
    const contactB = await makeContact(custB.id, { mobile: '9800000009' });
    const siteA = (await pool.query(
      `INSERT INTO sites (site_name, customer_id, address, city, state, pincode, zone_id) VALUES ('Site A', $1, '1 Main St', 'Kolkata', 'West Bengal', '700001', $2) RETURNING id`,
      [custA.id, zoneRow.id],
    )).rows[0];
    const siteB = (await pool.query(
      `INSERT INTO sites (site_name, customer_id, address, city, state, pincode, zone_id) VALUES ('Site B', $1, '2 Main St', 'Kolkata', 'West Bengal', '700001', $2) RETURNING id`,
      [custB.id, zoneRow.id],
    )).rows[0];
    const slaRow = (await pool.query(`SELECT id FROM sla_policies LIMIT 1`)).rows[0]
      ?? (await pool.query(
        `INSERT INTO sla_policies (policy_name, is_default) VALUES ('Default SLA Test', true) RETURNING id`,
      )).rows[0];
    const tMatch1 = (await pool.query(
      `INSERT INTO tickets (ticket_no, customer_id, site_id, contact_id, category_id, subcategory_id, subject, description, priority, status, source, sla_policy_id, response_due_at, resolution_due_at, sla_status, coverage, charge_type, created_by)
       VALUES ('WO-T-001', $1, $2, $3, $4, $5, 'Match WO 1', 'Test desc 1', 'P3', 'New', 'Phone', $6, now() + interval '4 hours', now() + interval '24 hours', 'On track', 'AMC', 'Free', $7) RETURNING id`,
      [custA.id, siteA.id, contactA.id, cat.id, subcat.id, slaRow.id, mappedUser.id],
    )).rows[0];
    const tMatch2 = (await pool.query(
      `INSERT INTO tickets (ticket_no, customer_id, site_id, contact_id, category_id, subcategory_id, subject, description, priority, status, source, sla_policy_id, response_due_at, resolution_due_at, sla_status, coverage, charge_type, created_by)
       VALUES ('WO-T-002', $1, $2, $3, $4, $5, 'Match WO 2', 'Test desc 2', 'P3', 'New', 'Phone', $6, now() + interval '4 hours', now() + interval '24 hours', 'On track', 'AMC', 'Free', $7) RETURNING id`,
      [custA.id, siteA.id, contactA.id, cat.id, subcat.id, slaRow.id, mappedUser.id],
    )).rows[0];
    const tMismatch = (await pool.query(
      `INSERT INTO tickets (ticket_no, customer_id, site_id, contact_id, category_id, subcategory_id, subject, description, priority, status, source, sla_policy_id, response_due_at, resolution_due_at, sla_status, coverage, charge_type, created_by)
       VALUES ('WO-T-003', $1, $2, $3, $4, $5, 'Other Customer WO', 'Test desc 3', 'P3', 'New', 'Phone', $6, now() + interval '4 hours', now() + interval '24 hours', 'On track', 'AMC', 'Free', $7) RETURNING id`,
      [custB.id, siteB.id, contactB.id, cat.id, subcat.id, slaRow.id, mappedUser.id],
    )).rows[0];

    // Mismatched customer rejected with 409
    await emp1.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ linkedTicketId: Number(tMismatch.id) }).expect(409);

    // Valid link succeeds and persists
    const wfRes = await emp1
      .put(`/api/runo/calls/${emp1CallId}/workflow`)
      .send({ followUpStatus: 'pending', note: 'Callback requested for UPS check', linkedTicketId: Number(tMatch1.id) })
      .expect(200);
    expect(wfRes.body).toMatchObject({ callId: emp1CallId, followUpStatus: 'pending', note: 'Callback requested for UPS check', linkedTicketId: Number(tMatch1.id) });

    // Duplicate link to different WO rejected with 409
    await emp1.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ linkedTicketId: Number(tMatch2.id) }).expect(409);

    // Concurrent updates keep single row cleanly
    await Promise.all([
      emp1.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ note: 'Concurrent note A' }).expect(200),
      emp1.put(`/api/runo/calls/${emp1CallId}/workflow`).send({ followUpStatus: 'completed' }).expect(200),
    ]);
    const wfCount = (await pool.query(`SELECT count(*)::int as c FROM runo_call_follow_ups WHERE call_id = $1`, [emp1CallId])).rows[0].c;
    expect(wfCount).toBe(1);

    // Joined ticket info is redacted for read-only user lacking Ticket:read
    await admin.put(`/api/runo/calls/${roCallId}/workflow`).send({ linkedTicketId: Number(tMatch1.id) }).expect(200);
    const roCalls = await empRo.get('/api/runo/calls').expect(200);
    expect(roCalls.body.items[0]).toMatchObject({ linkedTicketId: null, linkedTicketNo: null, linkedTicketStatus: null });
    const adminRoView = await admin.get('/api/runo/calls?runoUserId=runo-ro').expect(200);
    expect(adminRoView.body.items[0].linkedTicketId).toBe(Number(tMatch1.id));

    const emp1After = await emp1.get('/api/runo/summary').expect(200);
    expect(emp1After.body).toMatchObject({ followUpsPending: 0, followUpsCompleted: 1, linkedWorkOrders: 1 });
  });

  it('creates Work Orders atomically from a Runo call and prevents duplicates and races', async () => {
    const { app } = testApp();
    const agentRole = (await pool.query(
      `INSERT INTO roles (name, description, is_system, is_active) VALUES ('Atomic Agent Test', 'Test', false, true) RETURNING id`,
    )).rows[0];
    await pool.query(
      `INSERT INTO doc_permissions (role_id, doctype, actions, only_if_owner, permlevel) VALUES
         ($1, 'Call Management', ARRAY['read','write']::text[], false, 0),
         ($1, 'Ticket', ARRAY['read','create']::text[], true, 0),
         ($1, 'Ticket', ARRAY['read','write']::text[], false, 1),
         ($1, 'Customer', ARRAY['read']::text[], false, 0)`,
      [agentRole.id],
    );
    const agentUser = await makeUser('atomic-agent', 'test-pass-123', true, 'Atomic Agent Test');
    const custA = await makeCustomer();
    const custB = await makeCustomer();
    const contactA = await makeContact(custA.id, { mobile: '9800001111' });
    const contactB = await makeContact(custB.id, { mobile: '9800002222' });
    const zoneRow = (await pool.query(`SELECT id FROM zones LIMIT 1`)).rows[0]
      ?? (await pool.query(`INSERT INTO zones (name) VALUES ('Atomic Zone') RETURNING id`)).rows[0];
    const cat = (await pool.query(`SELECT id FROM ticket_categories WHERE parent_id IS NULL LIMIT 1`)).rows[0]
      ?? (await pool.query(`INSERT INTO ticket_categories (category_name, default_priority) VALUES ('CCTV', 'P3') RETURNING id`)).rows[0];
    const subcat = (await pool.query(`SELECT id FROM ticket_categories WHERE parent_id = $1 LIMIT 1`, [cat.id])).rows[0]
      ?? (await pool.query(`INSERT INTO ticket_categories (category_name, parent_id, default_priority) VALUES ('DVR', $1, 'P3') RETURNING id`, [cat.id])).rows[0];
    await pool.query(`INSERT INTO sla_policies (policy_name, is_default) VALUES ('Atomic SLA', true)`);
    await pool.query(
      `INSERT INTO sla_policy_rules (policy_id, priority, response_hrs, resolution_hrs, business_hours_only, escalate_l1_user_id, escalate_l2_user_id)
       SELECT id, 'P3', 4, 24, false, $1, $1 FROM sla_policies WHERE policy_name = 'Atomic SLA'`,
      [agentUser.id],
    );
    const siteA = (await pool.query(
      `INSERT INTO sites (site_name, customer_id, address, city, state, pincode, zone_id) VALUES ('Atomic Site A', $1, '1 Main St', 'Kolkata', 'West Bengal', '700001', $2) RETURNING id`,
      [custA.id, zoneRow.id],
    )).rows[0];
    const siteB = (await pool.query(
      `INSERT INTO sites (site_name, customer_id, address, city, state, pincode, zone_id) VALUES ('Atomic Site B', $1, '2 Main St', 'Kolkata', 'West Bengal', '700001', $2) RETURNING id`,
      [custB.id, zoneRow.id],
    )).rows[0];

    await pool.query(
      `INSERT INTO runo_user_mappings (runo_user_id, user_id, reviewed_at) VALUES ('atomic-runo-a', $1, now())`,
      [agentUser.id],
    );
    const callA = (await pool.query(
      `INSERT INTO runo_call_logs (external_call_id, source_date, runo_user_id, phone_number, normalized_phone, contact_match_status, started_at, duration_seconds, direction, customer_id)
       VALUES ('atomic-c1', '2026-12-26', 'atomic-runo-a', '9800001111', '9800001111', 'matched', now(), 120, 'incoming', $1) RETURNING id`,
      [custA.id],
    )).rows[0];
    const callOtherEmp = (await pool.query(
      `INSERT INTO runo_call_logs (external_call_id, source_date, runo_user_id, phone_number, normalized_phone, contact_match_status, started_at, duration_seconds, direction, customer_id)
       VALUES ('atomic-c-other', '2026-12-26', 'atomic-runo-b', '9800001111', '9800001111', 'matched', now(), 60, 'incoming', $1) RETURNING id`,
      [custA.id],
    )).rows[0];

    const baseBody = {
      source: 'Phone',
      chargeType: 'Visit charge',
      serviceCharge: 500,
      customerId: Number(custA.id),
      siteId: Number(siteA.id),
      contactId: Number(contactA.id),
      categoryId: Number(cat.id),
      subcategoryId: Number(subcat.id),
      priority: 'P3',
      subject: 'DVR offline',
      description: 'Customer reported DVR offline from Runo call',
      confirmDuplicate: true,
    };

    const api = await loggedIn(app, 'atomic-agent');

    // Invalid runoCallId -> 422, zero tickets
    await api.post('/api/tickets').send({ ...baseBody, runoCallId: -1 }).expect(422);

    // Unauthorized call (other employee) -> 403, zero tickets
    const unauthCallRes = await api.post('/api/tickets').send({ ...baseBody, runoCallId: Number(callOtherEmp.id) });
    if (unauthCallRes.status !== 403) throw new Error(`Expected 403 got ${unauthCallRes.status}: ${JSON.stringify(unauthCallRes.body)}`);

    // Mismatched customer -> 409, zero tickets
    await api.post('/api/tickets').send({
      ...baseBody,
      customerId: Number(custB.id),
      siteId: Number(siteB.id),
      contactId: Number(contactB.id),
      runoCallId: Number(callA.id),
    }).expect(409);

    expect((await pool.query(`SELECT count(*)::int as c FROM tickets`)).rows[0].c).toBe(0);

    // Concurrent creation requests for the SAME Runo call -> exactly 1 succeeds (201), 1 conflicts (409)
    const [r1, r2] = await Promise.all([
      api.post('/api/tickets').send({ ...baseBody, runoCallId: Number(callA.id) }),
      api.post('/api/tickets').send({ ...baseBody, runoCallId: Number(callA.id) }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const ticketCount = (await pool.query(`SELECT count(*)::int as c FROM tickets`)).rows[0].c;
    expect(ticketCount).toBe(1);
    const linked = (await pool.query(`SELECT linked_ticket_id FROM runo_call_follow_ups WHERE call_id = $1`, [callA.id])).rows[0];
    expect(Number(linked?.linked_ticket_id)).toBe(Number(r1.status === 201 ? r1.body.id : r2.body.id));

    // Normal Work Order creation without runoCallId still succeeds
    await api.post('/api/tickets').send({ ...baseBody, subject: 'Normal WO without call' }).expect(201);
    expect((await pool.query(`SELECT count(*)::int as c FROM tickets`)).rows[0].c).toBe(2);
  });

  it('caches Runo user directory without auto-creating logins and guards manual mapping overwrites', async () => {
    const { app } = testApp();
    const adminUser = await makeUser('dir-admin', 'test-pass-123', true, 'Admin');
    const empUser = await makeUser('dir-emp', 'test-pass-123', true, 'Read Only');
    const usersBefore = (await pool.query(`SELECT count(*)::int as c FROM users`)).rows[0].c;

    const synced = await syncRunoUserDirectory(db, [
      { userId: 'runo-dir-1', name: 'Runo Agent One', phoneNumber: '9800001001', email: 'one@example.test', process: ['Support'] },
      { userId: 'runo-dir-2', name: 'Runo Agent Two', phoneNumber: '9800001002' },
    ]);
    expect(synced.upserted).toBe(2);
    // Repeated sync is idempotent and never creates HelpDesk users or grants permissions
    await syncRunoUserDirectory(db, [
      { userId: 'runo-dir-1', name: 'Runo Agent One Updated', phoneNumber: '9800001001' },
    ]);
    expect((await db.select().from(runoUserDirectory))).toHaveLength(2);
    expect((await pool.query(`SELECT count(*)::int as c FROM users`)).rows[0].c).toBe(usersBefore);
    expect(await db.select().from(docPermissions).where(eq(docPermissions.doctype, 'Call Management'))).toEqual([]);

    const empApi = await loggedIn(app, 'dir-emp');
    await empApi.get('/api/runo/directory').expect(403);
    await empApi.put('/api/runo/mappings/runo-dir-1').send({ userId: empUser.id }).expect(403);
    await empApi.post('/api/runo/directory/sync').expect(403);

    const adminApi = await loggedIn(app, 'dir-admin');
    const dirRes = await adminApi.get('/api/runo/directory').expect(200);
    expect(dirRes.body.items).toHaveLength(2);
    // Disabled integration refuses live sync with 409 and zero outbound calls
    await adminApi.post('/api/runo/directory/sync').expect(409);

    // First mapping succeeds; second without overwrite returns 409; explicit overwrite succeeds
    await adminApi.put('/api/runo/mappings/runo-dir-1').send({ userId: empUser.id }).expect(200);
    await adminApi.put('/api/runo/mappings/runo-dir-1').send({ userId: adminUser.id }).expect(409);
    await adminApi.put('/api/runo/mappings/runo-dir-1').send({ userId: adminUser.id, overwrite: true }).expect(200);
  });
});
