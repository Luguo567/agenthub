import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dbPackage = createRequire(resolve(root, 'packages/db/package.json'));
const workspace = createRequire(resolve(root, 'package.json'));

class PortCollisionError extends Error {}

/** 探测端口是否空闲：真实尝试绑定 127.0.0.1:port，await 结果（不再把 Promise 当布尔值） */
function isPortFree(port) {
  return new Promise((done) => {
    const srv = net.createServer();
    srv.once('error', () => done(false));
    srv.once('listening', () => srv.close(() => done(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function findFreeLoopbackPort() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000);
    if (await isPortFree(port)) return port;
  }
  throw new Error('No free loopback port found after 20 attempts.');
}

/**
 * 仓库指纹：HEAD + 逐文件内容哈希（跟踪与未跟踪文件，含二次修改检测）。
 * 清单来自 `git status --porcelain -z -uall`（NUL 分隔、无引号转义问题）；
 * gitignored 文件（dist/.next/.env 等生成物与密钥）天然不在清单内，因此不读取密钥。
 */
function repoFingerprint() {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const statusZ = execFileSync('git', ['status', '--porcelain', '-z', '-uall'], {
    cwd: root,
    encoding: 'utf8',
  });
  // -z 条目：XY<空格>path（XY 可含空格，如工作树改动 ' M'）；rename 时新路径条目后跟旧路径条目（无 XY 前缀）
  const entries = statusZ.split('\0').filter(Boolean);
  const hasher = createHash('sha256').update(head + '\n');
  let fileCount = 0;
  for (const entry of entries) {
    const hasXY = entry.length > 3 && entry[2] === ' ';
    const path = hasXY ? entry.slice(3) : entry;
    hasher.update(entry + '\0');
    fileCount++;
    try {
      hasher.update(readFileSync(resolve(root, path)));
    } catch {
      // 状态采集与读取之间被删除/重命名：以路径参与指纹即可
      hasher.update('<missing>');
    }
  }
  return {
    head,
    files: fileCount,
    hash: createHash('sha256').update(hasher.digest()).digest('hex').slice(0, 16),
  };
}

/**
 * 实证回环绑定与端口属主：netstat 检查该端口所有 LISTENING 套接字
 * 必须是 127.0.0.1（不允许 0.0.0.0/::）且属主 PID 必须是测试子进程。
 */
function assertLoopbackOnlyBinding(port, childPid) {
  const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' });
  const lines = out
    .split(/\r?\n/)
    .filter((l) => l.includes(':' + port) && l.includes('LISTENING'))
    .map((l) => l.trim().split(/\s+/));
  if (lines.length === 0) {
    throw new PortCollisionError(`no LISTENING socket found for port ${port}`);
  }
  for (const parts of lines) {
    const local = parts[1] ?? '';
    const owningPid = parts[parts.length - 1];
    if (!local.startsWith('127.0.0.1:')) {
      throw new Error(`PREFLIGHT FAILED: 测试实例绑定在非回环地址（${local}）`);
    }
    if (owningPid !== String(childPid)) {
      throw new PortCollisionError(
        `port ${port} 属主 PID=${owningPid} ≠ 子进程 PID=${childPid}（端口被抢占）`,
      );
    }
  }
}

function isRetryablePortIssue(err) {
  return err instanceof PortCollisionError || /exited before startup/.test(String(err?.message ?? err));
}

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

  // —— 测试前后指纹（HEAD + 文件内容，含未跟踪与二次修改检测）——
  const before = repoFingerprint();
  console.log(
    `[smoke] BEFORE  head=${before.head.slice(0, 10)} fingerprint=${before.hash} files=${before.files}`,
  );

  const instanceToken = randomBytes(16).toString('hex');
  const schema = 'smoke_' + randomUUID().replaceAll('-', '');
  database.searchParams.set('schema', schema);
  const maintenanceUrl = database.href.replace(/[?&]schema=[^&]*/, '');
  const baseEnv = {
    ...process.env,
    DATABASE_URL: database.href,
    JWT_SECRET: randomBytes(32).toString('hex'),
    NODE_ENV: 'test',
    // 强制 Mock：空串 Key（config 允许空串，工厂选 Mock）+ 跳过 .env + 实例身份令牌
    GLM_API_KEY: '',
    AGENTHUB_SKIP_DOTENV: '1',
    SMOKE_INSTANCE_TOKEN: instanceToken,
  };
  const prisma = resolve(dirname(dbPackage.resolve('prisma/package.json')), 'build/index.js');
  const prismaSchema = resolve(root, 'packages/db/prisma/schema.prisma');
  const tsc = workspace.resolve('typescript/bin/tsc');
  const runNode = (args, input, childEnv = baseEnv) =>
    execFileSync(process.execPath, args, { cwd: root, env: childEnv, input, stdio: ['pipe', 'inherit', 'inherit'] });
  const runSql = (sql) =>
    runNode([prisma, 'db', 'execute', '--schema', prismaSchema, '--stdin'], sql, {
      ...baseEnv,
      DATABASE_URL: maintenanceUrl,
    });

  // Only this process's newly created schema can be removed in cleanup.
  runSql('CREATE SCHEMA "' + schema + '";');
  let api;
  let apiClosed;
  let activePort;
  try {
    runNode([prisma, 'migrate', 'deploy', '--schema', prismaSchema]);
    for (const project of ['packages/domain', 'packages/config', 'packages/db', 'apps/api']) {
      runNode([tsc, '-p', resolve(root, project, 'tsconfig.json')]);
    }

    // 端口抢占重试：探测空闲→绑定→等待启动→预检（令牌+mock+回环属主）任一
    // 属于端口类失败（EADDRINUSE / 令牌不匹配 / PID 不符）即换端口重试，最多 3 次
    for (let attempt = 1; attempt <= 3; attempt++) {
      const port = await findFreeLoopbackPort();
      api = spawn(process.execPath, [resolve(root, 'apps/api/dist/main.js')], {
        cwd: root,
        env: { ...baseEnv, API_PORT: String(port) },
        stdio: ['ignore', 'pipe', 'inherit'],
        windowsHide: true,
      });
      apiClosed = new Promise((done) => api.once('close', done));
      try {
        await waitForApi(api, port);

        // —— 预检（在任何可能触发模型的请求之前）——
        const preflight = await fetch(`http://127.0.0.1:${port}/v1/meta/instance`).then((r) => r.json());
        if (api.exitCode !== null) {
          throw new PortCollisionError('api child process has exited.');
        }
        if (preflight.instance_token !== instanceToken) {
          throw new PortCollisionError('instance token mismatch — 流量未命中本测试子进程');
        }
        if (preflight.provider_adapter !== 'mock') {
          throw new Error('PREFLIGHT FAILED: provider adapter is not mock. 已中止（不可重试：环境污染而非端口问题）。');
        }
        assertLoopbackOnlyBinding(port, api.pid);

        activePort = port;
        console.log(
          `[smoke] PREFLIGHT OK: token matched, adapter=mock, loopback-only, child pid=${api.pid}, port=${port}`,
        );
        break;
      } catch (err) {
        api.kill();
        await apiClosed;
        api = undefined;
        if (!isRetryablePortIssue(err) || attempt === 3) throw err;
        console.log(`[smoke] 端口抢占/预检未过（${String(err.message).slice(0, 80)}），换端口重试 ${attempt}/3`);
      }
    }
    if (!activePort) throw new Error('PREFLIGHT FAILED: 3 次尝试均未能建立独占回环实例。');

    // 第二参数：带 schema 的隔离库连接串（供测试直连做数据库级断言/注入）
    try {
      // 请求异常 cause 记录：测试回调抛错时连同 cause（如 ECONNRESET）一并留痕后原样抛出
      await test('http://127.0.0.1:' + activePort + '/v1', database.href);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'smoke_test_failed',
          err: String(err),
          cause: String(err?.cause ?? ''),
        }),
      );
      throw err;
    }
  } finally {
    if (api) {
      api.kill();
      await apiClosed;
      // 全程子进程退出留痕：code/signal 用于区分进程退出、连接重置与超时
      console.log(
        JSON.stringify({
          level: 'info',
          msg: 'smoke_api_exit',
          pid: api.pid,
          port: activePort,
          exitCode: api.exitCode,
          signal: api.signalCode,
        }),
      );
    }
    runSql('DROP SCHEMA "' + schema + '" CASCADE;');
  }

  const after = repoFingerprint();
  console.log(
    `[smoke] AFTER   head=${after.head.slice(0, 10)} fingerprint=${after.hash} files=${after.files}`,
  );
  if (after.head !== before.head || after.hash !== before.hash) {
    console.error(
      '[smoke] CONCURRENT MODIFICATION DETECTED — 被测代码（含未跟踪文件内容）在测试期间被外部修改，本次结果不得作为验收依据。',
    );
    if (!process.exitCode) process.exitCode = 2;
  }
}

function waitForApi(api, port) {
  const lines = createInterface({ input: api.stdout });
  return new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error('Smoke API did not start within 30 seconds.')), 30_000);
    api.once('close', (code) => {
      clearTimeout(timer);
      reject(new Error('Smoke API exited before startup (exit ' + code + ').'));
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
