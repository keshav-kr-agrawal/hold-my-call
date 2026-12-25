import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['test/**/*.test.ts'], maxConcurrency: 12, testTimeout: 40_000, hookTimeout: 40_000 } });
