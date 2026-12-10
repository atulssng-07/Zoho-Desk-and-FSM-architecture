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
import { eq } from 'drizzle-orm';
import { roles, userRoles, users } from '../db/schema.js';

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

const roleName: string | undefined = values.admin ? 'Admin' : values.role;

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
  const [role] = roleName ? await db.select().from(roles).where(eq(roles.name, roleName)).limit(1) : [];
  if (roleName && !role) {
    const all = await db.select({ name: roles.name }).from(roles);
    console.error(`No role "${roleName}". Roles: ${all.map((r) => r.name).join(', ')}`);
    process.exitCode = 1;
  } else {
    const [user] = await db
      .insert(users)
      .values({ username, fullName: values.name ?? '', passwordHash, email: username.includes('@') ? username : null })
      .onConflictDoUpdate({ target: users.username, set: { passwordHash, fullName: values.name || undefined, isActive: true, updatedAt: new Date() } })
      .returning();
    if (role) await db.insert(userRoles).values({ userId: user!.id, roleId: role.id }).onConflictDoNothing();
    const has = await db.select({ name: roles.name }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId)).where(eq(userRoles.userId, user!.id));
    console.log(`User "${username}" is ready. Roles: ${has.map((r) => r.name).join(', ') || 'none (give a role with --role or on the Users screen)'}.`);
  }
} finally {
  await pool.end();
}
