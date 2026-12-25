import { defineConfig } from 'vitest/config';
// Each simulated call runs at 20 times normal speed, so a crowded machine turns a short lag into seconds of silence on the line.
// Every world in a file must start together (see withWorld), so keep maxConcurrency above the most tests in one file, and leave a core free.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], maxConcurrency: 12, maxWorkers: 3, testTimeout: 40_000, hookTimeout: 40_000 } });
