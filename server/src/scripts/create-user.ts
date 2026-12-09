/**
 * npm run create-user -- --username nitin --name "Nitin Jain" --admin
 * Asks for the password (or set HDP_PASSWORD for scripts).
 * Run it again for an existing username to reset the password.
 */
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { hashPassword } from '../auth/auth.js';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/client.js';
import { users } from '../db/schema.js';

const { values } = parseArgs({
  options: {
    username: { type: 'string' },
    name: { type: 'string', default: '' },
    admin: { type: 'boolean', default: false },
  },
});

const username = (values.username ?? '').trim().toLowerCase();
if (!/^[a-z0-9._-]{3,80}$/.test(username)) {
  console.error('Give --username (3-80 letters, digits, . _ -), e.g. npm run create-user -- --username nitin');
  process.exit(1);
}

let password = process.env.HDP_PASSWORD ?? '';
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  password = await rl.question('Password (min 10 characters): ');
  rl.close();
}
if (password.length < 10) {
  console.error('Password must be at least 10 characters.');
  process.exit(1);
}

const { db, pool } = createDatabase(loadConfig().databaseUrl);
try {
  const passwordHash = await hashPassword(password);
  await db
    .insert(users)
    .values({ username, fullName: values.name ?? '', passwordHash, isAdmin: values.admin ?? false })
    .onConflictDoUpdate({
      target: users.username,
      set: { passwordHash, fullName: values.name || undefined, isAdmin: values.admin, isActive: true, updatedAt: new Date() },
    });
  console.log(`User "${username}" is ready.`);
} finally {
  await pool.end();
}
