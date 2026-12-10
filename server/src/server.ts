import { createApp } from './app.js';
import { assertSessionSecret, loadConfig } from './config.js';
import { createDatabase } from './db/client.js';
import { deleteOldLocations } from './maps/tracking.service.js';

const config = loadConfig();
assertSessionSecret(config);
const { db, pool } = createDatabase(config.databaseUrl);
const app = createApp({ db, pool, config });

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`HelpDesk Pro listening on http://0.0.0.0:${config.port}`);
});

// GPS points are kept LOCATION_KEEP_DAYS days (default 90): clean up once a day
const cleanup = () =>
  deleteOldLocations(db, config.maps.keepDays)
    .then((n) => n && console.log(`Removed ${n} GPS points older than ${config.maps.keepDays} days`))
    .catch((err) => console.error('GPS cleanup failed:', err));
setTimeout(cleanup, 60_000).unref();
setInterval(cleanup, 24 * 60 * 60_000).unref();

const shutdown = () => {
  server.close(() => void pool.end().then(() => process.exit(0)));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
