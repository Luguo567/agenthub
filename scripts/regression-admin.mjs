/** Run only through withSmokeApi: fresh local agenthub_smoke schema and Mock API. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { withSmokeApi } from './smoke-api.mjs';
import { promoteTestAdmin } from './test-admin-fixture.mjs';

const req = createRequire(import.meta.url);

await withSmokeApi(async (base, schemaUrl) => {
  // withSmokeApi builds @agenthub/db in its own environment before the callback.
  const { PrismaClient } = req('@agenthub/db');
  const prisma = new PrismaClient({ datasources: { db: { url: schemaUrl } } });
  const password = 'isolated-test-password';
  const headers = { 'content-type': 'application/json' };
  const post = (path, body, token) => fetch(`${base}${path}`, {
    method: 'POST', headers: token ? { ...headers, authorization: `Bearer ${token}` } : headers,
    body: JSON.stringify(body),
  });
  const login = async (email) => {
    const response = await post('/auth/login', { email, password });
    assert.equal(response.status, 201);
    const result = await response.json();
    assert.equal(typeof result.access_token, 'string');
    return result.access_token;
  };
  const me = async (token) => {
    const response = await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    return response.json();
  };
  try {
    const emails = Array.from({ length: 4 }, () => `admin-regression-${randomUUID()}@example.test`);
    const responses = await Promise.all(emails.map((email) => post('/auth/register', {
      email, password, display_name: 'Isolated Test', role: 'ADMIN',
    })));
    const users = await Promise.all(responses.map(async (response) => {
      assert.equal(response.status, 201);
      const user = await response.json();
      assert.equal(user.role, 'USER');
      return user;
    }));
    assert.equal(new Set(users.map((user) => user.id)).size, users.length);
    console.log('PASS concurrent initial registrations remain USER despite requested ADMIN');

    const originalToken = await login(emails[0]);
    assert.equal((await me(originalToken)).role, 'USER');
    assert.equal((await post('/agent-versions/nonexistent/publish', {}, originalToken)).status, 403);
    // A forged JWT is unsigned and must not grant access.
    const forged = [
      Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: users[0].id, role: 'ADMIN' })).toString('base64url'), '',
    ].join('.');
    const fake = await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${forged}` } });
    assert.equal(fake.status, 401);
    console.log('PASS unprivileged token cannot publish and forged administrator token is rejected');

    assert.throws(() => promoteTestAdmin(schemaUrl, 'nonexistent-user'));
    assert.equal(await prisma.auditLog.count({ where: { action: 'admin.offline_promote' } }), 0);
    await prisma.user.update({ where: { id: users[1].id }, data: { status: 'SUSPENDED' } });
    assert.throws(() => promoteTestAdmin(schemaUrl, users[1].id));
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: users[1].id } })).role, 'USER');
    assert.equal(await prisma.auditLog.count({ where: { action: 'admin.offline_promote' } }), 0);
    console.log('PASS nonexistent and suspended accounts cannot be promoted');

    promoteTestAdmin(schemaUrl, users[0].id);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: users[0].id } })).role, 'ADMIN');
    const logs = await prisma.auditLog.findMany({ where: { action: 'admin.offline_promote', resourceId: users[0].id } });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].resourceType, 'user');
    assert.equal(logs[0].metadataJson?.operator, 'isolated-test');
    assert.equal(logs[0].metadataJson?.previousRole, 'USER');
    assert.equal(logs[0].metadataJson?.newRole, 'ADMIN');
    assert.equal((await me(originalToken)).role, 'USER');
    const newToken = await login(emails[0]);
    assert.equal((await me(newToken)).role, 'ADMIN');
    assert.equal((await post('/agent-versions/nonexistent/publish', {}, newToken)).status, 404);
    console.log('PASS explicit promotion is audited and new login receives administrator role');
  } finally {
    await prisma.$disconnect();
  }
});
