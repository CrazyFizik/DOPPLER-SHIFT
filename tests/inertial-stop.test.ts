import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { addRoutePoint, createFlightState, goToPoint, flightWorldView, stepFlightState, orderStop } from '../src/sim/ship/flightState';
import { comparePilotRoute, plotComparisonRoute } from '../src/lab/flightComparison';
import { SIM_DT } from '../src/sim/clock';
import { length, sub, vec } from '../src/sim/vec';

// Equal SIE impulses d = speed/N leave m_N = m_0 (1 - d/Ve)^N.
// Counts are the independently evaluated entry-thrust limits for these fixtures.
function fundedFuel(model: 'm5' | 'm6', speed: number, count: number): number {
  if (model === 'm5') {
    return (KESTREL.dryMass + KESTREL.propellantCapacity) * speed / 35;
  }
  return 515 * Math.expm1(-count * Math.log1p(-speed / (count * 35)));
}

function residualSpeed(model: 'm5' | 'm6', fuel: number, speed: number, count: number): number {
  if (model === 'm5') {
    return Math.max(0, speed - 35 * fuel / (KESTREL.dryMass + KESTREL.propellantCapacity));
  }
  const impulse = speed / count;
  const logRatio = Math.log1p(-impulse / 35);
  const full = Math.min(count, Math.floor(Math.log(515 / (515 + fuel)) / logRatio));
  const mass = (515 + fuel) * Math.exp(full * logRatio);
  const lastImpulse = 35 * Math.max(0, mass - 515) / mass;
  return Math.max(0, speed - full * impulse - lastImpulse);
}

test.each(['zem', 'bangBang', 'reactive'] as const)('M6 %s does not certify a continuum-funded tank for a discrete STOP', function (kind) {
  const ship = createFlightState('m6', kind);
  ship.s.heading = Math.PI;
  ship.s.vel = vec(0.001, 0);
  ship.s.propellant = 515 * Math.expm1(0.001 / 35);
  expect(Math.ceil(0.001 / (ship.flight.propulsion.accelNow(ship.s.propellant) * SIM_DT))).toBe(9);
  orderStop(ship);
  const goal = { pos: ship.route!.points[0] };
  expect(ship.flight.estimate(ship.s, goal, SIM_DT).ticks).toBe(Infinity);
  stepFlightState(ship, SIM_DT);
  expect(ship.flight.pilot.ticksLeft).toBe(0);
  expect(length(ship.s.vel)).toBeLessThan(0.001);
});

for (const model of ['m5', 'm6'] as const) {
  test.each(['zem', 'bangBang', 'reactive'] as const)(`${model} %s distinguishes the last funded STOP from a one-kilogram shortfall`, function (kind) {
    const required = fundedFuel(model, 1, 9085);
    for (const shortage of [0, 0.001]) {
      const ship = createFlightState(model, kind);
      ship.s.propellant = required - shortage;
      const totalTicks = Math.ceil(1 / (ship.flight.propulsion.accelNow(ship.s.propellant) * SIM_DT));
      const expectedResidual = residualSpeed(model, ship.s.propellant, 1, totalTicks);
      ship.s.heading = Math.PI;
      ship.s.vel = vec(1, 0);
      orderStop(ship);
      const target = ship.route!.points[0];
      const trial = plotComparisonRoute(model, ship.s, 0, [target], false);
      const replay = comparePilotRoute(trial, kind);
      for (let i = 0; i < totalTicks + 2; i++) {
        stepFlightState(ship, SIM_DT);
      }
      const status = flightWorldView(ship).status;
      expect(ship.s.propellant).toBe(0);
      expect(length(ship.s.vel)).toBeCloseTo(expectedResidual, 11);
      if (shortage === 0) {
        expect(status).toBe('done');
        expect(replay.status).toBe('arrived');
        expect(length(ship.s.vel)).toBeLessThan(1e-11);
        expect(length(sub(ship.s.pos, target))).toBeLessThan(1e-6);
      } else {
        expect(status).toBe('noPropellant');
        expect(replay.status).toBe('dry');
      }
    }
  });

  test(`${model} completes a funded reversal waypoint before flagging its unfunded return leg`, function () {
    const ship = createFlightState(model);
    ship.s.propellant = fundedFuel(model, 1, 9085);
    ship.s.heading = Math.PI;
    ship.s.vel = vec(1, 0);
    orderStop(ship);
    const turn = ship.route!.points[0];
    goToPoint(ship, turn);
    addRoutePoint(ship, vec(0, 0));
    const burnTicks = Math.ceil(1 / (ship.flight.propulsion.accelNow(ship.s.propellant) * SIM_DT));
    for (let i = 0; i < burnTicks + 2; i++) {
      stepFlightState(ship, SIM_DT);
    }
    expect(ship.route!.index).toBe(1);
    expect(flightWorldView(ship).status).toBe('noPropellant');
  });
}

test.each(['zem', 'bangBang', 'reactive'] as const)('M6 %s retains the STOP ignition tick if its spinning nose becomes ready one tick early', function (kind) {
  for (const spin of [Math.PI / 30, -Math.PI / 30]) {
    const ship = createFlightState('m6', kind);
    ship.s.heading = 0;
    ship.s.angVel = spin;
    ship.s.vel = vec(0.5, 0);
    ship.s.propellant = fundedFuel('m6', 0.5, 4478);
    orderStop(ship);
    const target = ship.route!.points[0];
    const budget = ship.flight.estimate(ship.s, { pos: target }, SIM_DT).ticks;
    expect(Number.isFinite(budget)).toBe(true);
    for (let i = 0; i <= budget; i++) {
      if (i > 0 && i < budget && ship.thrust === 0) {
        expect(ship.flight.estimate(ship.s, { pos: target }, SIM_DT).ticks).toBe(budget - i);
      }
      stepFlightState(ship, SIM_DT);
    }
    expect(flightWorldView(ship).status).toBe('done');
    expect(length(sub(ship.s.pos, target))).toBeLessThan(0.000001);
    expect(length(ship.s.vel)).toBeLessThan(1e-11);
  }
});
