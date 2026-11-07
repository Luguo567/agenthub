import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dbPackage = createRequire(resolve(root, 'packages/db/package.json'));
const workspace = createRequire(resolve(root, 'package.json'));

export async function withSmokeApi(test) {
  if (process.env.SMOKE_RESET_DB === '1') {
    throw new Error('SMOKE_RESET_DB=1 has been removed. Use a dedicated SMOKE_DATABASE_URL.');
  }
  if (process.env.SMOKE_BASE_URL) {
    throw new Error('SMOKE_BASE_URL is no longer supported. Smoke starts its own local API.');
  }

  let database;
  try {
    database = new URL(process.env.SMOKE_DATABASE_URL ?? '');
  } catch {
    throw new Error('Set SMOKE_DATABASE_URL to a local PostgreSQL URL for the agenthub_smoke database.');
  }
  if (
    database.protocol !== 'postgresql:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) ||
    database.pathname !== '/agenthub_smoke' ||
    database.search ||
    database.hash
  ) {
    throw new Error('SMOKE_DATABASE_URL must target the local agenthub_smoke database without URL options.');
  }

  const port = Number(process.env.SMOKE_API_PORT ?? 3300);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 3000) {
    throw new Error('SMOKE_API_PORT must be an available port in 1024–65535 other than 3000.');
  }

  const schema = 'smoke_' + randomUUID().replaceAll('-', '');
  const maintenanceUrl = database.href;
  database.searchParams.set('schema', schema);
  const env = {
    ...process.env,
    DATABASE_URL: database.href,
    JWT_SECRET: randomBytes(32).toString('hex'),
    API_PORT: String(port),
    NODE_ENV: 'test',
  };
  delete env.GLM_API_KEY;
  const prisma = resolve(dirname(dbPackage.resolve('prisma/package.json')), 'build/index.js');
  const prismaSchema = resolve(root, 'packages/db/prisma/schema.prisma');
  const tsc = workspace.resolve('typescript/bin/tsc');
  const runNode = (args, input, childEnv = env) =>
    execFileSync(process.execPath, args, { cwd: root, env: childEnv, input, stdio: ['pipe', 'inherit', 'inherit'] });
  const runSql = (sql) =>
    runNode([prisma, 'db', 'execute', '--schema', prismaSchema, '--stdin'], sql, { ...env, DATABASE_URL: maintenanceUrl });

  // Only this process's newly created schema can be removed in cleanup.
  runSql('CREATE SCHEMA "' + schema + '";');
  let api;
  let apiClosed;
  try {
    runNode([prisma, 'migrate', 'deploy', '--schema', prismaSchema]);
    for (const project of ['packages/domain', 'packages/config', 'packages/db', 'apps/api']) {
      runNode([tsc, '-p', resolve(root, project, 'tsconfig.json')]);
    }

    api = spawn(process.execPath, [resolve(root, 'apps/api/dist/main.js')], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    });
    apiClosed = new Promise((done) => api.once('close', done));
    await waitForApi(api, port);
    await test('http://127.0.0.1:' + port + '/v1');
  } finally {
    if (api) {
      api.kill();
      await apiClosed;
    }
    runSql('DROP SCHEMA "' + schema + '" CASCADE;');
  }
}

function waitForApi(api, port) {
  const lines = createInterface({ input: api.stdout });
  return new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error('Smoke API did not start within 30 seconds.')), 30_000);
    api.once('close', (code) => {
      clearTimeout(timer);
      reject(new Error('Smoke API exited before startup (exit ' + code + '). Check SMOKE_API_PORT.'));
    });
    api.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    lines.on('line', (line) => {
      console.log(line);
      if (line.includes('"msg":"api_started"') && line.includes('"port":' + port + ',')) {
        clearTimeout(timer);
        done();
      }
    });
  });
}
