import { expect, test } from 'vitest';
import { createFlight, VernierFlight } from '../src/sim/flight/installed';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { atGoal, tolerances, type Goal } from '../src/sim/flight/flightPilot';
import type { HullState } from '../src/sim/flight/hull';
import type { VernierCommand } from '../src/sim/flight/vernier/dynamics';
import { VernierZemPilot } from '../src/sim/flight/vernier/zem';
import { length, vec } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

const dt = SIM_DT;

function start(): HullState {
  return { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0,
    propellant: KESTREL.propellantCapacity };
}

function flyToDeadline(flight: VernierFlight, initial: HullState, goal: Goal) {
  const estimate = flight.estimate(initial, goal, dt);
  expect(Number.isFinite(estimate.ticks)).toBe(true);
  expect(Number.isInteger(estimate.ticks)).toBe(true);
  let state = initial;
  let farthest = initial.pos.x;
  for (let tick = 0; tick < estimate.ticks; tick++) {
    state = flight.step(state, goal, dt).state;
    farthest = Math.max(farthest, state.pos.x);
  }
  return { state, farthest, estimate };
}

for (const model of [eFlightModelId.M7, eFlightModelId.M8] as const) {
  test(model + ' ZEM reaches a 1 km stop on its first ETA without crossing the point', () => {
    const flight = createFlight(model, ePilotKind.Zem);
    const initial = start();
    const goal = { pos: vec(1, 0) };
    const result = flyToDeadline(flight, initial, goal);
    const tolerance = tolerances(flight.view(initial), goal, dt);
    // D5 previously crossed the target while the main engine was still turning,
    // then missed its own deadline and restarted the leg on the RCS rating.
    expect(result.farthest - goal.pos.x).toBeLessThanOrEqual(tolerance.pos);
    expect(atGoal(flight.view(result.state), goal, dt)).toBe(true);
    expect(flight.pilot.hasArrived(flight.view(result.state), goal, dt)).toBe(true);
    expect((flight.pilot as VernierZemPilot).retimes).toBe(0);
  });

  test(model + ' ZEM keeps the short RCS stop faster than an unnecessary main-engine reversal', () => {
    const flight = createFlight(model, ePilotKind.Zem);
    const initial = start();
    const goal = { pos: vec(0.001, 0) };
    const rcs = flight.view(initial).rcsAccel;
    // An affine rest-to-rest SIE profile fits the isotropic disk exactly when
    // N(N+1) >= 6*d/(R*dt²). This candidate needs no main-engine half-turn.
    const rcsTicks = Math.ceil((Math.sqrt(1 + 24 * goal.pos.x / (rcs * dt * dt)) - 1) / 2);
    const result = flyToDeadline(flight, initial, goal);
    expect(result.estimate.ticks).toBeLessThanOrEqual(rcsTicks);
    expect(atGoal(flight.view(result.state), goal, dt)).toBe(true);
  });

  test(model + ' preserves the active ZEM plan when cloned during a turn', () => {
    const flight = createFlight(model, ePilotKind.Zem);
    const goal = { pos: vec(1, 0) };
    let state = start();
    const deadline = flight.estimate(state, goal, dt).ticks;
    let elapsed = 0;
    while (elapsed < deadline && state.angVel === 0) {
      state = flight.step(state, goal, dt).state;
      elapsed++;
    }
    expect(Math.abs(state.angVel)).toBeGreaterThan(0);
    const clone = flight.clone();
    let copiedState = { ...state, pos: { ...state.pos }, vel: { ...state.vel } };
    expect(clone.estimate(copiedState, goal, dt)).toEqual(flight.estimate(state, goal, dt));
    for (; elapsed < deadline; elapsed++) {
      const original = flight.step(state, goal, dt);
      const copied = clone.step(copiedState, goal, dt);
      expect(copied).toEqual(original);
      expect(clone.pilot.ticksLeft).toBe(flight.pilot.ticksLeft);
      state = original.state;
      copiedState = copied.state;
    }
  });

  test(model + ' replaces an interrupted ZEM plan with the same plan as a fresh pilot', () => {
    const flight = createFlight(model, ePilotKind.Zem);
    const first = { pos: vec(1, 0) };
    let state = start();
    const deadline = flight.estimate(state, first, dt).ticks;
    for (let elapsed = 0; elapsed < deadline; elapsed++) {
      state = flight.step(state, first, dt).state;
      if (state.angVel !== 0) break;
    }
    expect(Math.abs(state.angVel)).toBeGreaterThan(0);
    const second = { pos: vec(-1, 0.5) };
    const fresh = flight.withPilot(ePilotKind.Zem);
    expect(flight.estimate(state, second, dt)).toEqual(fresh.estimate(state, second, dt));
    expect(flight.step(state, second, dt)).toEqual(fresh.step(state, second, dt));
    expect(flight.pilot.ticksLeft).toBe(fresh.pilot.ticksLeft);
  });
}

// The flight wrapper must preserve the attitude/coast command. These public
// fields deliberately separate a future burn direction from present translation.
type PointingCommand = VernierCommand & {
  targetHeading?: number;
  pointingTicks?: number;
  spin?: number;
  ticks?: number;
};

class FixedCommandPilot extends VernierZemPilot {
  constructor(private readonly command: PointingCommand) {
    super();
  }

  override steer(): PointingCommand {
    return this.command;
  }
}

for (const model of [eFlightModelId.M7, eFlightModelId.M8] as const) {
  test(model + ' forwards independent pointing when translation is zero', () => {
    const drive = createFlight(model, ePilotKind.Zem).propulsion;
    const command = { accel: vec(0, 0), targetHeading: Math.PI / 2, pointingTicks: 60, spin: 0 };
    const flight = new VernierFlight(drive, new FixedCommandPilot(command));
    const initial = start();
    const actual = flight.step(initial, { pos: vec(0, 1) }, dt);
    const direct = drive.step(initial, { ...command, dampRotation: true }, dt);
    expect(actual).toEqual(direct);
    expect(length(actual.state.vel)).toBe(0);
    expect(Math.abs(actual.state.angVel)).toBeGreaterThan(0);
  });

  test(model + ' coasts translation while pointing toward a future acceleration', () => {
    const drive = createFlight(model, ePilotKind.Zem).propulsion;
    const initial = start();
    const command = { accel: vec(0, drive.accelNow(initial.propellant)), ticks: 60 };
    const flight = new VernierFlight(drive, new FixedCommandPilot(command));
    const actual = flight.step(initial, { pos: vec(0, 1) }, dt);
    const direct = drive.step(initial, { ...command, dampRotation: true }, dt);
    expect(actual).toEqual(direct);
    expect(length(actual.state.vel)).toBe(0);
    expect(Math.abs(actual.state.angVel)).toBeGreaterThan(0);
    expect(actual.fuelUsed?.main).toBe(0);
    expect(actual.fuelUsed?.rcsTranslation).toBe(0);
    expect(actual.fuelUsed?.rcsRotation).toBeGreaterThan(0);
  });
}
