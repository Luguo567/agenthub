import { describe, expect, it } from 'vitest';
import { AppError } from '@agenthub/domain';

describe('统一错误格式', () => {
  it('code 映射 HTTP 状态码', () => {
    expect(new AppError('VALIDATION_ERROR', 'x').httpStatus).toBe(400);
    expect(new AppError('UNAUTHENTICATED', 'x').httpStatus).toBe(401);
    expect(new AppError('ENTITLEMENT_REQUIRED', 'x').httpStatus).toBe(402);
    expect(new AppError('FORBIDDEN', 'x').httpStatus).toBe(403);
    expect(new AppError('NOT_FOUND', 'x').httpStatus).toBe(404);
    expect(new AppError('INVALID_STATUS_TRANSITION', 'x').httpStatus).toBe(409);
    expect(new AppError('RATE_LIMITED', 'x').httpStatus).toBe(429);
    expect(new AppError('INTERNAL', 'x').httpStatus).toBe(500);
  });

  it('携带 details 且不丢失堆栈', () => {
    const err = new AppError('VALIDATION_ERROR', 'bad input', { issues: [{ path: 'slug' }] });
    expect(err.details).toEqual({ issues: [{ path: 'slug' }] });
    expect(err.stack).toBeTruthy();
    expect(err.name).toBe('AppError');
  });
});
