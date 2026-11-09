// Explicit offline administration only; psql receives credentials in its environment, never arguments.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const valid = args.length === 5 && args[0] === '--user-id' && args[2] === '--operator' &&
  args[4] === '--confirm-promote' && /^[A-Za-z0-9_-]{1,128}$/.test(args[1]) &&
  /^[A-Za-z0-9_.@-]{1,128}$/.test(args[3]);
if (!valid || !process.env.AGENTHUB_ADMIN_DATABASE_URL) {
  console.error('Usage: set AGENTHUB_ADMIN_DATABASE_URL explicitly, then run node scripts/admin-promote.mjs --user-id USER_ID --operator OPERATOR --confirm-promote');
  process.exit(1);
}
let url;
try {
  url = new URL(process.env.AGENTHUB_ADMIN_DATABASE_URL);
  const supported = new Set(['schema', 'sslmode']);
  const schema = url.searchParams.get('schema') ?? 'public';
  if (url.protocol !== 'postgresql:' || !url.hostname || !url.pathname.slice(1) || url.hash ||
      [...url.searchParams.keys()].some((key) => !supported.has(key)) ||
      [...supported].some((key) => url.searchParams.getAll(key).length > 1) ||
      !/^[a-z_][a-z0-9_]{0,62}$/.test(schema) ||
      (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname) && url.searchParams.get('sslmode') !== 'verify-full') ||
      (url.searchParams.has('sslmode') && !['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(url.searchParams.get('sslmode')))) {
    throw new Error('Invalid database URL');
  }
} catch {
  console.error('Invalid database URL. Schema must use lowercase ASCII letters, digits or underscores; remote hosts require sslmode=verify-full.');
  process.exit(1);
}
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432',
  PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
  PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGCONNECT_TIMEOUT: '10',
  PGOPTIONS: `-c search_path=${url.searchParams.get('schema') ?? 'public'} -c lock_timeout=3000 -c statement_timeout=5000`,
};
if (url.searchParams.has('sslmode')) env.PGSSLMODE = url.searchParams.get('sslmode');
const sql = `BEGIN;
WITH target AS (
  SELECT id, role FROM users WHERE id = :'user_id' AND status = 'ACTIVE' FOR UPDATE
), changed AS (
  UPDATE users AS u SET role = 'ADMIN' FROM target t WHERE u.id = t.id
  RETURNING u.id, t.role AS previous_role
), logged AS (
  INSERT INTO audit_logs (id, action, resource_type, resource_id, metadata_json, created_at)
  SELECT :'audit_id', 'admin.offline_promote', 'user', id,
         jsonb_build_object('operator', :'operator', 'previousRole', previous_role::text, 'newRole', 'ADMIN'), now()
  FROM changed RETURNING id
)
SELECT count(*) FROM logged;
COMMIT;
`;
const result = spawnSync(process.env.AGENTHUB_PSQL_BIN || 'psql', [
  '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-v', `user_id=${args[1]}`,
  '-v', `operator=${args[3]}`, '-v', `audit_id=admin_${randomUUID()}`,
], { input: sql, env, encoding: 'utf8', windowsHide: true, timeout: 15000 });
// Never echo database or libpq errors: they may contain connection information.
if (result.error || result.status !== 0 || result.stdout.trim() !== '1') {
  console.error('Administrator operation was not confirmed; inspect the audit log before retrying.');
  process.exit(1);
}
console.log('Administrator operation recorded.');
