import { ModerationStatus, VersionStatus } from './enums';
import { AppError } from './errors';

/**
 * 商品审核状态机与版本生命周期（设计文档 §5.1、§6.2）。
 * 所有迁移集中在 Provider 函数中执行，禁止散落在控制器里。
 */

export const AGENT_MODERATION_TRANSITIONS: Record<ModerationStatus, ModerationStatus[]> = {
  DRAFT: ['IN_REVIEW'],
  IN_REVIEW: ['PUBLISHED', 'REJECTED'],
  PUBLISHED: ['DELISTED'],
  REJECTED: ['DRAFT', 'IN_REVIEW'],
  DELISTED: ['IN_REVIEW'],
};

export const AGENT_VERSION_TRANSITIONS: Record<VersionStatus, VersionStatus[]> = {
  DRAFT: ['IN_REVIEW'],
  IN_REVIEW: ['PUBLISHED', 'REJECTED'],
  PUBLISHED: ['DEPRECATED'],
  REJECTED: ['DRAFT', 'IN_REVIEW'],
  DEPRECATED: [],
};

export function transitionAgentModeration(
  current: ModerationStatus,
  next: ModerationStatus,
): ModerationStatus {
  if (!AGENT_MODERATION_TRANSITIONS[current].includes(next)) {
    throw new AppError(
      'INVALID_STATUS_TRANSITION',
      `Agent moderation status cannot move from ${current} to ${next}`,
      { current, next },
    );
  }
  return next;
}

export function transitionAgentVersion(current: VersionStatus, next: VersionStatus): VersionStatus {
  if (!AGENT_VERSION_TRANSITIONS[current].includes(next)) {
    throw new AppError(
      'INVALID_STATUS_TRANSITION',
      `Agent version status cannot move from ${current} to ${next}`,
      { current, next },
    );
  }
  return next;
}
