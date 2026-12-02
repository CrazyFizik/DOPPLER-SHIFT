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
      // The simulation tests are deterministic: a time limit only guards against a hang. Heavy
      // flight and duel replays take 3-10 s alone but slowed past 30 s on a loaded machine (the
      // game running beside four workers), failing now and then without a fault.
      testTimeout: 120_000,
    },
  };
});
