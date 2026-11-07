import { describe, expect, it } from 'vitest';
import { canManageAgent, canReview, isPubliclyDiscoverable } from '@agenthub/domain';

describe('资源层权限规则', () => {
  const agent = { ownerId: 'user-1' };

  it('所有者可管理自己的商品', () => {
    expect(canManageAgent({ id: 'user-1', role: 'USER' }, agent)).toBe(true);
  });

  it('其他普通用户不可管理', () => {
    expect(canManageAgent({ id: 'user-2', role: 'CREATOR' }, agent)).toBe(false);
  });

  it('管理员始终可管理', () => {
    expect(canManageAgent({ id: 'admin-1', role: 'ADMIN' }, agent)).toBe(true);
  });

  it('只有 REVIEWER/ADMIN 可审核', () => {
    expect(canReview({ id: 'r1', role: 'REVIEWER' })).toBe(true);
    expect(canReview({ id: 'a1', role: 'ADMIN' })).toBe(true);
    expect(canReview({ id: 'u1', role: 'USER' })).toBe(false);
    expect(canReview({ id: 'c1', role: 'CREATOR' })).toBe(false);
  });

  it('公共可发现 = PUBLIC + PUBLISHED（未审核商品不能被公共搜索，§15.2）', () => {
    expect(isPubliclyDiscoverable({ visibility: 'PUBLIC', moderationStatus: 'PUBLISHED' })).toBe(true);
    expect(isPubliclyDiscoverable({ visibility: 'PUBLIC', moderationStatus: 'DRAFT' })).toBe(false);
    expect(isPubliclyDiscoverable({ visibility: 'PRIVATE', moderationStatus: 'PUBLISHED' })).toBe(false);
  });
});
