import { expect, test } from 'vitest';
import { SHIPS, massBudget } from '../src/sim/blueprints';
import { VernierFlight } from '../src/sim/flight/installed';
import { RCS_CHANNEL_SHARE } from '../src/sim/flight/vernier/dynamics';
import {
  createDefaultFlight, createFlightForecast, flightDeltaV, flightMassTonnes, flightWorldView, goToPoint,
  setFlightEffectiveness, setFlightStep, stepFlightState,
} from '../src/sim/ship/flightState';
import { deg, vec } from '../src/sim/vec';

test.each(Object.values(SHIPS).map(bp => [bp.id, bp] as const))('%s flies with its own tank, main drive and RCS', (_, blueprint) => {
  const ship = createDefaultFlight(blueprint);
  const capacity = blueprint.propellant.capacity_t;
  const { dry, wet } = massBudget(blueprint);
  const { engine, rcs } = blueprint.thruster;
  expect(ship.s.propellant).toBe(capacity);
  expect(flightWorldView(ship).propellantCapacity).toBe(capacity);
  expect(flightMassTonnes(ship)).toBe(wet);
  expect(flightDeltaV(ship)).toBeCloseTo(engine.exhaustVelocity_kms * Math.log(wet / dry), 12);

  if (!(ship.flight instanceof VernierFlight)) throw new Error('Expected M8 vernier flight');
  const drive = ship.flight.propulsion;
  expect(drive.accelNow(capacity)).toBeCloseTo(engine.thrust_kN / (1000 * wet), 12);
  expect(drive.rcsAccelNow(capacity)).toBeCloseTo(RCS_CHANNEL_SHARE * rcs.translationThrust_kN / (1000 * wet), 12);
  expect(drive.angularAccelNow(capacity)).toBeCloseTo(RCS_CHANNEL_SHARE * deg(rcs.angularAccel_degs2), 12);
  expect(drive.maxTurnRate).toBeCloseTo(deg(rcs.maxTurnRate_degs), 12);
  const { dryLength_m, tankLength_m, tankRadius_m } = blueprint.massGeometry;
  ship.s.propellant = capacity / 2;
  expect(flightMassTonnes(ship)).toBe(dry + capacity / 2);
  const expectedInertia = (dry * dryLength_m ** 2 + capacity / 2 * (tankLength_m ** 2 + 3 * tankRadius_m ** 2)) * 1000 / 12;
  expect(drive.inertiaOf(ship.s.propellant) / expectedInertia).toBeCloseTo(1, 12);
});

test('a degraded patrol boat flies the forecast with its own thrusters and tank', () => {
  const blueprint = SHIPS.lancer;
  const ship = createDefaultFlight(blueprint);
  setFlightEffectiveness(ship, 0.5, 0.25);
  const drive = ship.flight.propulsion;
  const propellant = blueprint.propellant.capacity_t;
  const { engine, rcs } = blueprint.thruster;
  expect(drive.accelNow(propellant)).toBeCloseTo(0.5 * engine.thrust_kN / (1000 * massBudget(blueprint).wet), 12);
  if (!(ship.flight instanceof VernierFlight)) throw new Error('Expected M8 vernier flight');
  expect(ship.flight.propulsion.rcsFullFlow).toBeCloseTo(0.25 * rcs.translationThrust_kN / (1000 * rcs.exhaustVelocity_kms), 12);
  const fitted = ship.flight;
  setFlightEffectiveness(ship, 0.5, 0.25);
  expect(ship.flight).toBe(fitted);

  setFlightStep(ship, 1);
  goToPoint(ship, vec(20, 40));
  const preview = createFlightForecast(1).updateWithEnd(ship, ship.version, 20);
  expect(preview.end.tick).toBe(20);
  expect(preview.end.s.propellant).toBeLessThan(propellant);
  expect(ship.s.propellant).toBe(propellant);
  for (let i = 0; i < 20; i++) stepFlightState(ship);
  expect(ship.s).toEqual(preview.end.s);
});
