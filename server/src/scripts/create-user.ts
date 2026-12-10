/**
 * npm run create-user -- --username nitin --name "Nitin Jain" --admin
 * npm run create-user -- --username saniya --name "Saniya" --role "Service Coordinator"
 * Asks for the password (or set HDP_PASSWORD for scripts).
 * Run it again for an existing username to reset the password.
 */
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { hashPassword } from '../auth/auth.js';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/client.js';
import { ROLES, users, type Role } from '../db/schema.js';

const { values } = parseArgs({
  options: {
    username: { type: 'string' },
    name: { type: 'string', default: '' },
    admin: { type: 'boolean', default: false },
    role: { type: 'string' },
  },
});

const username = (values.username ?? '').trim().toLowerCase();
if (!/^[a-z0-9._@-]{3,80}$/.test(username)) {
  console.error('Give --username (3-80 letters, digits, . _ - @), e.g. npm run create-user -- --username nitin');
  process.exit(1);
}

const role: Role | undefined = values.admin ? 'Admin' : (values.role as Role | undefined);
if (role && !(ROLES as readonly string[]).includes(role)) {
  console.error(`--role must be one of: ${ROLES.join(', ')}`);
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
    .values({ username, fullName: values.name ?? '', passwordHash, role: role ?? 'Support Agent', email: username.includes('@') ? username : null })
    .onConflictDoUpdate({
      target: users.username,
      set: { passwordHash, fullName: values.name || undefined, role: role ?? undefined, isActive: true, updatedAt: new Date() },
    });
  console.log(`User "${username}" is ready.`);
} finally {
  await pool.end();
}
