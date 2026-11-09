import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import cors from '@fastify/cors';
import { loadConfig } from '@agenthub/config';
import { AppModule } from './app.module';
import { AUTH_COOKIE_NAME } from './identity/auth-cookie';
import { ExecutionService } from './execution/execution.service';

/**
 * 极简 .env 加载：只覆盖"未设置"的变量，真实环境变量优先。
 * 失败时打印路径与原因——.env 缺失本身交给 loadConfig 报具体字段错。
 */
function loadDotEnvFile(): void {
  // 测试实例（smoke/regression）自带完整环境变量——显式跳过 .env，
  // 防止 .env 的 GLM_API_KEY 被"补回"到框架已删除的变量上（否则冒烟会调真实付费模型）。
  // NODE_ENV=test 时 bootstrap 本就不调用本函数，这里是第二道保险。
  if (process.env.AGENTHUB_SKIP_DOTENV === '1') return;
  // agenthub/apps/api/src 向上三层到仓库根（编译产物 dist 同为三层）
  const envPath = join(__dirname, '../../../.env');
  try {
    const raw = readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch (err) {
    console.warn(
      JSON.stringify({ level: 'warn', msg: 'dotenv_load_skipped', envPath, err: String(err) }),
    );
  }
}

async function bootstrap(): Promise<void> {
  if (process.env.NODE_ENV !== 'test') loadDotEnvFile();
  const config = loadConfig();

  const adapter = new FastifyAdapter({
    genReqId: () => randomUUID(),
    trustProxy: config.TRUST_PROXY,
  });
  adapter.getInstance().addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter);
  const recoveredRuns = await app.get(ExecutionService).recoverStaleRuns();
  if (recoveredRuns > 0) {
    console.log(JSON.stringify({ level: 'warn', msg: 'executor_runs_recovered', count: recoveredRuns }));
  }
  const allowedOrigins = new Set(
    config.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean),
  );
  if (config.NODE_ENV === 'production' && allowedOrigins.size === 0) {
    throw new Error('CORS_ORIGINS must be configured in production');
  }
  // In test/development, permit only loopback browser origins. Production
  // accepts the explicitly configured allow-list; wildcard reflection is not
  // safe for a public API.
  const corsOrigin = async (origin: string | undefined): Promise<boolean> => {
    const loopback =
      /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin ?? '');
    return !origin || allowedOrigins.has(origin) || (config.NODE_ENV !== 'production' && loopback);
  };
  await app.register(cors, { origin: corsOrigin, credentials: true });
  adapter.getInstance().addHook('onRequest', async (req, reply) => {
    const method = req.method.toUpperCase();
    const cookieHeader = req.headers.cookie ?? '';
    const origin = req.headers.origin;
    const mutating = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    const loopback =
      /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin ?? '');
    if (mutating && cookieHeader.includes(`${AUTH_COOKIE_NAME}=`) && origin && !allowedOrigins.has(origin) && !(config.NODE_ENV !== 'production' && loopback)) {
      return reply.code(403).send({
        error: {
          code: 'FORBIDDEN',
          message: 'Origin not allowed for cookie-authenticated request',
          request_id: req.id,
          details: {},
        },
      });
    }
  });
  app.setGlobalPrefix('v1');

  await app.listen(config.API_PORT, config.NODE_ENV === 'test' ? '127.0.0.1' : '0.0.0.0');
  // 结构化启动日志；后续统一到 logger 接口（ADR-004）
  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'api_started',
      port: config.API_PORT,
      env: config.NODE_ENV,
    }),
  );
}

bootstrap().catch((err) => {
  console.error(JSON.stringify({ level: 'error', msg: 'bootstrap_failed', err: String(err) }));
  process.exit(1);
});
