import { relative } from 'node:path';
import type { Reporter } from 'vitest/reporters';

const slowestPasses = 5;

/** Keep individual replay costs visible beside the suite's wall time, including fast failures. */
export const timingReporter: Reporter = {
  onTestRunEnd(modules) {
    const rows = [];
    for (const file of modules) {
      for (const test of file.children.allTests()) {
        const state = test.result().state;
        const duration = test.diagnostic()?.duration;
        if (duration === undefined || (state !== 'passed' && state !== 'failed')) continue;
        rows.push({ test, duration, state });
      }
    }
    if (!rows.length) return;
    rows.sort((a, b) => b.duration - a.duration);
    const failures = rows.filter(row => row.state === 'failed');
    const slow = rows.filter(row => row.state === 'passed').slice(0, slowestPasses);
    const lines = [...failures, ...slow].map(({ test, duration, state }) => {
      const file = relative(test.project.config.root, test.module.moduleId).replaceAll('\\', '/');
      const elapsed = duration < 1 ? '<1 ms' : (duration / 1000).toFixed(3) + ' s';
      return '  ' + (state === 'failed' ? 'FAIL' : 'PASS') + '  ' + elapsed.padStart(10) + '  ' + file + ' > ' + test.fullName;
    });
    console.log(['Test times (failures and slowest passes)', ...lines, ''].join('\n'));
  },
};
