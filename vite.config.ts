import { defineConfig } from 'vitest/config';

export default defineConfig(function ({ mode }) {
  if (mode === 'lab') {
    return {
      base: './',
      build: { outDir: 'build/lab', rollupOptions: { input: 'lab.html' } },
    };
  }
  return {
    base: './',
    test: {
      include: ['tests/**/*.test.ts'],
      setupFiles: ['tests/setup/yieldWorker.ts'],
      environment: 'node',
      // Flight replays are CPU-bound. Leave room for Vitest to receive worker
      // results even when the host advertises many logical processors.
      maxWorkers: 4,
      testTimeout: 30_000,
    },
  };
});
