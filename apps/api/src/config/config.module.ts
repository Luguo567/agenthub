import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, loadConfig } from '@agenthub/config';

/** 启动时校验环境变量并向全模块暴露 APP_CONFIG（fail-fast） */
@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: loadConfig }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
