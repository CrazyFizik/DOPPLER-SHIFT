// Kestrel actuator ratings at the game's 60 Hz tick.
import { expect, test } from 'vitest';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { ConstantMassAxial, VariableMassAxial, rateLimitedCoastTicks, type AxialState } from '../src/sim/flight/axial/dynamics';
import { deg, fromAngle, length, sub, vec, wrapAngle } from '../src/sim/vec';

const ratings = { thrust: KESTREL.maxThrust, exhaustVelocity: KESTREL.exhaustVelocity, maxTurnRate: KESTREL.maxAngRate };

function rest(heading: number): AxialState {
  return { pos: vec(0, 0), vel: vec(0, 0), heading, propellant: KESTREL.propellantCapacity };
}

test('Kestrel completes the 90° M3 slew in 900 dark ticks and then lights', function () {
  const ship = new ConstantMassAxial({ ...ratings, mass: KESTREL.dryMass + KESTREL.propellantCapacity });
  let s = rest(Math.PI / 2);
  const east = { accel: vec(1e-3, 0) };
  const darkTicks = rateLimitedCoastTicks(ship.maxTurnRate, Math.PI / 2, SIM_DT);
  expect(darkTicks).toBe(900);
  for (let n = 0; n < darkTicks; n++) {
    const next = ship.step(s, east, SIM_DT);
    expect(next.throttle).toBe(0);
    s = next.state;
  }
  const ignition = ship.step(s, east, SIM_DT);
  expect(ignition.throttle).toBeGreaterThan(0);
  expect(ignition.state.heading).toBe(0);
  expect(length(sub(ignition.state.vel, vec(1e-3 * SIM_DT, 0)))).toBeLessThan(1e-18);
});

test('M4 rotates the shorter way across the heading seam and coasts during the turn', function () {
  const ship = new VariableMassAxial({ ...ratings, dryMass: KESTREL.dryMass });
  const initial = rest(deg(179));
  const next = ship.step(initial, { accel: fromAngle(deg(-170), 1e-3) }, SIM_DT);
  expect(wrapAngle(next.state.heading - initial.heading)).toBeCloseTo(ship.maxTurnRate * SIM_DT, 14);
  expect(next.state.vel).toEqual(initial.vel);
  expect(next.throttle).toBe(0);
});
