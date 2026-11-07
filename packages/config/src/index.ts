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
  // 阶段 C：模型 Provider。未配置 GLM_API_KEY 时自动使用 Mock 适配器（开发/测试）
  GLM_API_KEY: z.string().min(1).optional(),
  GLM_BASE_URL: z.string().url().default('https://open.bigmodel.cn/api/paas/v4/'),
  // 2026-11-07 经官方文档核实：glm-5.3-flash 为当前 flash 档（1M 上下文，thinking 常开）
  GLM_MODEL: z.string().default('glm-5.3-flash'),
  // Run 执行策略（服务端强制，不信任客户端）
  RUN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(60000),
  RUN_MAX_CONCURRENT_PER_USER: z.coerce.number().int().min(1).max(10).default(1),
  RUN_DAILY_QUOTA: z.coerce.number().int().min(1).max(1000).default(20),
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
