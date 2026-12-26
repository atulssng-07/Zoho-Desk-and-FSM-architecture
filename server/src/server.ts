import { createApp } from './app.js';
import { assertSessionSecret, loadConfig } from './config.js';
import { createDatabase, runMigrations } from './db/client.js';
import { deleteOldLocations } from './maps/tracking.service.js';
import { deleteOldCheckins, syncErpnextCheckins, syncLystlocCheckins } from './performance/checkins.service.js';
import { getPerfSettings } from './performance/settings.js';
import { refreshAttendance, saveAttendance, syncLiveTracking, syncLystlocCustomers } from './lystloc/lystloc.service.js';
import { appSettings } from './db/schema.js';
import { runWoSync, setWoSyncKick } from './erpnext/wo-sync.js';

const config = loadConfig();
assertSessionSecret(config);
const { db, pool } = createDatabase(config.databaseUrl);
// Apply new database changes before serving (safe to repeat), so a "git pull + restart" never runs new code on an old database
await runMigrations(db);
const app = createApp({ db, pool, config });

const listenHost = process.env.HOST?.trim() || '0.0.0.0';
const server = app.listen(config.port, listenHost, () => {
  console.log(`HelpDesk Pro listening on http://${listenHost}:${config.port}`);
});

// GPS points are kept LOCATION_KEEP_DAYS days (default 90): clean up once a day
const cleanup = () => {
  deleteOldLocations(db, config.maps.keepDays)
    .then((n) => n && console.log(`Removed ${n} GPS points older than ${config.maps.keepDays} days`))
    .catch((err) => console.error('GPS cleanup failed:', err));
  deleteOldCheckins(db)
    .then((n) => n && console.log(`Removed ${n} old Lystloc check-ins`))
    .catch((err) => console.error('Check-in cleanup failed:', err));
};

// Lystloc check-ins (Lystloc API or ERPNext Employee Checkin): every 15 minutes, per the chosen source
const checkinSync = async () => {
  try {
    const s = await getPerfSettings(db);
    if (!s.lystlocEnabled) return;
    let result: Record<string, unknown>;
    if (s.checkinSource === 'lystloc' && config.lystloc.apiKey) result = { source: 'lystloc', ...(await syncLystlocCheckins(db, config.lystloc, undefined, config.timezone, {}, (list, day) => saveAttendance(db, list, day, config.timezone))) };
    else if ((s.checkinSource === 'erpnext' || s.checkinSource === 'both') && config.erpnext.url && config.erpnext.apiKey) result = await syncErpnextCheckins(db, config.erpnext, undefined, undefined, config.timezone);
    else return;
    const value = JSON.stringify({ at: new Date().toISOString(), by: null, ...result });
    await db.insert(appSettings).values({ key: 'perf_last_checkin_sync', value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
  } catch (err) {
    console.error('Check-in sync failed:', err instanceof Error ? err.message : err);
  }
};
if (config.env !== 'test') {
  setTimeout(() => void checkinSync(), 90_000).unref();
  setInterval(() => void checkinSync(), 15 * 60_000).unref();
  // ERPNext work order sync (HelpDesk Pro → ERPNext Maintenance Visit): every 2 minutes and a few seconds after a change.
  // ERPNext being down never blocks work here: the worker retries with back-off.
  const woSync = () =>
    runWoSync({ db, erp: config.erpnext, tz: config.timezone })
      .then((r) => {
        if (r.processed) console.log(`ERPNext WO sync: ${r.created} created, ${r.linked} linked, ${r.updated} updated, ${r.failed} failed, ${r.skipped} skipped${r.stoppedBy ? ` (stopped: ${r.stoppedBy})` : ''}`);
      })
      .catch((err) => console.error('ERPNext WO sync failed:', err instanceof Error ? err.message : err));
  let woTimer: NodeJS.Timeout | null = null;
  setWoSyncKick(() => {
    if (woTimer) clearTimeout(woTimer);
    woTimer = setTimeout(() => {
      woTimer = null;
      void woSync();
    }, 5_000);
    woTimer.unref();
  });
  setTimeout(() => void woSync(), 45_000).unref();
  setInterval(() => void woSync(), 2 * 60_000).unref();
  setTimeout(cleanup, 60_000).unref();
  setInterval(cleanup, 24 * 60 * 60_000).unref();
}

const shutdown = () => {
  server.close(() => void pool.end().then(() => process.exit(0)));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// Lystloc API: live positions every N min (setting), today's attendance every 5 min, customers daily
if (config.env !== 'test' && config.lystloc.apiKey) {
  let liveBusy = false;
  let lastLive = 0;
  setInterval(() => {
    if (liveBusy) return;
    liveBusy = true;
    void (async () => {
      try {
        const s = await getPerfSettings(db);
        if (!s.lystlocEnabled || !s.livePollMin || Date.now() - lastLive < s.livePollMin * 60_000 - 5_000) return;
        lastLive = Date.now();
        await syncLiveTracking(db, config.lystloc);
      } catch (err) {
        console.error('Lystloc live tracking failed:', err instanceof Error ? err.message : err);
      } finally {
        liveBusy = false;
      }
    })();
  }, 60_000).unref();
  const attendance = async () => {
    try {
      const s = await getPerfSettings(db);
      if (s.lystlocEnabled) await refreshAttendance(db, config.lystloc, undefined, config.timezone);
    } catch (err) {
      console.error('Lystloc attendance failed:', err instanceof Error ? err.message : err);
    }
  };
  setTimeout(() => void attendance(), 30_000).unref();
  setInterval(() => void attendance(), 5 * 60_000).unref();
  const customersDaily = () => syncLystlocCustomers(db, config.lystloc).catch((err) => console.error('Lystloc customers failed:', err instanceof Error ? err.message : err));
  setTimeout(() => void customersDaily(), 120_000).unref();
  setInterval(() => void customersDaily(), 24 * 60 * 60_000).unref();
}
