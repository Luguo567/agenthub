import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { ApiKeysService } from './api-keys.service';
import { AuthController } from './auth.controller';
import { ApiKeysController } from './api-keys.controller';
import { AuthRateLimiter } from './auth-rate-limiter';

@Module({
  controllers: [AuthController, ApiKeysController],
  providers: [AuthService, ApiKeysService, AuthRateLimiter],
  exports: [AuthService],
})
export class IdentityModule {}
