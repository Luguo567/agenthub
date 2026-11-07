import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import cors from '@fastify/cors';
import { loadConfig } from '@agenthub/config';
import { AppModule } from './app.module';

/**
 * 极简 .env 加载：只覆盖"未设置"的变量，真实环境变量优先。
 * 失败时打印路径与原因——.env 缺失本身交给 loadConfig 报具体字段错。
 */
function loadDotEnvFile(): void {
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
    trustProxy: true,
  });
  adapter.getInstance().addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter);
  // 开发期允许本地前端跨域调用；生产按部署域名收紧
  await app.register(cors, { origin: true });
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
