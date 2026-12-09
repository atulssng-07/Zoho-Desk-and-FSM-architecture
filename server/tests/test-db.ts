export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://helpdesk:helpdesk@127.0.0.1:5432/helpdesk_test';

/** Tests empty every table, so refuse any database not named *_test. */
export function assertTestDatabase(url: string) {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run tests on database "${name}". TEST_DATABASE_URL must point to a database whose name ends in _test.`);
  }
}
