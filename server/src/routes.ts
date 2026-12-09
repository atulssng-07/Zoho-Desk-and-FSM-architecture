import { Router, type Request } from 'express';
import { z } from 'zod';
import { requireLogin, toPublicUser, verifyLogin } from './auth/auth.js';
import type { Config } from './config.js';
import { createContact, makePrimary, removeContact, updateContact } from './customers/contacts.service.js';
import { getCustomerWithContacts, listCustomers } from './customers/customers.service.js';
import type { Db } from './db/client.js';
import { CUSTOMER_STATUSES } from './db/schema.js';
import type { FetchFn } from './erpnext/client.js';
import { latestSyncLog, runErpnextSync } from './erpnext/sync.js';
import { HttpError, invalid, notFound } from './lib/errors.js';

/** Route ids must be positive whole numbers; anything else is "not found". */
function id(req: Request, name: string, what: string): number {
  const value = req.params[name];
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) throw notFound(what);
  return Number(value);
}

const loginSchema = z.object({ username: z.string().min(1).max(80), password: z.string().min(1).max(200) });

const listQuerySchema = z.object({
  q: z.string().max(100).optional(),
  status: z.enum(CUSTOMER_STATUSES).optional().or(z.literal('').transform(() => undefined)),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

export function apiRoutes(
  db: Db,
  config: Config,
  erpnextFetch?: FetchFn,
  erpnextSleep?: (ms: number) => Promise<void>,
) {
  const api = Router();

  // --- Login (open) -------------------------------------------------------
  api.post('/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Enter username and password.');

    const user = await verifyLogin(db, parsed.data.username, parsed.data.password);
    if (!user) throw new HttpError(401, 'Username or password is wrong.');

    // New session id on login, so an old cookie can never be reused
    await new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.userId = user.id;
    res.json({ user: toPublicUser(user) });
  });

  api.post('/auth/logout', (req, res) => {
    req.session.destroy(() => res.json({ ok: true }));
  });

  // --- Everything below needs a login ------------------------------------
  api.use(requireLogin(db));

  api.get('/auth/me', (req, res) => {
    res.json({ user: toPublicUser(req.user!) });
  });

  // 1.1 Customer (parent): read-only
  api.get('/customers', async (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw invalid(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), 'Invalid value.'])));
    }
    res.json(await listCustomers(db, { ...parsed.data, pageSize: 25 }));
  });

  api.get('/customers/:customerId', async (req, res) => {
    res.json(await getCustomerWithContacts(db, id(req, 'customerId', 'Customer')));
  });

  api.post('/sync/erpnext', async (_req, res) => {
    const result = await runErpnextSync(db, config.erpnext, {}, erpnextFetch, erpnextSleep);
    if (!result.configured) {
      throw new HttpError(400, 'ERPNext is not configured. Add ERPNEXT_API_KEY and ERPNEXT_API_SECRET to .env.');
    }
    res.json(result);
  });

  api.get('/sync/erpnext/latest', async (_req, res) => {
    res.json({ customers: await latestSyncLog(db, 'customers'), contacts: await latestSyncLog(db, 'contacts') });
  });

  // 1.2 Contact (child): always inside its customer
  api.post('/customers/:customerId/contacts', async (req, res) => {
    const contact = await createContact(db, id(req, 'customerId', 'Customer'), req.body, req.user!.id);
    res.status(201).json(contact);
  });

  api.put('/customers/:customerId/contacts/:contactId', async (req, res) => {
    const contact = await updateContact(
      db,
      id(req, 'customerId', 'Customer'),
      id(req, 'contactId', 'Contact'),
      req.body,
      req.user!.id,
    );
    res.json(contact);
  });

  api.delete('/customers/:customerId/contacts/:contactId', async (req, res) => {
    await removeContact(db, id(req, 'customerId', 'Customer'), id(req, 'contactId', 'Contact'), req.user!.id);
    res.status(204).end();
  });

  api.post('/customers/:customerId/contacts/:contactId/primary', async (req, res) => {
    res.json(await makePrimary(db, id(req, 'customerId', 'Customer'), id(req, 'contactId', 'Contact'), req.user!.id));
  });

  return api;
}
