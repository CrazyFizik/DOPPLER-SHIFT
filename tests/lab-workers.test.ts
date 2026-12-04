import { afterEach, expect, test, vi } from 'vitest';
import { RouteComparison, type TrialRequest } from '../src/lab/routeComparison';
import type { ComparisonRoute, FlightComparisonResult } from '../src/lab/flightComparison';

import { vec } from '../src/sim/vec';
import { ePilotKind, eFlightModelId } from '../src/sim/flight/enums';

class TrialWorker {
  static instances: TrialWorker[] = [];
  request?: TrialRequest;
  onmessage?: (event: { data: FlightComparisonResult }) => void;
  terminated = false;

  constructor() {
    TrialWorker.instances.push(this);
  }

  postMessage(request: TrialRequest): void {
    this.request = structuredClone(request);
  }

  terminate(): void {
    this.terminated = true;
  }

  deliver(pilot: ePilotKind): void {
    this.onmessage?.({ data: { pilot, status: 'arrived', leg: 1, elapsedSeconds: 10,
      deltaV: 1, positionError: 0, velocityError: 0 } });
  }
}

afterEach(function () {
  TrialWorker.instances = [];
  vi.unstubAllGlobals();
});

test('all three trials start together and late messages from a replaced route cannot fill its table', function () {
  vi.stubGlobal('Worker', TrialWorker);
  const route: ComparisonRoute = {
    model: eFlightModelId.M3, state: { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0, propellant: 1 },
    goals: [{ pos: vec(1, 0), arrive: vec(0, 0) }], startTick: 0,
  };
  const comparison = new RouteComparison();
  comparison.setRoute(route);
  comparison.runOrCancel();
  const [oldZem, oldBang, oldReactive] = TrialWorker.instances;
  expect(oldZem.request).toEqual({ route, pilot: 'zem' });
  expect(oldBang.request).toEqual({ route, pilot: 'bangBang' });
  expect(oldReactive.request).toEqual({ route, pilot: 'reactive' });

  comparison.setRoute({ ...route, model: eFlightModelId.M4 });
  expect(oldZem.terminated && oldBang.terminated && oldReactive.terminated).toBe(true);
  comparison.runOrCancel();
  const [, , , zem, bang, reactive] = TrialWorker.instances;
  bang.deliver(ePilotKind.BangBang);
  oldZem.deliver(ePilotKind.Zem);
  expect(comparison.state.phase).toBe('running');
  expect(Object.keys(comparison.state.results)).toEqual(['bangBang']);
  zem.deliver(ePilotKind.Zem);
  expect(comparison.state.phase).toBe('running');
  reactive.deliver(ePilotKind.Reactive);
  expect(comparison.state.phase).toBe('complete');
  expect(comparison.state.route?.model).toBe('m4');
  expect(Object.keys(comparison.state.results).sort()).toEqual(['bangBang', 'reactive', 'zem']);
});

test('vernier trials run all three installed controllers against the same captured hydrogen supply', function () {
  vi.stubGlobal('Worker', TrialWorker);
  const route: ComparisonRoute = {
    model: eFlightModelId.M8, state: { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0, propellant: 5 },
    goals: [{ pos: vec(1, 0), arrive: vec(0, 0) }], startTick: 0,
  };
  const comparison = new RouteComparison();
  comparison.setRoute(route);
  comparison.runOrCancel();
  expect(TrialWorker.instances).toHaveLength(3);
  const [zem, bang, reactive] = TrialWorker.instances;
  route.state.propellant = 0;
  expect(zem.request?.route.state.propellant).toBe(5);
  expect(bang.request?.route.state.propellant).toBe(5);
  expect(reactive.request?.route.state.propellant).toBe(5);
  expect(zem.request?.pilot).toBe('zem');
  expect(bang.request?.pilot).toBe('bangBang');
  expect(reactive.request?.pilot).toBe('reactive');
  zem.deliver(ePilotKind.Zem);
  bang.deliver(ePilotKind.BangBang);
  reactive.deliver(ePilotKind.Reactive);
  expect(comparison.state.phase).toBe('complete');
});
