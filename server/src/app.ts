import type { LystlocFetch } from './performance/lystloc-adapter.js';
import compression from 'compression';
import { kickWoSync } from './erpnext/wo-sync.js';
import connectPgSimple from 'connect-pg-simple';
import { configurePush, type PushSender } from './notifications/notifications.service.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import session from 'express-session';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import type { FetchFn } from './erpnext/client.js';
import { HttpError } from './lib/errors.js';
import { apiRoutes } from './routes.js';
import type { RoutingFetch } from './maps/routing.js';
import { configureMail, type MailSender } from './communications/comms.service.js';

export type AppDeps = {
  db: Db;
  pool: pg.Pool;
  config: Config;
  erpnextFetch?: FetchFn; // tests pass a fake ERPNext here
  erpnextSleep?: (ms: number) => Promise<void>; // tests skip the retry wait
  webDist?: string; // built React screens
  pushSender?: PushSender; // tests only
  routingFetch?: RoutingFetch; // tests pass a fake road-distance server
  mailSender?: MailSender; // tests only
  lystlocFetch?: LystlocFetch; // tests: a fake Lystloc
};

export function createApp({ db, pool, config, erpnextFetch, erpnextSleep, webDist = 'dist/web', pushSender, routingFetch, mailSender, lystlocFetch }: AppDeps) {
  // Phone notifications: real Web Push with the VAPID keys, or a fake in tests
  configurePush(config.vapid, pushSender);
  // Email: SMTP from .env, or a fake in tests
  configureMail(config.mail, mailSender);
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  // Map tiles (OpenStreetMap) need the site address in the Referer header, else they show "Access blocked"
  // gzip text answers (scripts, styles, JSON): the first load is about 70% smaller
  app.use(compression({ threshold: 1024 }));
  app.use((_req, res, next) => {
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Email bodies (rich text) may be larger than other forms
  const smallJson = express.json({ limit: '100kb' });
  const emailJson = express.json({ limit: '2mb' });
  app.use((req, res, next) => (/^\/api\/customers\/\d+\/email$|^\/api\/settings\/company\/logo\/|^\/api\/service-reports\/\d+\/signatures\//.test(req.path) ? emailJson : smallJson)(req, res, next));

  const PgStore = connectPgSimple(session);
  app.use(
    session({
      name: 'hdp.sid',
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      store: config.env === 'test' ? undefined : new PgStore({ pool, createTableIfMissing: true }),
      cookie: { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: 8 * 60 * 60 * 1000 },
    }),
  );

  // Cross-site request guard: every change must come from our own screens,
  // which add this header. Another site's form or link cannot set it.
  app.use('/api', (req, _res, next) => {
    // Integrations sign in with an API key, not a cookie, so the header is not needed
    if (req.method !== 'GET' && !req.path.startsWith('/integrations/') && req.get('X-Requested-With') !== 'HelpDeskPro') {
      throw new HttpError(403, 'Request blocked: missing X-Requested-With header.');
    }
    next();
  });

  app.get('/api/health', async (_req, res) => {
    await pool.query('select 1');
    res.json({ ok: true });
  });

  // ERPNext work order sync: a change to work orders, visits, reports or feedback wakes the sync worker
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && /^\/(tickets|calls|service-reports|feedback|public)/.test(req.path)) {
      res.on('finish', () => {
        if (res.statusCode < 400) kickWoSync();
      });
    }
    next();
  });
  app.use('/api', apiRoutes(db, config, erpnextFetch, erpnextSleep, routingFetch, lystlocFetch));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));

  // React screens (production build). In development, Vite serves them.
  const webDir = path.resolve(webDist);
  if (existsSync(path.join(webDir, 'index.html'))) {
    app.get(['/sw.js', '/manifest.webmanifest'], (req, res, next) => {
      res.setHeader('Cache-Control', 'no-cache');
      next();
    });
    app.use(express.static(webDir, { index: false, maxAge: '1h', setHeaders: (res, file) => {
          if (file.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
          // Built files carry a content hash in their name: safe to keep for a year
          else if (/[\\/]assets[\\/]/.test(file)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } }));
    app.get('/{*page}', (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, ...(err.fields ? { fields: err.fields } : {}), ...(err.data ?? {}) });
      return;
    }
    if ((err as { type?: string }).type === 'entity.too.large') {
      res.status(413).json({ error: `The file is larger than ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.`, fields: { file: `The file is larger than ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.` } });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'The request body is not valid JSON.' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server. It has been logged.' });
  });

  return app;
}
