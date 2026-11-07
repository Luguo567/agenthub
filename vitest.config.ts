import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // 测试直接跑 TS 源码，无需先构建包
      '@agenthub/domain': resolve(root, 'packages/domain/src/index.ts'),
      '@agenthub/config': resolve(root, 'packages/config/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
