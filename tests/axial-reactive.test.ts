import { expect, test } from 'vitest';
import { addRoutePoint, createFlightState, goToPoint, stepFlightState, toggleKeepCourse } from '../src/sim/ship/flightState';
import { SIM_DT } from '../src/sim/clock';
import { RateLimitedReactivePilot } from '../src/sim/flight/axial/reactive';
import { atGoal } from '../src/sim/flight/flightPilot';
import { dot, length, normalize, scale, sub, vec } from '../src/sim/vec';
import { ePilotKind, eFlightModelId } from '../src/sim/flight/enums';

const A = vec(-86, -88);
const B = vec(151, -74);

test('the axial corner speed pays for a finite slew and degenerates to a stop at a reversal', () => {
  const pilot = new RateLimitedReactivePilot();
  const incoming = vec(100, 0), outgoing = vec(0, 65), accel = 0.002;
  const speed = (turnRate: number) => length(pilot.routeVelocity(incoming, outgoing, accel, { turnRate }));
  const fast = speed(1), slow = speed(0.1);
  expect(slow).toBeLessThan(fast);
  expect(slow * slow / accel + slow * (Math.PI / 2) / 0.1).toBeCloseTo(65 / 2, 10);
  expect(length(pilot.routeVelocity(incoming, scale(incoming, -1), accel))).toBe(0);
  expect(length(pilot.routeVelocity(incoming, vec(0, 0), accel))).toBe(0);
});

for (const model of [eFlightModelId.M3, eFlightModelId.M4] as const) {
  test.each(['STOP', 'COURSE'] as const)(model + ' releases the oblique anchor while closing and holds the final %s', mode => {
    const ship = createFlightState(model, ePilotKind.Reactive);
    const incoming = normalize(A), outgoing = normalize(sub(B, A));
    if (mode === 'COURSE') toggleKeepCourse(ship);
    goToPoint(ship, A);
    addRoutePoint(ship, B);
    while (ship.route!.index === 0 && ship.tick < 100_000) stepFlightState(ship, SIM_DT);
    expect(ship.route!.index).toBe(1);
    expect(dot(sub(A, ship.s.pos), incoming)).toBeGreaterThan(1);
    expect(dot(ship.s.vel, incoming)).toBeGreaterThan(0);
    let closest = length(sub(A, ship.s.pos));
    while (!(ship.route!.finished || ship.flight.pilot.arrived) && ship.tick < 200_000) {
      stepFlightState(ship, SIM_DT);
      closest = Math.min(closest, length(sub(A, ship.s.pos)));
    }
    expect(closest).toBeLessThan(length(A) / 4);
    if (mode === 'STOP') {
      expect(atGoal(ship.flight.view(ship.s), { pos: B }, SIM_DT)).toBe(true);
    } else {
      expect(ship.route!.finished).toBe(true);
      const r = sub(B, ship.s.pos);
      expect(Math.abs(r.x * outgoing.y - r.y * outgoing.x)).toBeLessThan(0.00005);
      expect(dot(ship.s.vel, outgoing)).toBeGreaterThan(0.1);
    }
    const fuelAtCapture = ship.s.propellant, velocity = { ...ship.s.vel };
    for (let tick = 0; tick < 600; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s.vel).toEqual(velocity);
    expect(ship.s.propellant).toBe(fuelAtCapture);
  });
}

test('SIE axial feedback uses available entry-axis thrust while turning toward the desired correction', () => {
  const pilot = new RateLimitedReactivePilot();
  const view = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 4, turnRate: Math.PI / 30, accel: 0.002 };
  const command = pilot.steer(view, { pos: vec(100, 0), arrive: vec(0.1, 0), via: true }, SIM_DT);
  expect(command.heading).toBe(0);
  expect(command.accel.x).toBeGreaterThan(0);
  expect(command.accel.x).toBeCloseTo(command.accel.y, 14);
  expect(length(command.accel)).toBeLessThanOrEqual(view.accel);
});

test('a fixed-axis reactive finish waits for entry alignment instead of creating side thrust', () => {
  const pilot = new RateLimitedReactivePilot();
  const view = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 4, turnRate: Math.PI / 30, accel: 0.002 };
  const command = pilot.steer(view, { pos: vec(100, 0) }, SIM_DT);
  expect(command.ticks).toBeGreaterThan(0);
  expect(command.accel.y).toBe(0);
  expect(command.accel.x).toBeGreaterThan(0);
});
