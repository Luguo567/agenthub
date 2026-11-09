import { describe, expect, it } from 'vitest';
import { AUTH_COOKIE_NAME, clearSessionCookie, readCookie, sessionCookie } from '../../apps/api/src/identity/auth-cookie';

describe('browser session cookie helpers', () => {
  it('creates an HttpOnly cookie and can read it back', () => {
    const header = sessionCookie('abc.def', false, 3600);
    expect(header).toContain(`${AUTH_COOKIE_NAME}=abc.def`);
    expect(header).toContain('HttpOnly');
    expect(header).not.toContain('Secure');
    expect(readCookie(header, AUTH_COOKIE_NAME)).toBe('abc.def');
  });

  it('marks production cookies secure and clears them safely', () => {
    expect(sessionCookie('token', true, 100)).toContain('Secure');
    const cleared = clearSessionCookie(true);
    expect(cleared).toContain(`${AUTH_COOKIE_NAME}=`);
    expect(cleared).toContain('Max-Age=0');
    expect(readCookie('other=value; malformed=%E0%A4%A', AUTH_COOKIE_NAME)).toBe(null);
  });
});
