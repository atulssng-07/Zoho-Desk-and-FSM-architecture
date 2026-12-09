/**
 * Database tables. After changing this file run `npm run db:generate`
 * to create the SQL migration in drizzle/.
 *
 * Every business table carries the audit columns from the spec:
 * created_by, updated_by, created_at, updated_at, and deleted_at
 * (soft delete: rows are never removed, only marked).
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

// Login users. Roles arrive with module 1.13; for now: admin or not.
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  username: varchar('username', { length: 80 }).notNull().unique(),
  fullName: varchar('full_name', { length: 140 }).notNull().default(''),
  passwordHash: text('password_hash').notNull(),
  isAdmin: boolean('is_admin').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});

const audit = {
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
};

export const CUSTOMER_STATUSES = ['Active', 'Blocked'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

/** 1.1 Customer: read-only here, written only by the ERPNext sync. */
export const customers = pgTable(
  'customers',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    customerName: varchar('customer_name', { length: 255 }).notNull(),
    erpnextId: varchar('erpnext_id', { length: 255 }).notNull().unique(),
    customerGroup: varchar('customer_group', { length: 140 }).notNull().default(''),
    gstin: varchar('gstin', { length: 15 }).notNull().default(''),
    billingAddress: text('billing_address').notNull().default(''),
    status: varchar('status', { length: 20 }).$type<CustomerStatus>().notNull().default('Active'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    ...audit,
  },
  (t) => [
    index('customers_name_idx').on(t.customerName),
    index('customers_status_idx').on(t.status),
    index('customers_deleted_at_idx').on(t.deletedAt),
    check('customers_status_check', sql`${t.status} in ('Active', 'Blocked')`),
  ],
);

/** 1.2 Contact: child of Customer. From ERPNext (erpnext_id set) or added here. */
export const contacts = pgTable(
  'contacts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    contactName: varchar('contact_name', { length: 140 }).notNull(),
    customerId: bigint('customer_id', { mode: 'number' })
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    // Becomes a link to Site when module 1.3 is built
    siteId: bigint('site_id', { mode: 'number' }),
    designation: varchar('designation', { length: 140 }).notNull().default(''),
    mobile: varchar('mobile', { length: 20 }).notNull().default(''),
    whatsapp: varchar('whatsapp', { length: 20 }).notNull().default(''),
    email: varchar('email', { length: 140 }).notNull().default(''),
    isPrimary: boolean('is_primary').notNull().default(false),
    erpnextId: varchar('erpnext_id', { length: 255 }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    ...audit,
  },
  (t) => [
    index('contacts_customer_idx').on(t.customerId),
    index('contacts_mobile_idx').on(t.mobile),
    index('contacts_site_idx').on(t.siteId),
    // An ERPNext contact can be linked to several customers there,
    // so the same erpnext_id may appear once per customer here.
    uniqueIndex('contacts_erpnext_id_per_customer')
      .on(t.erpnextId, t.customerId)
      .where(sql`${t.erpnextId} is not null`),
    // The database itself refuses a second primary contact.
    uniqueIndex('contacts_one_primary_per_customer')
      .on(t.customerId)
      .where(sql`${t.isPrimary} and ${t.deletedAt} is null`),
  ],
);

/** One row per sync run with ERPNext: when, what changed, why it failed. */
export const syncLogs = pgTable(
  'sync_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    source: varchar('source', { length: 30 }).notNull().default('erpnext'),
    entity: varchar('entity', { length: 30 }).notNull(), // customers | contacts
    mode: varchar('mode', { length: 15 }).notNull(), // incremental | full
    status: varchar('status', { length: 15 }).notNull().default('running'), // running | success | failed
    createdCount: integer('created_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    message: text('message').notNull().default(''),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('sync_logs_lookup_idx').on(t.source, t.entity, t.status)],
);

export type User = typeof users.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type SyncLog = typeof syncLogs.$inferSelect;
