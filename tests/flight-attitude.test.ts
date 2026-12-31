import { expect, test } from 'vitest';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { attitudeAlignsIn, attitudeCoastTicks, attitudeStep, attitudeTracks, attitudeTurnsIn, reach, slewTicks, type AttitudeLimits } from '../src/sim/flight/attitude';
import { createRng } from '../src/sim/rng';
import { arcSwing } from '../src/sim/flight/affineBurn';
import { vec, wrapAngle } from '../src/sim/vec';

const dt = SIM_DT;
const lim: AttitudeLimits = { accel: KESTREL.maxAngAccel, rate: KESTREL.maxAngRate };
const deg = (d: number): number => (d * Math.PI) / 180;

test('the affine bearing bounds include consecutive turns at both edges of a powered arc', () =>
{
    // Compare the analytic extrema with all discrete bearings, including
    // profiles whose continuous extrema precede or follow the powered arc.
    for (const centre of [-50, 0, 4.25, 11, 18.75, 22, 70])
    {
        for (const count of [1, 2, 3, 8, 16])
        {
            const arc = { from: 4, to: 4 + count };
            const profile = { n: 24, dt: 1, c1: vec(centre - 23.5, 2), c2: vec(1, 0) };
            const turns: number[] = [];
            const steps: number[] = [];
            const bearing = (k: number) => Math.atan2(2, centre - k);
            for (let k = arc.from; k + 1 < arc.to; k++)
            {
                const turn = wrapAngle(bearing(k + 1) - bearing(k));
                if (turns.length) steps.push(Math.abs(turn - turns[turns.length - 1]));
                turns.push(turn);
            }
            const bounds = arcSwing(profile, arc);
            expect(bounds.turn).toBeCloseTo(Math.max(0, ...turns.map(Math.abs)), 13);
            expect(bounds.step).toBeCloseTo(Math.max(0, ...steps), 13);
        }
    }
});

test.each([
  { limits: { rate: 1e-12, accel: 0.01 }, angle: 0.01 },
  { limits: { rate: 0.1, accel: 1e-10 }, angle: 1e-7 },
])('long-slew roundoff cannot move a weak actuator outside its first tick ($limits)', ({ limits, angle }) => {
  const step = attitudeStep(0, 0, angle, 0, limits, dt);
  const firstRate = Math.min(limits.rate, limits.accel * dt);
  expect(step.aligned).toBe(false);
  expect(Math.abs(step.angVel)).toBeLessThanOrEqual(firstRate);
  expect(Math.abs(step.turn)).toBeLessThanOrEqual(firstRate * dt / 2);
  expect(attitudeAlignsIn(0, 0, angle, 0, 0, limits, dt)).toBe(false);
  expect(attitudeCoastTicks(0, 0, angle, 0, limits, dt)).toBeGreaterThan(0);
});

test.each([{ accel: 0, rate: lim.rate }, { accel: lim.accel, rate: 0 }, { accel: 0, rate: 0 }])(
  'a stationary nose without active slew authority only predicts burns along its bearing (%o)', limits => {
    const heading = 0.8;
    for (const angle of [0, Math.PI / 2]) {
      const target = heading + angle;
      expect(attitudeStep(heading, 0, target, 0, limits, dt).aligned).toBe(angle === 0);
      expect(attitudeCoastTicks(heading, 0, target, 0, limits, dt)).toBe(angle === 0 ? 0 : Infinity);
      for (const wait of [0, 23]) {
        expect(attitudeAlignsIn(heading, 0, target, 0, wait, limits, dt)).toBe(angle === 0);
        expect(attitudeTurnsIn(angle, 0, 0, wait, limits, dt)).toBe(angle === 0);
      }
    }
    expect(attitudeTracks(0, 0, limits, dt)).toBe(true);
    expect(attitudeTracks(0.2, 0.1, limits, dt)).toBe(false);
  },
);

test.each([{ accel: 0, rate: lim.rate }, { accel: lim.accel, rate: 0 }])(
  'a scheduled passive turn follows the hull from nonzero initial spin (%o)', limits => {
    const initial = 0.031;
    let heading = 0, rate = initial;
    for (const ticks of [0, 1, 2, 3]) {
      const step = attitudeStep(heading, rate, null, undefined, limits, dt);
      heading += step.turn;
      rate = step.angVel;
      expect(attitudeAlignsIn(0, initial, heading, rate, ticks, limits, dt)).toBe(true);
      expect(attitudeAlignsIn(0, initial, heading, -initial, ticks, limits, dt)).toBe(false);
      expect(attitudeCoastTicks(0, initial, heading, rate, limits, dt)).toBe(ticks);
    }
  },
);

/** The fewest feasible slew ticks by plain enumeration. */
function scan(e: number, a: number, b: number): number {
  const first = Math.max(1, Math.ceil(Math.abs(b - a) / (lim.accel * dt) - 1e-9));
  for (let n = first; n < 100_000; n++) {
    const [low, up] = reach(a, b, n, lim, dt);
    if (e >= low - 1e-12 && e <= up + 1e-12) return n;
  }
  throw new Error('no slew');
}

