// Test-only helper. Refuse any database except withSmokeApi's local random schema.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function promoteTestAdmin(schemaUrl, userId) {
  const url = new URL(schemaUrl);
  const schema = url.searchParams.get('schema');
  if (url.protocol !== 'postgresql:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/agenthub_smoke' || !/^smoke_[0-9a-f]{32}$/.test(schema ?? '') ||
      [...url.searchParams.keys()].some((key) => key !== 'schema') ||
      url.searchParams.getAll('schema').length !== 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
    throw new Error('Refusing to promote outside the isolated smoke database/schema');
  }
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('./admin-promote.mjs', import.meta.url)),
      '--user-id', userId, '--operator', 'isolated-test', '--confirm-promote'], {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        AGENTHUB_PSQL_BIN: process.env.AGENTHUB_PSQL_BIN,
        AGENTHUB_ADMIN_DATABASE_URL: schemaUrl,
      },
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, windowsHide: true,
    });
  } catch {
    throw new Error('Isolated administrator fixture could not be prepared');
  }
}
