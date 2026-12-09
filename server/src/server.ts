import { createApp } from './app.js';
import { assertSessionSecret, loadConfig } from './config.js';
import { createDatabase } from './db/client.js';

const config = loadConfig();
assertSessionSecret(config);
const { db, pool } = createDatabase(config.databaseUrl);
const app = createApp({ db, pool, config });

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`HelpDesk Pro listening on http://0.0.0.0:${config.port}`);
});

const shutdown = () => {
  server.close(() => void pool.end().then(() => process.exit(0)));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
