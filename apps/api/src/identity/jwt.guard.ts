import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Actor, AppError, UserRole } from '@agenthub/domain';
import type { FastifyRequest } from 'fastify';
import { AuthService } from './auth.service';
import { IS_PUBLIC_KEY } from '../common/decorators';

/**
 * 全局 JWT 守卫：解析 Bearer token 并挂到 request.user。
 * 标记 @Public() 的端点免鉴权；其余端点未携带有效凭证即 401。
 * 注意：构造参数全部用显式 @Inject——tsx/esbuild 不产出 design:paramtypes 元数据。
 */
@Injectable()
export class JwtGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<FastifyRequest & { user?: Actor }>();
    const header = request.headers.authorization;
    if (header && header.startsWith('Bearer ')) {
      const payload = await this.auth.verifyToken(header.slice('Bearer '.length));
      request.user = { id: payload.sub, role: payload.role as UserRole };
    }
    if (!isPublic && !request.user) {
      throw new AppError('UNAUTHENTICATED', 'Authentication required');
    }
    return true;
  }
}
