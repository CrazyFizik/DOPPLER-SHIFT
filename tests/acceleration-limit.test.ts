import { describe, expect, test } from 'vitest';
import { designAcceleration, KESTREL_BLUEPRINT, SHIPS } from '../src/sim/blueprints';
import { eFlightModelId, eOrderStatus, ePilotKind } from '../src/sim/flight/enums';
import {
  createDefaultFlight, createFlightState, flightWorldView, goToPoint, orderStop, setAccelLimit,
  setFlightEffectiveness, setFlightStep, stepFlightState, type FlightState,
} from '../src/sim/ship/flightState';
import { length, vec } from '../src/sim/vec';

// The ceiling caps the acceleration the main drive is commanded to deliver; the drive's
// capability stays in its rated thrust. Pilots read the capped acceleration and plan with it.

const MODELS = [eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4,
  eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8] as const;
const PILOTS = [ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const;
const DESIGN = designAcceleration(KESTREL_BLUEPRINT);
const DT = 1;

/** The main drive's available acceleration now (M7 and M8 add their uncapped translation jets elsewhere). */
const mainNow = (ship: FlightState) => ship.flight.propulsion.accelNow(ship.s.propellant);

/** Main-drive acceleration commanded on the last step, from its mean throttle at the entry mass. */
function mainAccel(ship: FlightState, entryPropellant: number): number {
  const drive = ship.flight.propulsion;
  return ship.thrust * drive.ratings.thrust / (1000 * drive.massOf(entryPropellant));
}

/** Fly the current order to completion; returns the peak commanded main acceleration and speed. */
function fly(ship: FlightState, maxTicks: number, during?: (tick: number) => void): { peak: number; speed: number; ticks: number } {
  let peak = 0;
  let speed = 0;
  for (let tick = 0; tick < maxTicks; tick++) {
    during?.(tick);
    const propellant = ship.s.propellant;
    stepFlightState(ship, DT);
    peak = Math.max(peak, mainAccel(ship, propellant) / ship.accelLimit);
    speed = Math.max(speed, length(ship.s.vel));
    if (flightWorldView(ship).status === eOrderStatus.Done) return { peak, speed, ticks: tick };
  }
  throw new Error(`${ship.model}/${ship.flight.pilot.kind}: no arrival in ${maxTicks} ticks`);
}

function ship(model: eFlightModelId, pilot: ePilotKind, limit: number): FlightState {
  const helm = createFlightState(model, pilot, undefined, KESTREL_BLUEPRINT);
  setFlightStep(helm, DT);
  setAccelLimit(helm, limit);
  return helm;
}

describe('acceleration ceiling', () => {
  test('a game ship starts with its design ceiling: the full-load acceleration', () => {
    for (const blueprint of Object.values(SHIPS)) {
      const helm = createDefaultFlight(blueprint);
      expect(helm.accelLimit).toBe(designAcceleration(blueprint));
      expect(mainNow(helm)).toBeCloseTo(helm.accelLimit, 15);
      // Draining the tank raises the capability, not the commanded acceleration.
      helm.s.propellant = blueprint.propellant.capacity_t / 4;
      expect(mainNow(helm)).toBe(helm.accelLimit);
    }
  });

  for (const model of MODELS) {
    test.each(PILOTS.flatMap(pilot => [1, 0.5].map(share => [pilot, share] as const)))(
      `${model} %s reaches and stops at a point within a ceiling of %s × the design`, (pilot, share) => {
        const helm = ship(model, pilot, share * DESIGN);
        helm.s.propellant = KESTREL_BLUEPRINT.propellant.capacity_t / 2;
        goToPoint(helm, vec(300, 120));
        const result = fly(helm, 20_000);
        expect(result.peak).toBeLessThanOrEqual(1 + 1e-9);
        expect(length(helm.s.vel)).toBeLessThan(1e-3);
      });
  }

  test.each(PILOTS)('M8 %s re-plans when the ceiling halves in mid-burn and still arrives', pilot => {
    const helm = ship(eFlightModelId.M8, pilot, DESIGN);
    goToPoint(helm, vec(400, -200));
    const result = fly(helm, 20_000, tick => { if (tick === 60) setAccelLimit(helm, DESIGN / 2); });
    expect(helm.accelLimit).toBe(DESIGN / 2);
    expect(result.peak).toBeLessThanOrEqual(1 + 1e-9);
  });

  test.each(MODELS)('%s STOP keeps braking on the current track across a drive loss and recovery', model =>
  {
    for (const pilot of PILOTS)
    {
      const helm = ship(model, pilot, DESIGN);
      helm.s.heading = Math.PI;
      helm.s.vel = vec(1, 0);
      orderStop(helm);
      const original = helm.route?.points[0];
      for (let tick = 0; tick < 10; tick++) stepFlightState(helm);
      setAccelLimit(helm, DESIGN / 2);
      if (original) expect(helm.route!.points[0].x, pilot).toBeGreaterThan(original.x);
      for (let tick = 0; tick < 10; tick++) stepFlightState(helm);
      setFlightEffectiveness(helm, 0, 0);
      const speed = helm.s.vel.x;
      for (let tick = 0; tick < 10; tick++) stepFlightState(helm);
      expect(helm.s.vel.x).toBe(speed);
      setFlightEffectiveness(helm, 1, 1);
      const target = helm.route?.points[0];
      if (original) expect(target!.x, pilot).toBeGreaterThan(original.x);
      let last = speed;
      const result = fly(helm, Math.ceil(speed / (DESIGN / 2 * DT)) + 2, () =>
      {
        expect(helm.s.vel.x, pilot).toBeLessThanOrEqual(last);
        expect(helm.s.vel.x, pilot).toBeGreaterThanOrEqual(0);
        last = helm.s.vel.x;
      });
      expect(result.peak).toBeLessThanOrEqual(1 + 1e-9);
      expect(helm.s.vel).toEqual(vec(0, 0));
      if (target) expect(helm.s.pos.x).toBeCloseTo(target.x, 9);
    }
  });

  test.each(PILOTS)('M8 %s keeps both the route speed limit and the ceiling', pilot => {
    const helm = ship(eFlightModelId.M8, pilot, DESIGN);
    const limit = 0.2;
    goToPoint(helm, vec(2_000, 0), limit);
    const result = fly(helm, 40_000);
    expect(result.peak).toBeLessThanOrEqual(1 + 1e-9);
    expect(result.speed).toBeLessThan(limit * 1.05);
  });

  test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s stops from a fast pass under the ceiling, burning the budget', model => {
    const helm = ship(model, ePilotKind.BangBang, DESIGN);
    helm.s.propellant = 1;
    helm.s.heading = Math.PI;
    helm.s.vel = vec(0.05, 0);
    orderStop(helm);
    const result = fly(helm, 10_000);
    expect(result.peak).toBeLessThanOrEqual(1 + 1e-9);
    expect(length(helm.s.vel)).toBeLessThan(1e-9);
  });

  test('a damaged drive loses thrust below the ceiling and keeps the ceiling above it', () => {
    const helm = createDefaultFlight(SHIPS.burevestnik);
    const ceiling = helm.accelLimit;
    setFlightEffectiveness(helm, 0.5, 1);
    // Full tanks: half thrust is below the full-load ceiling, so the loss shows at once.
    expect(mainNow(helm)).toBeCloseTo(ceiling / 2, 12);
    // A light ship has reserve: half thrust still reaches the ceiling.
    helm.s.propellant = 1e-6;
    expect(mainNow(helm)).toBe(ceiling);
    // A failed drive gives nothing.
    setFlightEffectiveness(helm, 0, 1);
    expect(mainNow(helm)).toBe(0);
  });
});
