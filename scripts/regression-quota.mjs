/** Isolated per-user quota concurrency regression. Requires withSmokeApi's dedicated local database. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withSmokeApi } from './smoke-api.mjs';

const example = JSON.parse(readFileSync(fileURLToPath(new URL('../apps/web/src/app/studio/agents/new/example-manifest.json', import.meta.url)), 'utf8'));
const events = resolve(tmpdir(), `quota-events-${randomUUID()}.log`);
const gate = resolve(tmpdir(), `quota-gate-${randomUUID()}`);
const catalogEvents = resolve(tmpdir(), `quota-catalog-events-${randomUUID()}.log`);
const delistGate = resolve(tmpdir(), `quota-delist-gate-${randomUUID()}`);
process.env.MOCK_EXECUTOR_EVENTS_FILE = events;
process.env.MOCK_RUN_TX_GATE_FILE = gate;
process.env.MOCK_CATALOG_EVENTS_FILE = catalogEvents;
process.env.MOCK_DELIST_TX_GATE_FILE = delistGate;
process.env.MOCK_CHAT_DELAY_MS = '1500';
await writeFile(gate, 'release');
await writeFile(delistGate, 'release');

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const eventLines = (file = events) => { try { return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } };
const count = (kind, actor, file = events) => eventLines(file).filter((line) => line.startsWith(kind + ':') && line.split(':')[2] === actor).length;
async function event(kind, actor, baseline, file = events) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const matches = eventLines(file).filter((line) => line.startsWith(kind + ':') && line.split(':')[2] === actor);
    if (matches.length > baseline) return Number(matches.at(-1).split(':')[1]);
    await sleep(20);
  }
  throw new Error(`event timeout: ${kind}`);
}
async function blocked(waiter, holder) {
  assert.ok(Number.isInteger(waiter) && waiter > 0 && Number.isInteger(holder) && holder > 0 && waiter !== holder);
  const u = new URL(process.env.SMOKE_DATABASE_URL);
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  u.username = ''; u.password = '';
  const query = `SELECT count(*) FROM pg_stat_activity WHERE datname = 'agenthub_smoke' AND pid = ${waiter} AND wait_event_type = 'Lock' AND ${holder} = ANY(pg_blocking_pids(pid))`;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    let result;
    try {
      result = execFileSync(process.env.AGENTHUB_PSQL_BIN || 'psql', [
        '-X', '-v', 'ON_ERROR_STOP=1', '--dbname', u.href, '-tAc', query,
      ], { env: { ...env, PGOPTIONS: '-c statement_timeout=5000 -c lock_timeout=3000' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 12000 }).trim();
    }
    catch { throw new Error('isolated lock observation failed'); }
    if (result === '1') return;
    assert.equal(result, '0');
    await sleep(25);
  }
  throw new Error('expected quota row lock wait not observed');
}
const guarded = (p) => { p.catch(() => {}); return p; };
function updateTestUser(schemaUrl, userId, operation) {
  const u = new URL(schemaUrl);
  const schema = u.searchParams.get('schema');
  assert.match(schema ?? '', /^smoke_[0-9a-f]{32}$/);
  assert.match(userId, /^[a-z0-9]+$/);
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  u.username = ''; u.password = ''; u.search = '';
  const change = { admin: "role = 'ADMIN'", suspend: "status = 'SUSPENDED'" }[operation];
  assert.ok(change);
  try {
    const result = execFileSync(process.env.AGENTHUB_PSQL_BIN || 'psql', [
      '-X', '--dbname', u.href, '-v', 'ON_ERROR_STOP=1', '-tAc', `UPDATE users SET ${change} WHERE id = '${userId}'`,
    ], { env: { ...env, PGOPTIONS: `-c search_path=${schema} -c statement_timeout=5000 -c lock_timeout=3000` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 12000 }).trim();
    assert.equal(result, 'UPDATE 1');
  } catch { throw new Error('isolated test-user setup failed'); }
}
async function account(base, label, adminSchemaUrl) {
  const email = `${label}-${randomUUID()}@example.com`;
  const password = 'local-mock-test-password';
  const registration = await fetch(`${base}/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, display_name: label }) });
  assert.equal(registration.status, 201);
  const user = await registration.json();
  if (adminSchemaUrl) updateTestUser(adminSchemaUrl, user.id, 'admin');
  const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  assert.equal(response.status, 201);
  const login = await response.json();
  return { id: user.id, headers: { 'content-type': 'application/json', authorization: `Bearer ${login.access_token}` } };
}
async function agent(base, user) {
  const response = await fetch(`${base}/agents`, { method: 'POST', headers: user.headers, body: JSON.stringify({ manifest: { ...example, slug: `quota-${randomUUID()}` } }) });
  assert.equal(response.status, 201);
  return (await response.json()).currentVersion.id;
}
function run(base, user, version) {
  return fetch(`${base}/runs`, { method: 'POST', headers: user.headers, body: JSON.stringify({ agent_version_id: version, input: { instrument: 'piano', student_level: 'beginner', available_minutes: 30 } }) });
}
const authOnly = (user) => ({ authorization: user.headers.authorization });
async function publishedAgent(base, owner, admin) {
  const response = await fetch(`${base}/agents`, { method: 'POST', headers: owner.headers, body: JSON.stringify({ manifest: { ...example, slug: `quota-delist-${randomUUID()}` } }) });
  assert.equal(response.status, 201);
  const created = await response.json();
  const version = created.currentVersion.id;
  assert.equal((await fetch(`${base}/agent-versions/${version}/submit-review`, { method: 'POST', headers: authOnly(owner) })).status, 201);
  assert.equal((await fetch(`${base}/agent-versions/${version}/publish`, { method: 'POST', headers: authOnly(admin) })).status, 201);
  return { id: created.id, version };
}

try {
  process.env.RUN_MAX_CONCURRENT_PER_USER = '1';
  process.env.RUN_DAILY_QUOTA = '20';
  await withSmokeApi(async (base, schemaUrl) => {
    const a = await account(base, 'quota-a');
    const b = await account(base, 'quota-b');
    const firstAgent = await agent(base, a);
    const secondAgent = await agent(base, a);
    const otherAgent = await agent(base, b);
    const aLockBase = count('quota-tx-locked', a.id);
    const bLockBase = count('quota-tx-locked', b.id);
    await rm(gate, { force: true });
    try {
      const first = guarded(run(base, a, firstAgent));
      const holder = await event('quota-tx-locked', a.id, aLockBase);
      const independent = guarded(run(base, b, otherAgent));
      await event('quota-tx-locked', b.id, bLockBase);
      const waitBase = count('quota-tx-waiting', a.id);
      const second = guarded(run(base, a, secondAgent));
      const waiter = await event('quota-tx-waiting', a.id, waitBase);
      await blocked(waiter, holder);
      console.log('PASS same-user requests on different agents wait on the same quota lock');
      console.log('PASS different user can acquire its own quota lock while first is held');
      await writeFile(gate, 'release');
      const [r1, r2, rb] = await Promise.all([first, second, independent]);
      assert.equal(r1.status, 202); assert.equal(r2.status, 429); assert.equal(rb.status, 202);
      assert.equal((await r2.json()).error?.code, 'RATE_LIMITED');
      console.log('PASS one active run admitted per user; independent user admitted');
    } finally { await writeFile(gate, 'release'); }
  });

  process.env.RUN_MAX_CONCURRENT_PER_USER = '10';
  process.env.RUN_DAILY_QUOTA = '2';
  await withSmokeApi(async (base, schemaUrl) => {
    const a = await account(base, 'quota-daily');
    const v1 = await agent(base, a);
    const v2 = await agent(base, a);
    const v3 = await agent(base, a);
    const responses = await Promise.all([run(base, a, v1), run(base, a, v2), run(base, a, v3)]);
    const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [202, 202, 429]);
    const denied = responses.find((r) => r.status === 429);
    assert.equal((await denied.json()).error?.code, 'RATE_LIMITED');
    console.log('PASS concurrent submissions cannot exceed rolling 24-hour quota');
    const suspended = await account(base, 'quota-suspended');
    const suspendedVersion = await agent(base, suspended);
    updateTestUser(schemaUrl, suspended.id, 'suspend');
    assert.equal((await run(base, suspended, suspendedVersion)).status, 401);
    console.log('PASS suspended account cannot create a run with its previously issued token');
  });

  process.env.RUN_MAX_CONCURRENT_PER_USER = '1';
  process.env.RUN_DAILY_QUOTA = '20';
  await withSmokeApi(async (base, schemaUrl) => {
    const a = await account(base, 'delist-a');
    const b = await account(base, 'delist-b');
    const admin = await account(base, 'delist-admin', schemaUrl);
    const first = await publishedAgent(base, a, admin);
    const second = await publishedAgent(base, b, admin);
    const runLockBase = count('run-tx-locked', first.version);
    await rm(gate, { force: true });
    try {
      const running = guarded(run(base, a, first.version));
      const holder = await event('run-tx-locked', first.version, runLockBase);
      const waitBase = count('delist-tx-waiting', first.id, catalogEvents);
      const delisting = guarded(fetch(`${base}/agents/${first.id}/delist`, { method: 'POST', headers: authOnly(admin) }));
      const waiter = await event('delist-tx-waiting', first.id, waitBase, catalogEvents);
      await blocked(waiter, holder);
      await writeFile(gate, 'release');
      const [started, delisted] = await Promise.all([running, delisting]);
      assert.equal(started.status, 202); assert.equal(delisted.status, 200);
      const startedRun = await started.json();
      const finishDeadline = Date.now() + 15000;
      let done = false;
      while (Date.now() < finishDeadline) {
        const view = await fetch(`${base}/runs/${startedRun.id}`, { headers: a.headers }).then((r) => r.json());
        if (view.executor_done === true && view.status === 'succeeded') { done = true; break; }
        await sleep(50);
      }
      assert.ok(done, 'admitted run did not finish');
      assert.equal((await run(base, a, first.version)).status, 403);
      console.log('PASS quota lock followed by agent lock and delist serializes without deadlock');

      const delistLockBase = count('delist-tx-locked', second.id, catalogEvents);
      await rm(delistGate, { force: true });
      const reverseDelist = guarded(fetch(`${base}/agents/${second.id}/delist`, { method: 'POST', headers: authOnly(admin) }));
      const delistHolder = await event('delist-tx-locked', second.id, delistLockBase, catalogEvents);
      const runWaitBase = count('run-tx-waiting', second.version);
      const rejectedRun = guarded(run(base, b, second.version));
      const runWaiter = await event('run-tx-waiting', second.version, runWaitBase);
      await blocked(runWaiter, delistHolder);
      await writeFile(delistGate, 'release');
      const [delistedFirst, afterDelist] = await Promise.all([reverseDelist, rejectedRun]);
      assert.equal(delistedFirst.status, 200); assert.equal(afterDelist.status, 403);
      console.log('PASS delist lock followed by run authorization serializes without deadlock');
    } finally { await writeFile(gate, 'release'); await writeFile(delistGate, 'release'); }
  });
} finally {
  await rm(gate, { force: true });
  await rm(delistGate, { force: true });
  await rm(events, { force: true });
  await rm(catalogEvents, { force: true });
}
