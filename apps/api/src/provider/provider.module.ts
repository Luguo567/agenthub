import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '@agenthub/config';
import { GlmProviderAdapter } from './glm.adapter';
import { MockProviderAdapter } from './mock.adapter';
import type { ModelProviderAdapter } from './adapter.interface';

export const MODEL_ADAPTER = 'MODEL_ADAPTER';

/** 配置了 GLM_API_KEY 即用 GLM，否则回落 Mock（开发/测试零费用） */
@Global()
@Module({
  providers: [
    {
      provide: MODEL_ADAPTER,
      useFactory: (config: AppConfig): ModelProviderAdapter =>
        config.GLM_API_KEY ? new GlmProviderAdapter(config) : new MockProviderAdapter(),
      inject: [APP_CONFIG],
    },
  ],
  exports: [MODEL_ADAPTER],
})
export class ProviderModule {}
