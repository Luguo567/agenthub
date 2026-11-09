import { describe, expect, it } from 'vitest';
import { loadConfig } from '@agenthub/config';

const base = {
  DATABASE_URL: 'postgresql://localhost/agenthub_test',
  JWT_SECRET: 'a'.repeat(32),
  NODE_ENV: 'test',
};

describe('runtime configuration safety defaults', () => {
  it('keeps proxy trust disabled and leaves production origins explicit', () => {
    const config = loadConfig(base);
    expect(config.TRUST_PROXY).toBe(false);
    expect(config.CORS_ORIGINS).toBe('');
    expect(config.RUN_GLOBAL_DAILY_QUOTA).toBe(1000);
    expect(config.EXECUTOR_LEASE_MS).toBe(30000);
    expect(config.EXECUTOR_HEARTBEAT_MS).toBe(5000);
    expect(config.RUN_RECOVER_STALE).toBe(true);
  });

  it('parses explicit production origin and trusted proxy settings', () => {
    const config = loadConfig({
      ...base,
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://app.example.com,https://admin.example.com',
      TRUST_PROXY: '1',
    });
    expect(config.CORS_ORIGINS).toContain('https://app.example.com');
    expect(config.TRUST_PROXY).toBe(true);
  });
});
