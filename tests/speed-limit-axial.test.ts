import { expect, it } from 'vitest';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import { limitCommand, type CruiseLeg } from '../src/sim/flight/speedLimit';
import { createFlightState, goToPoint, setFlightEffectiveness, setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import { deg, dot, fromAngle, length, sub, vec } from '../src/sim/vec';

const control: CruiseLeg = {
  index: 0, limit: 1, active: true,
  command: { accel: vec(0, 0.002), dampRotation: true },
};
const goal = { pos: vec(0, 500) };

it.each([eFlightModelId.M3, eFlightModelId.M4])(
  '%s can ignite after a rate-limited turn and cross an oblique KEEP point on the first pass', model => {
    const ship = createFlightState(model, ePilotKind.BangBang);
    setFlightStep(ship, 1);
    ship.keepCourse = true;
    ship.s.heading = deg(90 - 43);
    ship.s.vel = fromAngle(ship.s.heading, 1.262);
    const point = fromAngle(deg(90 - 46), 5_200);
    const limit = 3.3493;
    goToPoint(ship, point, limit);
    let peak = 0;
    for (let i = 0; i < 2_300 && dot(sub(point, ship.s.pos), point) > 0; i++) {
      stepFlightState(ship);
      peak = Math.max(peak, length(ship.s.vel));
    }
    expect(dot(sub(point, ship.s.pos), point)).toBeLessThanOrEqual(0);
    expect(peak).toBeLessThanOrEqual(limit + 1e-9);
    stepFlightState(ship);
    expect(ship.route?.finished).toBe(true);
  });

it.each([eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8])(
  '%s caps the delivered nose projection with no translation jets', model => {
    const ship = createFlightState(model, ePilotKind.BangBang);
    setFlightEffectiveness(ship, 1, 0);
    ship.s.heading = Math.PI / 4;
    for (const speed of [0.9999, 1, 1.2]) {
      ship.s.vel = vec(speed, 0);
      const step = ship.flight.step(ship.s, goal, 1, control);
      expect(length(step.state.vel)).toBeCloseTo(Math.max(speed, control.limit), 12);
      if (speed >= control.limit) expect(step.throttle).toBe(0);
    }
  });

it('keeps turning towards the requested burn when the speed cap cuts all thrust', () => {
  const ship = createFlightState(eFlightModelId.M6, ePilotKind.BangBang);
  ship.s.heading = Math.PI / 4;
  ship.s.vel = vec(1, 0);
  const step = ship.flight.step(ship.s, goal, 1, control);
  expect(step.state.angVel).toBeGreaterThan(0);
  expect(step.throttle).toBe(0);
});

it('shortens the last oblique acceleration pulse without diverting the main engine into a lateral turn', () =>
{
  const ship = createFlightState(eFlightModelId.M8, ePilotKind.BangBang);
  ship.s.heading = -Math.PI / 6;
  ship.s.vel = vec(0.9999, 0);
  const burn = fromAngle(ship.s.heading, ship.flight.view(ship.s).accel);
  const step = ship.flight.step(ship.s, goal, 1, {
    index: 0, limit: 1, active: false, command: { accel: burn, dampRotation: true },
  });
  expect(length(step.state.vel)).toBeCloseTo(1, 12);
  expect(step.state.heading).toBeCloseTo(ship.s.heading, 12);
  expect(step.rcsTranslation).toBeCloseTo(0, 10);
});

it('leaves a future burn intact during a scheduled dark slew tick', () => {
  const command = { accel: vec(0.002, 0.001), ticks: 1 };
  expect(limitCommand(command, vec(1, 0), 1, control)).toBe(command);
  const ship = createFlightState(eFlightModelId.M6, ePilotKind.BangBang);
  ship.s.heading = 0;
  ship.s.vel = vec(0.999, 0);
  const turn = { ...control, command: { ...command, dampRotation: true } };
  const step = ship.flight.step(ship.s, goal, 1, turn);
  expect(step.throttle).toBe(0);
  expect(step.state.vel).toEqual(ship.s.vel);
  expect(step.state.angVel).toBeGreaterThan(0);
});

it('permits an axial braking burn when the new limit is below the entry speed', () => {
  const ship = createFlightState(eFlightModelId.M6, ePilotKind.BangBang);
  ship.s.heading = Math.PI;
  ship.s.vel = vec(1.2, 0);
  const brake = { ...control, command: { accel: vec(-0.001, 0), dampRotation: true } };
  const step = ship.flight.step(ship.s, goal, 1, brake);
  expect(step.throttle).toBeGreaterThan(0);
  expect(length(step.state.vel)).toBeCloseTo(1.199, 12);
});
