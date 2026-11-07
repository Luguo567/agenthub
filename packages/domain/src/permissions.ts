import { UserRole } from './enums';

/**
 * 资源层权限规则（设计文档 §三）。控制器可以调用这些函数，
 * 但真正的安全边界在服务层——每次请求都必须重新校验。
 */

export interface Actor {
  id: string;
  role: UserRole;
}

export interface OwnableResource {
  ownerId: string;
  organizationId?: string | null;
}

export function canReview(actor: Actor): boolean {
  return actor.role === 'REVIEWER' || actor.role === 'ADMIN';
}

export function canManageAgent(actor: Actor, agent: OwnableResource): boolean {
  if (actor.role === 'ADMIN') return true;
  return agent.ownerId === actor.id;
}

/** 公共搜索与机器发现只允许已发布且公开可见的商品（§15.2） */
export function isPubliclyDiscoverable(resource: {
  visibility: string;
  moderationStatus: string;
}): boolean {
  return resource.visibility === 'PUBLIC' && resource.moderationStatus === 'PUBLISHED';
}
