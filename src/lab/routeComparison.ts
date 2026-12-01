import type { ComparisonRoute, FlightComparisonResult } from './flightComparison';
import type { PilotKind } from '../sim/flight/flightPilot';
import { PILOT_KINDS } from '../sim/flight/installed';

export interface ComparisonState {
  readonly route: ComparisonRoute | null;
  readonly phase: 'ready' | 'running' | 'complete' | 'failed';
  readonly results: Readonly<Partial<Record<PilotKind, FlightComparisonResult>>>;
}

export interface TrialRequest {
  route: ComparisonRoute;
  pilot: PilotKind;
}

/** Each pilot gets an independent copy of the same order in its own worker. */
export class RouteComparison {
  state: ComparisonState = { route: null, phase: 'ready', results: {} };
  private readonly workers = new Map<PilotKind, Worker>();

  setRoute(route: ComparisonRoute): void {
    this.cancel();
    this.state = { route, phase: 'ready', results: {} };
  }

  cancel(): void {
    for (const worker of this.workers.values()) {
      worker.terminate();
    }
    this.workers.clear();
    this.state = { ...this.state, phase: 'ready', results: {} };
  }

  runOrCancel(): void {
    if (this.workers.size > 0) {
      this.cancel();
      return;
    }
    const route = this.state.route;
    if (!route) {
      return;
    }
    this.state = { route, phase: 'running', results: {} };
    try {
      for (const pilot of PILOT_KINDS) this.start(route, pilot);
    } catch {
      this.cancel();
      this.state = { route, phase: 'failed', results: {} };
    }
  }

  private start(route: ComparisonRoute, pilot: PilotKind): void {
    const worker = new Worker(new URL('./routeComparison.worker.ts', import.meta.url), { type: 'module' });
    this.workers.set(pilot, worker);
    const comparison = this;
    worker.onmessage = function (event: MessageEvent<FlightComparisonResult>): void {
      if (comparison.workers.get(pilot) !== worker) {
        return;
      }
      worker.terminate();
      comparison.workers.delete(pilot);
      const results = { ...comparison.state.results, [pilot]: event.data };
      let phase: ComparisonState['phase'] = 'running';
      if (comparison.workers.size === 0) {
        phase = 'complete';
      }
      comparison.state = { route, phase, results };
    };
    worker.onerror = function (): void {
      if (comparison.workers.get(pilot) === worker) {
        comparison.cancel();
        comparison.state = { route, phase: 'failed', results: {} };
      }
    };
    worker.postMessage({ route, pilot } satisfies TrialRequest);
  }
}
