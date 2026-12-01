import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { createFlightState, flightDeltaV, flightMaxAccel } from '../src/sim/ship/flightState';
import { blueprintSummary, KESTREL_BLUEPRINT, massBudget, specFromBlueprint } from '../src/sim/blueprints';
import { deg } from '../src/sim/vec';

test('mass budget adds the groups up in Atomic Rockets notation', () => {
  const m = massBudget(KESTREL_BLUEPRINT);
  expect(m.thruster).toBe(200 + 103 + 5); // engine + tanks + RCS
  expect(m.propulsion).toBe(m.thruster + 25); // + power plant
  expect(m.inert).toBe(m.propulsion + 112); // + structure
  expect(m.payload).toBe(20 + 5 + 15 + 30); // habitat, command, sensors, weapons
  expect(m.dry).toBe(515);
  expect(m.wet).toBe(515 + KESTREL_BLUEPRINT.propellant.capacity_t);
  expect(m.massRatio).toBe(m.wet / 515);
  expect(m.structure / m.dry).toBeCloseTo(0.217, 3); // NASA typical share
  expect(KESTREL_BLUEPRINT.thruster.tanks_t / m.propellant).toBeLessThan(0.15); // tankage assumption
});

test('spec converts blueprint units (degrees → radians, km/s kept) and takes the dry mass from the budget', () => {
  const spec = specFromBlueprint(KESTREL_BLUEPRINT);
  expect(spec.maxAngRate).toBeCloseTo(deg(6), 12);
  expect(spec.maxAngAccel).toBeCloseTo(deg(1), 12);
  expect(spec.exhaustVelocity).toBe(35);
  expect(spec.dryMass).toBe(515);
});

test('the installed full-tank M6 matches the blueprint design numbers', () => {
  const ship = createFlightState('m6');
  expect(flightDeltaV(ship)).toBeCloseTo(35 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / 515), 9);
  expect(flightMaxAccel(ship)).toBeCloseTo(3500 / (KESTREL.dryMass + KESTREL.propellantCapacity) / 1000, 12);
});

test('blueprintSummary reports the derived figures for docs and HUD', () => {
  const s = blueprintSummary(KESTREL_BLUEPRINT);
  expect(s.deltaV_kms).toBeCloseTo(35 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / 515), 2);
  expect(s.accelFull_ms2).toBeCloseTo(3500 / (KESTREL.dryMass + KESTREL.propellantCapacity), 3);
  expect(s.accelDry_ms2).toBeCloseTo(6.796, 3); // 0.69 g
  expect(s.fullBurnTime_s).toBeCloseTo(KESTREL_BLUEPRINT.propellant.capacity_t / 0.1, 9); // 100 kg/s
  expect(s.jetPower_GW).toBeCloseTo(61.25, 9); // Atomic Rockets "NTR Gas/Open": 61.25 GW
  expect(s.engineThrustToWeight).toBeCloseTo(1.784, 2); // Atomic Rockets: 1.784 (with g = 9.81)
  expect(s.flipTime_s).toBeCloseTo(36, 9);
  expect(s.rcsAccelFull_ms2).toBeCloseTo(225 / (515 + KESTREL_BLUEPRINT.propellant.capacity_t), 9); // M7/M8 translation channel at launch
});
