import { defineConfig } from 'drizzle-kit';

// `npm run db:generate` compares server/src/db/schema.ts with the
// migrations in drizzle/ and writes a new SQL migration for any change.
export default defineConfig({
  dialect: 'postgresql',
  schema: './server/src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
});
