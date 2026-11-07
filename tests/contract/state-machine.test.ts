import { describe, expect, it } from 'vitest';
import { AppError, transitionAgentModeration, transitionAgentVersion } from '@agenthub/domain';

describe('审核状态机', () => {
  it('draft -> in_review -> published -> deprecated 全链合法', () => {
    expect(transitionAgentModeration('DRAFT', 'IN_REVIEW')).toBe('IN_REVIEW');
    expect(transitionAgentModeration('IN_REVIEW', 'PUBLISHED')).toBe('PUBLISHED');
    expect(transitionAgentModeration('PUBLISHED', 'DELISTED')).toBe('DELISTED');

    expect(transitionAgentVersion('DRAFT', 'IN_REVIEW')).toBe('IN_REVIEW');
    expect(transitionAgentVersion('IN_REVIEW', 'PUBLISHED')).toBe('PUBLISHED');
    expect(transitionAgentVersion('PUBLISHED', 'DEPRECATED')).toBe('DEPRECATED');
  });

  it('拒绝跳过审核直接发布', () => {
    expect(() => transitionAgentModeration('DRAFT', 'PUBLISHED')).toThrowError(AppError);
    expect(() => transitionAgentVersion('DRAFT', 'PUBLISHED')).toThrowError(AppError);
  });

  it('拒绝从 deprecated 复活（应走新版本）', () => {
    expect(() => transitionAgentVersion('DEPRECATED', 'PUBLISHED')).toThrowError(AppError);
  });

  it('拒绝迁移时附带 current/next 便于审计', () => {
    try {
      transitionAgentModeration('DELISTED', 'DRAFT');
      expect.unreachable('should throw');
    } catch (err) {
      const e = err as AppError;
      expect(e.code).toBe('INVALID_STATUS_TRANSITION');
      expect(e.details).toMatchObject({ current: 'DELISTED', next: 'DRAFT' });
    }
  });
});
