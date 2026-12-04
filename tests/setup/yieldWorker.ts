import { getFn, type Test, type VitestRunner } from '@vitest/runner';
import { VitestTestRunner } from 'vitest/runners';

/** Let task-update replies arrive before a synchronous simulation test occupies the worker. */
export default class AcknowledgedTestRunner extends VitestTestRunner {
  private readonly updates = new Set<Promise<void>>();
  private trackingUpdates = false;
  // Vitest installs this RPC-backed hook after constructing the runner.
  declare onTaskUpdate: NonNullable<VitestRunner['onTaskUpdate']>;

  onBeforeRunFiles(): void {
    if (this.trackingUpdates) return;
    const send = this.onTaskUpdate;
    if (typeof send !== 'function') throw new Error('Vitest did not install the task-update hook');
    this.trackingUpdates = true;
    this.onTaskUpdate = (tasks, events) => {
      const pending = send.call(this, tasks, events);
      this.updates.add(pending);
      // Keep rejected replies: both the barrier and Vitest's final flush must see the failure.
      void pending.then(() => this.updates.delete(pending), () => {});
      return pending;
    };
  }

  async runTask(test: Test): Promise<void> {
    // Vitest sends test-prepare before runTask. A single replay can exceed its fixed 60 s RPC
    // deadline, so an afterEach yield is too late. Drain actual replies, including updates sent
    // while awaiting earlier replies, instead of guessing how many event-loop turns suffice.
    while (this.updates.size) await Promise.all(this.updates);
    // Use Vitest's registered function, which retains its timeout/context/fixture wrappers.
    // The runner API still owns beforeEach/afterEach, retries, skips and expected failures.
    // https://v3.vitest.dev/advanced/runner
    const fn = getFn(test);
    if (!fn) throw new Error(`Vitest did not register the test function: ${test.name}`);
    await fn();
  }
}
