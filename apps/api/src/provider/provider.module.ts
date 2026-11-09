import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '@agenthub/config';
import { GlmProviderAdapter } from './glm.adapter';
import { MockProviderAdapter } from './mock.adapter';
import type { ModelProviderAdapter } from './adapter.interface';

export const MODEL_ADAPTER = 'MODEL_ADAPTER';

/** NODE_ENV=test 的测试实例硬性强制 Mock；开发/生产配置了 GLM_API_KEY 即用 GLM */
@Global()
@Module({
  providers: [
    {
      provide: MODEL_ADAPTER,
      useFactory: (config: AppConfig): ModelProviderAdapter => {
        // 测试实例（NODE_ENV=test）硬性强制 Mock：即使环境意外带入 GLM Key，
        // 测试实例也绝不外联真实模型（第二道防线在 GlmProviderAdapter 的出站守卫）
        if (config.NODE_ENV === 'production' && !config.GLM_API_KEY) {
          throw new Error('GLM_API_KEY is required in production; refusing to start with Mock');
        }
        const adapter =
          config.NODE_ENV === 'test' || !config.GLM_API_KEY
            ? new MockProviderAdapter()
            : new GlmProviderAdapter(config);
        console.log(
          JSON.stringify({ level: 'info', msg: 'provider_adapter_selected', adapter: adapter.id }),
        );
        return adapter;
      },
      inject: [APP_CONFIG],
    },
  ],
  exports: [MODEL_ADAPTER],
})
export class ProviderModule {}
