import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { ApiKeysService } from './api-keys.service';
import { AuthController } from './auth.controller';
import { ApiKeysController } from './api-keys.controller';

@Module({
  controllers: [AuthController, ApiKeysController],
  providers: [AuthService, ApiKeysService],
  exports: [AuthService],
})
export class IdentityModule {}
