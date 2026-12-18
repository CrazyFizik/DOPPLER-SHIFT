import { configDefaults, defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';

export default defineConfig(function ({ mode }) {
  if (mode === 'lab') {
    return {
      base: './',
      build: { outDir: 'build/lab', rollupOptions: { input: 'lab.html' } },
    };
  }
  const nightly = 'tests/nightly/**/*.test.ts';
  const extended = mode === 'all' || mode === 'nightly';
  return {
    base: './',
    test: {
      // New tests are fast by default. Long replays live explicitly in nightly/;
      // --mode all is the complete release gate, --mode nightly its slow subset.
      include: mode === 'nightly' ? [nightly] : ['tests/**/*.test.ts'],
      exclude: [...configDefaults.exclude, 'tests/_dbg/**', ...(extended ? [] : [nightly])],
      runner: 'tests/setup/yieldWorker.ts',
      environment: 'node',
      pool: extended ? 'forks' : 'threads',
      // Short files benefit from parallel startup. Bound long CPU-heavy replays
      // more tightly; the runner drains task-update replies before each replay.
      maxWorkers: Math.min(availableParallelism(), extended ? 2 : 4),
      // Deterministic replay time varies with CPU load. Timeouts guard against
      // hangs; the extended suite retains its original allowance for long flights.
      testTimeout: extended ? 120_000 : 30_000,
    },
  };
});
