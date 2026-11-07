import { SetMetadata, createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Actor, AppError } from '@agenthub/domain';

export const IS_PUBLIC_KEY = 'isPublic';
/** 免鉴权端点（登录、注册、健康检查） */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const CURRENT_USER_KEY = 'currentUser';
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const request = ctx.switchToHttp().getRequest<{ user?: Actor }>();
  return request.user;
});

/** 控制器层便捷断言；权限的最终判定仍在服务层（设计文档 §三） */
export function requireActor(actor?: Actor): Actor {
  if (!actor) throw new AppError('UNAUTHENTICATED', 'Authentication required');
  return actor;
}