/** Slew to a fixed target; check every tick against the limits and the countdown. */
function slew(heading: number, angVel: number, target: number, spin: number | undefined): number {
  let left = attitudeCoastTicks(heading, angVel, target, spin, lim, dt);
  for (let k = 1; k < 100_000; k++) {
    const step = attitudeStep(heading, angVel, target, spin, lim, dt);
    expect(Math.abs(step.angVel)).toBeLessThanOrEqual(lim.rate * (1 + 1e-12));
    expect(Math.abs(step.angVel - angVel)).toBeLessThanOrEqual(lim.accel * dt * (1 + 1e-9));
    if (step.aligned) {
      expect(left).toBe(0);
      return k;
    }
    heading = wrapAngle(heading + step.turn);
    angVel = step.angVel;
    const next = attitudeCoastTicks(heading, angVel, target, spin, lim, dt);
    expect(next).toBe(left - 1);
    left = next;
  }
  throw new Error('never aligned');
}

test('a rest-to-rest half turn takes exactly the bang-coast-bang time: 36 s on the Kestrel', () => {
  // Accelerate 6 s to the 6°/s cap, coast 24 s, brake 6 s: 18° + 144° + 18° = 180°.
  expect(slew(0, 0, Math.PI - 1e-9, 0)).toBe(36 * 60);
});

test('the slew count finds the first window when extra ticks first cost angle', () => {
  // Turning backwards at full rate and asked to end turning slowly backwards, just past the point
  // the hardest braking reaches: every extra tick first adds backward angle, so the reachable
  // interval is not nested in N and a bisection over N can land in the second window.
  const a = -lim.rate, b = deg(-0.37);
  const brake = Math.ceil((b - a) / (lim.accel * dt));
  const [low] = reach(a, b, brake, lim, dt);
  for (const past of [deg(0.001), deg(0.01), deg(0.1)]) {
    const e = low - past;
    expect(slewTicks(e, a, b, lim, dt)).toBe(scan(e, a, b));
    slew(0, a, e, b);
  }
});

test('the slew count equals plain enumeration over random rates and angles', () => {
  const rng = createRng(5);
  for (let i = 0; i < 300; i++) {
    const a = (rng() * 2 - 1) * lim.rate;
    const b = (rng() * 2 - 1) * lim.rate * (rng() < 0.5 ? 0.1 : 1);
    const e = (rng() * 2 - 1) * Math.PI * (rng() < 0.5 ? 0.05 : 1);
    expect(slewTicks(e, a, b, lim, dt)).toBe(scan(e, a, b));
  }
});

test('an aligned nose tracks a turning target tick after tick', () => {
  const spin = deg(0.5);
  let heading = 0, angVel = spin, target = spin * dt;
  for (let k = 0; k < 600; k++) {
    const step = attitudeStep(heading, angVel, target, spin, lim, dt);
    expect(step.aligned).toBe(true);
    heading = target;
    angVel = step.angVel;
    target += spin * dt;
  }
});

test('a nose already spinning takes the faster arc near the opposite heading in either direction', function () {
  for (const sign of [-1, 1]) {
    const rate = sign * lim.rate;
    const target = deg(-179) * sign;
    const longArc = deg(181) * sign;
    const count = scan(longArc, rate, 0);
    expect(count).toBe(1990);
    expect(scan(target, rate, 0)).toBe(2690);
    expect(attitudeCoastTicks(0, rate, target, 0, lim, dt)).toBe(count - 1);
    expect(attitudeAlignsIn(0, rate, target, 0, count - 2, lim, dt)).toBe(false);
    expect(attitudeAlignsIn(0, rate, target, 0, count - 1, lim, dt)).toBe(true);
    expect(attitudeTurnsIn(target, rate, 0, count - 1, lim, dt)).toBe(true);
    let heading = 0;
    let angVel = rate;
    for (let i = 1; i <= count; i++) {
      const step = attitudeStep(heading, angVel, target, 0, lim, dt, count - i);
      heading = wrapAngle(heading + step.turn);
      angVel = step.angVel;
      expect(step.aligned).toBe(i === count);
    }
    expect(wrapAngle(heading - target)).toBeCloseTo(0, 12);
    expect(angVel).toBeCloseTo(0, 9);
  }
});

test('nearby headings use the short arc unless braking requires whole revolutions', function () {
  const short = deg(30);
  expect(attitudeCoastTicks(0, lim.rate, short, 0, lim, dt)).toBe(scan(short, lim.rate, 0) - 1);
  // Decelerating from 360°/s at 60°/s² takes six seconds and three full revolutions.
  const slowBrakes = { rate: deg(360), accel: deg(60) };
  expect(attitudeCoastTicks(0, slowBrakes.rate, 0, 0, slowBrakes, dt)).toBe(359);
  expect(attitudeAlignsIn(0, slowBrakes.rate, 0, 0, 359, slowBrakes, dt)).toBe(true);
});

test('one coarse tick retains the physical travel across a whole revolution', function () {
  const limits = { rate: deg(360), accel: deg(1) };
  const step = attitudeStep(0, limits.rate, 0, limits.rate, limits, 1);
  expect(step.aligned).toBe(true);
  expect(step.turn).toBeCloseTo(2 * Math.PI, 14);
  expect(step.angVel).toBeCloseTo(limits.rate, 14);
});

test('very slow rate caps can require more than a billion verified whole ticks', function () {
  const limits = { rate: 1e-8, accel: deg(1) };
  const n = slewTicks(1, 0, 0, limits, dt);
  expect(n).toBeGreaterThan(1e9);
  expect(Number.isSafeInteger(n)).toBe(true);
  expect(attitudeAlignsIn(0, 0, 1, 0, n - 1, limits, dt)).toBe(true);
  expect(attitudeAlignsIn(0, 0, 1, 0, n - 2, limits, dt)).toBe(false);
});
