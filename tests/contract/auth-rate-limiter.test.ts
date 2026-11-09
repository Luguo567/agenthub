import { describe, expect, it } from 'vitest';
import { AuthRateLimiter } from '../../apps/api/src/identity/auth-rate-limiter';

describe('authentication rate limiter', () => {
  it('enforces a bucket and resets it after the window', () => {
    const limiter = new AuthRateLimiter();
    expect(limiter.allow('ip:1', 2, 1000, 10)).toBe(true);
    expect(limiter.allow('ip:1', 2, 1000, 20)).toBe(true);
    expect(limiter.allow('ip:1', 2, 1000, 30)).toBe(false);
    expect(limiter.allow('ip:1', 2, 1000, 1010)).toBe(true);
  });

  it('keeps different keys independent', () => {
    const limiter = new AuthRateLimiter();
    expect(limiter.allow('ip:1', 1, 1000, 10)).toBe(true);
    expect(limiter.allow('ip:1', 1, 1000, 20)).toBe(false);
    expect(limiter.allow('ip:2', 1, 1000, 20)).toBe(true);
  });
});
