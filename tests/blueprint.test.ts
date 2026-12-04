import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { createFlightState, flightDeltaV, flightMaxAccel } from '../src/sim/ship/flightState';
import { blueprintSummary, KESTREL_BLUEPRINT, massBudget, specFromBlueprint } from '../src/sim/blueprints';
import { deg } from '../src/sim/vec';
import { eFlightModelId } from '../src/sim/flight/enums';

test('mass budget adds the groups up in Atomic Rockets notation', () => {
  const m = massBudget(KESTREL_BLUEPRINT);
  expect(m.thruster).toBe(50 + 103 + 25); // engine + tanks + RCS
  expect(m.propulsion).toBe(m.thruster + 40); // + power plant and radiators
  expect(m.inert).toBe(m.propulsion + 112); // + structure
  expect(m.payload).toBe(20 + 5 + 15 + 30); // habitat, command, sensors, weapons
  expect(m.dry).toBe(400);
  expect(m.wet).toBe(400 + KESTREL_BLUEPRINT.propellant.capacity_t);
  expect(m.massRatio).toBe(m.wet / 400);
  expect(m.structure / m.dry).toBeCloseTo(112 / 400, 12); // original structure retained after cooling allowance
  expect(KESTREL_BLUEPRINT.thruster.tanks_t / m.propellant).toBeLessThan(0.15); // tankage assumption
});

test('spec converts blueprint units (degrees → radians, km/s kept) and takes the dry mass from the budget', () => {
  const spec = specFromBlueprint(KESTREL_BLUEPRINT);
  expect(spec.maxAngRate).toBeCloseTo(deg(6), 12);
  expect(spec.maxAngAccel).toBeCloseTo(deg(1), 12);
  expect(spec.exhaustVelocity).toBe(182);
  expect(spec.dryMass).toBe(400);
});

test('the installed full-tank M6 matches the blueprint design numbers', () => {
  const ship = createFlightState(eFlightModelId.M6);
  expect(flightDeltaV(ship)).toBeCloseTo(182 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / 400), 9);
  expect(flightMaxAccel(ship)).toBeCloseTo(3500 / (KESTREL.dryMass + KESTREL.propellantCapacity) / 1000, 12);
});

test('blueprintSummary reports the derived figures for docs and HUD', () => {
  const s = blueprintSummary(KESTREL_BLUEPRINT);
  expect(s.deltaV_kms).toBeCloseTo(182 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / 400), 2);
  expect(s.accelFull_ms2).toBeCloseTo(3500 / (KESTREL.dryMass + KESTREL.propellantCapacity), 3);
  expect(s.accelDry_ms2).toBeCloseTo(8.750, 3); // 0.89 g
  expect(s.fullBurnTime_s).toBeCloseTo(KESTREL_BLUEPRINT.propellant.capacity_t / (3.5 / 182), 9); // F/Ve = 19.23 kg/s
  expect(s.jetPower_GW).toBeCloseTo(318.5, 9); // Derated NSWR: F*Ve/2, not electrical load or emitted IR
  expect(s.engineThrustToWeight).toBeCloseTo(7.138, 2); // Includes the conceptual 50 t installed NSWR
  expect(s.flipTime_s).toBeCloseTo(36, 9);
  expect(s.rcsAccelFull_ms2).toBeCloseTo(225 / (400 + KESTREL_BLUEPRINT.propellant.capacity_t), 9); // M7/M8 translation channel at launch
});
