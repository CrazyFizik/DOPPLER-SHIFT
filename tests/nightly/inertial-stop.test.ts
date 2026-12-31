import { KESTREL } from '../../src/sim/blueprints';
import { expect, test } from 'vitest';
import { addRoutePoint, createFlightState, goToPoint, flightWorldView, stepFlightState, orderStop, setAccelLimit } from '../../src/sim/ship/flightState';
import { comparePilotRoute, plotComparisonRoute } from '../../src/lab/flightComparison';
import { SIM_DT } from '../../src/sim/clock';
import { length, sub, vec } from '../../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

// Equal SIE impulses d = speed/N leave m_N = m_0 (1 - d/Ve)^N.
// The entry-thrust bound determines the equal-impulse count, independently of the pilot.
function fundedFuel(model: eFlightModelId.M5 | eFlightModelId.M6, speed: number): number {
  if (model === eFlightModelId.M5) {
    return (KESTREL.dryMass + KESTREL.propellantCapacity) * speed / KESTREL.exhaustVelocity;
  }
  let count = Math.ceil(speed * KESTREL.dryMass * Math.exp(speed / KESTREL.exhaustVelocity) / (KESTREL.maxThrust / 1000 * SIM_DT));
  let fuel = KESTREL.dryMass * Math.expm1(-count * Math.log1p(-speed / (count * KESTREL.exhaustVelocity)));
  // Discrete impulse accounting can move an exact integer boundary by one tick.
  while (speed * (KESTREL.dryMass + fuel) > count * KESTREL.maxThrust / 1000 * SIM_DT) {
    count++;
    fuel = KESTREL.dryMass * Math.expm1(-count * Math.log1p(-speed / (count * KESTREL.exhaustVelocity)));
  }
  return fuel;
}

function residualSpeed(model: eFlightModelId.M5 | eFlightModelId.M6, fuel: number, speed: number, count: number): number {
  if (model === eFlightModelId.M5) {
    return Math.max(0, speed - KESTREL.exhaustVelocity * fuel / (KESTREL.dryMass + KESTREL.propellantCapacity));
  }
  const impulse = speed / count;
  const logRatio = Math.log1p(-impulse / KESTREL.exhaustVelocity);
  const full = Math.min(count, Math.floor(Math.log(KESTREL.dryMass / (KESTREL.dryMass + fuel)) / logRatio));
  const mass = (KESTREL.dryMass + fuel) * Math.exp(full * logRatio);
  const lastImpulse = KESTREL.exhaustVelocity * Math.max(0, mass - KESTREL.dryMass) / mass;
  return Math.max(0, speed - full * impulse - lastImpulse);
}

test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)('M6 %s does not certify a continuum-funded tank for a discrete STOP', function (kind) {
  const ship = createFlightState(eFlightModelId.M6, kind);
  setAccelLimit(ship, Infinity); // The certificate below compares counts at the full rated thrust.
  ship.s.heading = Math.PI;
  ship.s.vel = vec(0.001, 0);
  ship.s.propellant = KESTREL.dryMass * Math.expm1(0.001 / KESTREL.exhaustVelocity);
  expect(Math.ceil(0.001 / (ship.flight.propulsion.accelNow(ship.s.propellant) * SIM_DT)))
    .toBe(Math.ceil(0.001 * (KESTREL.dryMass + ship.s.propellant) / (KESTREL.maxThrust / 1000 * SIM_DT)));
  orderStop(ship);
  const goal = { pos: ship.route!.points[0] };
  expect(ship.flight.estimate(ship.s, goal, SIM_DT).ticks).toBe(Infinity);
  stepFlightState(ship, SIM_DT);
  expect(ship.flight.pilot.ticksLeft).toBe(0);
  expect(length(ship.s.vel)).toBeLessThan(0.001);
});

for (const model of [eFlightModelId.M5, eFlightModelId.M6] as const) {
  test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)(`${model} %s distinguishes the last funded STOP from a one-kilogram shortfall`, function (kind) {
    const required = fundedFuel(model, 1);
    for (const shortage of [0, 0.001]) {
      const ship = createFlightState(model, kind);
      setAccelLimit(ship, Infinity); // fundedFuel and the residual are derived at the full rated thrust.
      ship.s.propellant = required - shortage;
      const entryMass = ship.flight.propulsion.massOf(ship.s.propellant);
      const totalTicks = Math.ceil(entryMass / (KESTREL.maxThrust / 1000 * SIM_DT));
      const expectedResidual = residualSpeed(model, ship.s.propellant, 1, totalTicks);
      ship.s.heading = Math.PI;
      ship.s.vel = vec(1, 0);
      orderStop(ship);
      const target = ship.route!.points[0];
      const trial = plotComparisonRoute(model, ship.s, 0, [target], false, undefined, Infinity);
      const replay = comparePilotRoute(trial, kind);
      for (let i = 0; i < totalTicks + 2; i++) {
        stepFlightState(ship, SIM_DT);
      }
      const status = flightWorldView(ship).status;
      expect(length(ship.s.vel)).toBeCloseTo(expectedResidual, 11);
      if (shortage === 0) {
        // The analytic tank pays for N floating-point debits. Only their
        // accumulated roundoff may remain after the last funded impulse.
        expect(ship.s.propellant).toBeGreaterThanOrEqual(0);
        expect(ship.s.propellant).toBeLessThanOrEqual(required * totalTicks * Number.EPSILON);
        expect(status).toBe('done');
        expect(replay.status).toBe('arrived');
        expect(length(ship.s.vel)).toBeLessThan(1e-11);
        expect(length(sub(ship.s.pos, target))).toBeLessThan(1e-6);
      } else {
        expect(ship.s.propellant).toBe(0);
        expect(status).toBe('noPropellant');
        expect(replay.status).toBe('dry');
      }
    }
  });

  test(`${model} completes a funded reversal waypoint before flagging its unfunded return leg`, function () {
    const ship = createFlightState(model);
    ship.s.propellant = fundedFuel(model, 1);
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

test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)('M6 %s retains the STOP ignition tick if its spinning nose becomes ready one tick early', function (kind) {
  for (const spin of [Math.PI / 30, -Math.PI / 30]) {
    const ship = createFlightState(eFlightModelId.M6, kind);
    ship.s.heading = 0;
    ship.s.angVel = spin;
    ship.s.vel = vec(0.5, 0);
    ship.s.propellant = fundedFuel(eFlightModelId.M6, 0.5);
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
