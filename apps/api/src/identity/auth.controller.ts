import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Actor, AppError } from '@agenthub/domain';
import { CurrentUser, Public } from '../common/decorators';
import { AuthService } from './auth.service';
import { AuditService } from '../audit/audit.service';

interface RegisterBody {
  email?: string;
  password?: string;
  display_name?: string;
}

interface LoginBody {
  email?: string;
  password?: string;
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  @Public()
  @Post('register')
  async register(@Body() body?: RegisterBody, @Req() req?: FastifyRequest) {
    const user = await this.auth.register({
      email: String(body?.email ?? ''),
      password: String(body?.password ?? ''),
      displayName: String(body?.display_name ?? ''),
    });
    await this.audit.record({
      action: 'auth.register',
      resourceType: 'user',
      resourceId: user.id,
      requestId: String(req!.id),
    });
    return user;
  }

  @Public()
  @Post('login')
  async login(@Body() body?: LoginBody, @Req() req?: FastifyRequest) {
    const result = await this.auth.login({
      email: String(body?.email ?? ''),
      password: String(body?.password ?? ''),
    });
    await this.audit.record({
      action: 'auth.login',
      resourceType: 'user',
      requestId: String(req!.id),
    });
    return result;
  }

  @Get('me')
  me(@CurrentUser() actor?: Actor) {
    if (!actor) throw new AppError('UNAUTHENTICATED', 'Authentication required');
    return actor;
  }
}
