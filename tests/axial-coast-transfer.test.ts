import { expect, test } from 'vitest';
import { ConstantMassAxial } from '../src/sim/flight/axial/dynamics';
import { accelerationAt, coastTransfer } from '../src/sim/flight/axial/profile';
import { angleOf, length, scale, sub, vec } from '../src/sim/vec';

test('the constructive arrival bound delivers both waypoint conditions through the axial model', function () {
  const model = new ConstantMassAxial({ thrust: 1000, mass: 10, exhaustVelocity: 100, maxTurnRate: Math.PI / 3 });
  const dt = 1 / 60;
  const zero = vec(0, 0);
  const cases = [
    { r: vec(1, 2), w: zero, u: vec(0.1, 0) },
    { r: vec(-1, 0), w: vec(0.2, 0.05), u: zero },
    { r: vec(0, 0), w: vec(0.2, 0), u: vec(-0.1, 0) },
    { r: vec(7.86487, -3.41719), w: vec(0.34937, -0.13604), u: vec(-0.69874, 0.27207) },
  ];
  for (const frame of cases) {
    let state = { pos: zero, vel: frame.w, heading: 0.9, propellant: 9 };
    // The math helper retains trapezoidal coordinates; SIE contributes an extra
    // half-tick arm to the total velocity change.
    const numericalFrame = { ...frame, r: sub(frame.r, scale(sub(frame.u, frame.w), dt / 2)) };
    const plan = coastTransfer(numericalFrame, dt, model.maxTurnRate, model.accelNow(state.propellant));
    if (!plan) {
      throw new Error('Expected a physically verified upper bound');
    }
    for (let tick = 0; tick < plan.ticks; tick++) {
      let aim = zero;
      let wait = 0;
      let heading = state.heading;
      for (const arc of plan.arcs) {
        if (tick < arc.end) {
          const fire = Math.max(tick, arc.first);
          aim = accelerationAt(arc, fire);
          wait = fire - tick;
          heading = angleOf(accelerationAt(arc, Math.min(arc.end - 1, fire + 1)));
          if (wait > 0) heading = angleOf(aim);
          break;
        }
      }
      const next = model.step(state, { accel: aim, ticks: wait, heading }, dt);
      if (wait > 0) {
        expect(next.throttle).toBe(0);
      } else if (length(aim) > 0) {
        expect(next.throttle * model.accelNow(state.propellant)).toBeCloseTo(length(aim), 12);
      }
      state = next.state;
    }
    expect(state.pos.x).toBeCloseTo(frame.r.x, 9);
    expect(state.pos.y).toBeCloseTo(frame.r.y, 9);
    expect(state.vel.x).toBeCloseTo(frame.u.x, 11);
    expect(state.vel.y).toBeCloseTo(frame.u.y, 11);
  }
});
