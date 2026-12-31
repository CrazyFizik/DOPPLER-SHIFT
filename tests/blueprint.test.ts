import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { createFlightState, flightDeltaV, flightMaxAccel } from '../src/sim/ship/flightState';
import { blueprintSummary, KESTREL_BLUEPRINT, massBudget, specFromBlueprint } from '../src/sim/blueprints';
import { deg } from '../src/sim/vec';
import { eFlightModelId } from '../src/sim/flight/enums';

test('mass budget adds the groups up in Atomic Rockets notation', () => {
  const m = massBudget(KESTREL_BLUEPRINT);
  expect(m.thruster).toBe(85 + 95 + 20); // engine + tanks + RCS
  expect(m.propulsion).toBe(m.thruster + 40); // + power plant and radiators
  expect(m.inert).toBe(m.propulsion + 90); // + structure
  expect(m.payload).toBe(20 + 5 + 15 + 52 + 2); // habitat, command, sensors, weapons and CMEE
  expect(m.dry).toBe(424);
  expect(m.wet).toBe(424 + KESTREL_BLUEPRINT.propellant.capacity_t);
  expect(m.massRatio).toBe(m.wet / 424);
  expect(m.structure / m.dry).toBeCloseTo(90 / 424, 12);
  expect(KESTREL_BLUEPRINT.thruster.tanks_t / m.propellant).toBeLessThan(0.15); // tankage assumption
});

test('spec converts blueprint units (degrees → radians, km/s kept) and takes the dry mass from the budget', () => {
  const spec = specFromBlueprint(KESTREL_BLUEPRINT);
  expect(spec.maxAngRate).toBeCloseTo(deg(6), 12);
  expect(spec.maxAngAccel).toBeCloseTo(deg(1), 12);
  expect(spec.exhaustVelocity).toBe(182);
  expect(spec.dryMass).toBe(424);
});

test('the installed full-tank M6 matches the blueprint design numbers', () => {
  const ship = createFlightState(eFlightModelId.M6);
  expect(flightDeltaV(ship)).toBeCloseTo(182 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / KESTREL.dryMass), 9);
  expect(flightMaxAccel(ship)).toBeCloseTo(12000 / (KESTREL.dryMass + KESTREL.propellantCapacity) / 1000, 12);
});

test('blueprintSummary reports the derived figures for docs and HUD', () => {
  const s = blueprintSummary(KESTREL_BLUEPRINT);
  expect(s.deltaV_kms).toBeCloseTo(182 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / KESTREL.dryMass), 2);
  expect(s.deltaV_kms).toBeCloseTo(192.65, 2);
  expect(s.accelFull_ms2).toBeCloseTo(12000 / (KESTREL.dryMass + KESTREL.propellantCapacity), 3); // 1.0 g
  expect(s.accelDry_ms2).toBeCloseTo(12000 / 424, 3); // 2.9 g
  expect(s.fullBurnTime_s).toBeCloseTo(KESTREL_BLUEPRINT.propellant.capacity_t / (12 / 182), 9); // F/Ve = 65.93 kg/s
  expect(s.jetPower_GW).toBeCloseTo(1092, 9); // NSWR at baseline specific power: F*Ve/2, not electrical load or emitted IR
  expect(s.engineThrustToWeight).toBeCloseTo(12000 / (85 * 9.80665), 2); // Includes the 85 t installed NSWR
  expect(s.flipTime_s).toBeCloseTo(36, 9);
  expect(s.rcsAccelFull_ms2).toBeCloseTo(225 / (424 + KESTREL_BLUEPRINT.propellant.capacity_t), 9); // M7/M8 translation channel at launch
});
