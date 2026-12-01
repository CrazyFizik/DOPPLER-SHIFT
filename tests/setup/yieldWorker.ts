import { afterEach } from 'vitest';

// Node's timer; the project's TypeScript settings carry DOM types, not Node's.
declare function setImmediate(callback: () => void): unknown;

// Flight replays are long synchronous loops. A worker that runs them back to back never lets its
// event loop reach the I/O phase, so replies from the Vitest main process wait unread. Vitest's
// worker RPC times out after a fixed 60 s, and a busy machine can stretch one heavy test file past
// that ("Timeout calling onTaskUpdate", exit code 1 with every test passing). setImmediate runs
// after the I/O phase, so yielding once per test lets those replies arrive between tests.
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));
