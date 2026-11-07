import { z } from 'zod';

/**
 * 启动时校验环境变量，缺失或非法直接 fail-fast（设计文档阶段 A 要求"配置校验"）。
 * 费率、配额等运营参数未来也从这里进，不写死在业务逻辑里（§一.7）。
 */
const envSchema = z.object({
  DATABASE_URL: z.string().startsWith('postgresql://', 'must be a postgresql:// URL'),
  JWT_SECRET: z.string().min(16, 'must be at least 16 characters'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

export type AppConfig = z.infer<typeof envSchema>;

/** Nest DI token：AppConfig 只是 z.infer 类型，不能直接当 provide token 用 */
export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return result.data;
}
