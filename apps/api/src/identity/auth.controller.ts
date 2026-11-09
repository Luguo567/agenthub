import { Body, Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Actor, AppError } from '@agenthub/domain';
import { CurrentUser, Public } from '../common/decorators';
import { AuthService } from './auth.service';
import { AuditService } from '../audit/audit.service';
import { AuthRateLimiter } from './auth-rate-limiter';
import { AUTH_COOKIE_NAME, clearSessionCookie, sessionCookie } from './auth-cookie';

interface RegisterBody {
  email?: string;
  password?: string;
  display_name?: string;
  account_type?: 'user' | 'creator';
}

interface LoginBody {
  email?: string;
  password?: string;
}

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AuthRateLimiter) private readonly limiter: AuthRateLimiter,
  ) {}

  @Public()
  @Post('register')
  async register(@Body() body?: RegisterBody, @Req() req?: FastifyRequest) {
    const ip = req?.ip ?? 'unknown';
    if (!this.limiter.allow(`register:${ip}`, 30, 15 * 60 * 1000)) {
      throw new AppError('RATE_LIMITED', 'Too many registration attempts');
    }
    const user = await this.auth.register({
      email: String(body?.email ?? ''),
      password: String(body?.password ?? ''),
      displayName: String(body?.display_name ?? ''),
      accountType: body?.account_type === 'creator' ? 'creator' : 'user',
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
  async login(
    @Body() body?: LoginBody,
    @Req() req?: FastifyRequest,
    @Res({ passthrough: true }) reply?: FastifyReply,
  ) {
    const ip = req?.ip ?? 'unknown';
    const emailKey = String(body?.email ?? '').trim().toLowerCase();
    const ipAllowed = this.limiter.allow(`login-ip:${ip}`, 120, 15 * 60 * 1000);
    const accountAllowed = this.limiter.allow(
      `login-account:${ip}:${emailKey}`,
      20,
      15 * 60 * 1000,
    );
    if (!ipAllowed || !accountAllowed) {
      throw new AppError('RATE_LIMITED', 'Too many login attempts');
    }
    const result = await this.auth.login({
      email: String(body?.email ?? ''),
      password: String(body?.password ?? ''),
    });
    await this.audit.record({
      action: 'auth.login',
      resourceType: 'user',
      requestId: String(req!.id),
    });
    reply?.header(
      'set-cookie',
      sessionCookie(result.access_token, process.env.NODE_ENV === 'production', result.expires_in),
    );
    const browserSession = req?.headers['x-agenthub-session'] === 'cookie';
    return browserSession ? { authenticated: true, expires_in: result.expires_in } : result;
  }

  @Post('logout')
  async logout(@Res({ passthrough: true }) reply?: FastifyReply) {
    reply?.header('set-cookie', clearSessionCookie(process.env.NODE_ENV === 'production'));
    return { ok: true };
  }

  @Get('me')
  me(@CurrentUser() actor?: Actor) {
    if (!actor) throw new AppError('UNAUTHENTICATED', 'Authentication required');
    return actor;
  }
}
