import { Controller, Get, Inject } from '@nestjs/common';
import { AppError } from '@agenthub/domain';
import { APP_CONFIG, AppConfig } from '@agenthub/config';
import { Public } from '../common/decorators';
import { MODEL_ADAPTER } from '../provider/provider.module';
import type { ModelProviderAdapter } from '../provider/adapter.interface';

/**
 * 测试隔离预检端点：测试框架在发起任何可能触发模型的请求之前，
 * 必须先验证 instance_token 与 provider_adapter——确认命中的确是自己的子进程且为 Mock。
 * 仅 test 环境可用（非 test 一律 404）；只暴露令牌与适配器标识，不暴露任何密钥或内部细节。
 */
@Controller('meta')
export class MetaController {
  constructor(
    @Inject(MODEL_ADAPTER) private readonly adapter: ModelProviderAdapter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Get('instance')
  instance() {
    if (this.config.NODE_ENV !== 'test') {
      throw new AppError('NOT_FOUND', 'Not found');
    }
    return {
      instance_token: process.env.SMOKE_INSTANCE_TOKEN ?? null,
      provider_adapter: this.adapter.id,
      node_env: this.config.NODE_ENV,
    };
  }
}
