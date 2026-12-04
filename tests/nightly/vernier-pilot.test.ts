import { describe, expect, it } from 'vitest';
import { deg, dot, fromAngle, length, sub, vec } from '../../src/sim/vec';
import { ConstantMassVernier, VariableMassVernier, type VernierModel, type VernierState } from '../../src/sim/flight/vernier/dynamics';
import { VernierBangBangPilot } from '../../src/sim/flight/vernier/bangBang';
import { VernierReactivePilot } from '../../src/sim/flight/vernier/reactive';
import { VernierZemPilot } from '../../src/sim/flight/vernier/zem';
import type { VernierView } from '../../src/sim/flight/vernier/pilot';
import { atGoal, type Goal } from '../../src/sim/flight/flightPilot';
import { createRoute, routeGoal } from '../../src/sim/flight/route';
import { attitudeCoastTicks } from '../../src/sim/flight/attitude';

const dt = 1 / 60;
const ratings = {
  thrust: 3500, dryMass: 515, propellantCapacity: 1030, exhaustVelocity: 35,
  rcsThrust: 450, rcsExhaustVelocity: 3, maxTurnRate: deg(6), dryInertia: 1e8,
  propellantInertiaPerTonne: 1e5, maxTorque: (1e8 + 1030 * 1e5) * deg(1),
};
function start(): VernierState {
  return { pos: vec(0, 0), vel: vec(0, 0), propellant: 1030, heading: 0, angVel: 0 };
}
function observe(model: VernierModel, s: VernierState): VernierView {
  const m = s.propellant;
  return {
    pos: s.pos, vel: s.vel, heading: s.heading, angVel: s.angVel,
    accel: model.accelNow(m), rcsAccel: model.rcsAccelNow(m),
    angularAccel: model.angularAccelNow(m), turnRate: model.maxTurnRate,
  };
}
type Pilot = VernierZemPilot | VernierBangBangPilot | VernierReactivePilot;

it.each([
  ['ZEM/ZEV', VernierZemPilot],
  ['bang-bang', VernierBangBangPilot],
  ['reactive', VernierReactivePilot],
] as const)(
  '%s certifies a single impulse against the thrust available along that bearing', (_name, PilotClass) => {
    for (const model of [new ConstantMassVernier(ratings), new VariableMassVernier(ratings)]) {
      const state = start();
      const view = observe(model, state);
      const forward = view.accel + view.rcsAccel;
      const goal = { pos: vec(forward * dt * dt, 0), arrive: vec(forward * dt, 0) };
      const pilot = new PilotClass();
      expect(pilot.estimate(view, goal, dt).ticks).toBe(1);
      const step = model.step(state, pilot.steer(view, goal, dt), dt);
      expect(step.state.vel.x).toBeCloseTo(goal.arrive.x, 12);
      expect(atGoal(observe(model, step.state), goal, dt)).toBe(true);

      // The same nose cannot deliver main-engine acceleration sideways on this tick.
      const transverse = { pos: vec(0, view.accel * dt * dt), arrive: vec(0, view.accel * dt) };
      const other = new PilotClass();
      expect(other.estimate(view, transverse, dt).ticks).toBeGreaterThan(1);
      const limited = model.step(state, other.steer(view, transverse, dt), dt);
      expect(atGoal(observe(model, limited.state), transverse, dt)).toBe(false);
    }
  },
);
function fly(model: VernierModel, pilot: Pilot, state: VernierState, goal: Goal, maxTicks: number) {
  const initial = pilot.estimate(observe(model, state), goal, dt);
  let simultaneousTicks = 0, ticks = 0, deliveredDeltaV = 0;
  for (; ticks < maxTicks; ticks++) {
    const command = pilot.steer(observe(model, state), goal, dt);
    if (pilot.arrived) break;
    const tick = model.step(state, command, dt);
    deliveredDeltaV += length(sub(tick.state.vel, state.vel));
    if (tick.throttle > 0 && tick.rcsTranslation > 0 && Math.abs(tick.rcsTorque) > 0) simultaneousTicks++;
    state = tick.state;
  }
  return { pilot, state, ticks, simultaneousTicks, initial, deliveredDeltaV };
}

it('flies the 40 m oblique ZEM flyby within a feasible coast-and-burn deadline', function () {
  function rotate(x: number, y: number, angle: number) {
    const axis = fromAngle(angle);
    return vec(axis.x * x - axis.y * y, axis.y * x + axis.x * y);
  }
  for (const model of [new ConstantMassVernier(ratings), new VariableMassVernier(ratings)]) {
    for (const heading of [0, 0.1, 0.25, 0.4, 0.7, 1]) {
      const s = { ...start(), heading };
      const goal = { pos: rotate(0.04, 0.0075, heading), arrive: rotate(0.008, 0.0015, heading) };
      const view = observe(model, s);
      // A constructive upper bound: slew at rest to the exit-velocity bearing,
      // then apply one constant axial acceleration. SIE gives
      // r = u*(N+1)*h/2 for N burn ticks, so N=2*(r.u)/(|u|²*h)-1.
      // This replaces the retired mixed-thrust ramp's exact 898-tick policy;
      // the new planner must still beat a physically executable simple plan.
      const burnTicks = Math.round(2 * dot(goal.pos, goal.arrive) / (dot(goal.arrive, goal.arrive) * dt) - 1);
      expect(length(goal.arrive) / (burnTicks * dt)).toBeLessThanOrEqual(view.accel);
      const turnTicks = attitudeCoastTicks(s.heading, 0, Math.atan2(goal.arrive.y, goal.arrive.x), 0,
        { accel: view.angularAccel, rate: view.turnRate, positionWeight: 1 }, dt) + 1;
      const deadlineBound = turnTicks + burnTicks;
      const pilot = new VernierZemPilot();
      const flight = fly(model, pilot, s, goal, deadlineBound + 1);
      expect(flight.initial.ticks).toBeLessThanOrEqual(deadlineBound);
      expect(flight.ticks).toBe(flight.initial.ticks);
      expect(pilot.retimes).toBe(0);
      expect(atGoal(observe(model, flight.state), goal, dt)).toBe(true);
    }
  }
});

it('ZEM keeps a reachable flyby on its scheduled tick just before the turn', function () {
  for (const model of [new ConstantMassVernier(ratings), new VariableMassVernier(ratings)]) {
    const s = { ...start(), heading: Math.PI / 2 };
    const route = createRoute(s.pos, [vec(330, 10), vec(-425, 10)]);
    const view = observe(model, s);
    const target = routeGoal(route, view.accel);
    const pilot = new VernierZemPilot();
    const scheduled = pilot.estimate(view, target, dt).ticks;
    const flight = fly(model, pilot, s, target, scheduled + 1);
    expect(atGoal(observe(model, flight.state), target, dt)).toBe(true);
    expect(flight.state.propellant).toBeGreaterThan(0);
  }
});

it('bang-bang crosses an oblique COURSE waypoint at the commanded exit velocity', function () {
  for (const model of [new ConstantMassVernier(ratings), new VariableMassVernier(ratings)]) {
    const s = { ...start(), heading: Math.PI / 2, angVel: -0.05, vel: vec(0.06, 0.03) };
    const view = observe(model, s);
    const target = routeGoal(createRoute(s.pos, [vec(60, -90)]), view.accel, false);
    const pilot = new VernierBangBangPilot();
    const flight = fly(model, pilot, s, target, pilot.estimate(view, target, dt).ticks + 1);
    expect(atGoal(observe(model, flight.state), target, dt)).toBe(true);
    expect(flight.simultaneousTicks).toBeGreaterThan(0);
    expect(flight.deliveredDeltaV).toBeCloseTo(flight.initial.deltaV, 9);
  }
});

it('bang-bang can reverse a route without exhausting a full hydrogen tank', function () {
  for (const model of [new ConstantMassVernier(ratings), new VariableMassVernier(ratings)]) {
    let s = { ...start(), heading: Math.PI / 2 };
    for (const point of [vec(0, 80), vec(0, -80)]) {
      const goal = { pos: point };
      const pilot = new VernierBangBangPilot();
      const deadline = pilot.estimate(observe(model, s), goal, dt).ticks;
      const flight = fly(model, pilot, s, goal, deadline + 1);
      expect(atGoal(observe(model, flight.state), goal, dt)).toBe(true);
      expect(flight.state.propellant).toBeGreaterThan(0);
      s = flight.state;
    }
  }
});

it('keeps a later main burn reachable when a weak first burn finishes before the turn', function () {
  const model = new ConstantMassVernier(ratings);
  const s = { ...start(), heading: Math.PI };
  // A 20 s push east at 0.05 m/s² followed by 20 s at 1 m/s² would reach
  // this flyby on a vector hull. The RCS can cover the first push unaided,
  // but the main engine still faces away when the second push is due.
  const target = { pos: vec(0.23, 0), arrive: vec(0.021, 0) };
  const pilot = new VernierBangBangPilot();
  const deadline = pilot.estimate(observe(model, s), target, dt).ticks;
  const flight = fly(model, pilot, s, target, deadline + 1);
  expect(atGoal(observe(model, flight.state), target, dt)).toBe(true);
});

it('rechecks the available actuators when shared hydrogen runs dry in mid-flight', function () {
  const drive = new ConstantMassVernier(ratings);
  for (const Pilot of [VernierZemPilot, VernierBangBangPilot, VernierReactivePilot]) {
    const pilot = new Pilot();
    const initial = { ...start(), angVel: deg(1), propellant: 0.00001 };
    const goal = { pos: vec(0, 2) };
    const first = pilot.steer(observe(drive, initial), goal, dt);
    const dry = drive.step(initial, first, dt).state;
    expect(dry.propellant).toBe(0);
    expect(dry.angVel).not.toBe(0);
    expect(Number.isFinite(pilot.ticksLeft)).toBe(pilot.schedulesArrival);
    expect(pilot.steer(observe(drive, dry), goal, dt).accel).toEqual(vec(0, 0));
    expect(pilot.estimate(observe(drive, dry), goal, dt).deltaV).toBe(Infinity);
  }
});

for (const Model of [ConstantMassVernier, VariableMassVernier]) {
  const model = new Model(ratings);
  for (const Pilot of [VernierZemPilot, VernierBangBangPilot, VernierReactivePilot]) {
    describe(model.constructor.name + ' with ' + Pilot.name, () => {
      it('translates on the very first tick of an oblique turn and arrives with the commanded velocity', () => {
        const s = start();
        const goal = { pos: vec(0.04, 0.0075), arrive: vec(0.008, 0.0015) };
        const command = new Pilot().steer(observe(model, s), { pos: goal.pos }, dt);
        const first = model.step(s, command, dt);
        expect(first.state.vel.y).toBeGreaterThan(0);
        expect(first.throttle).toBeGreaterThan(0);
        expect(first.rcsTranslation).toBeGreaterThan(0);
        expect(first.rcsTorque).toBeGreaterThan(0);
        const flight = fly(model, new Pilot(), s, goal, 16000);
        if (flight.pilot.schedulesArrival) {
          expect(atGoal(observe(model, flight.state), goal, dt)).toBe(true);
        } else {
          const offset = sub(flight.state.pos, goal.pos);
          expect(Math.abs(offset.x * goal.arrive.y - offset.y * goal.arrive.x) / length(goal.arrive)).toBeLessThan(1e-8);
          expect(length(sub(flight.state.vel, goal.arrive))).toBeLessThan(1e-8);
        }
      });
      it('reaches a one-second sternward flyby while using the rotation channel', () => {
        const s = start();
        const accel = -0.9 * observe(model, s).rcsAccel;
        const goal = { pos: vec(accel / 2, 0), arrive: vec(accel, 0) };
        const flight = fly(model, new Pilot(), s, goal, 1800);
        if (flight.pilot.schedulesArrival) {
          expect(flight.initial.ticks).toBeLessThanOrEqual(60);
          expect(flight.ticks).toBe(flight.initial.ticks);
        } else {
          expect(length(sub(flight.state.vel, goal.arrive))).toBeLessThan(1e-8);
          expect(Math.abs(flight.state.pos.y)).toBeLessThan(1e-8);
        }
        expect(flight.pilot.arrived).toBe(true);
        expect(Math.abs(flight.state.heading)).toBeGreaterThan(0);
      });
      it('arrives from an oblique approach at a point with substantial cross-track exit velocity', () => {
        const s = { ...start(), heading: Math.PI / 2, angVel: deg(1), vel: vec(0.002, -0.001) };
        const target = { pos: vec(1, 1), arrive: vec(0.03, 0.012) };
        const flight = fly(model, new Pilot(), s, target, 60000);
        expect(flight.pilot.arrived).toBe(true);
        expect(length(sub(flight.state.vel, target.arrive))).toBeLessThan(1e-8);
        expect(flight.simultaneousTicks).toBeGreaterThan(0);
      });
      it('reaches a diagonal rendezvous, paying for main thrust and verniers', () => {
        const s = start();
        const goal = { pos: vec(5, 2) };
        const flight = fly(model, new Pilot(), s, goal, 54000);
        expect(flight.pilot.arrived).toBe(true);
        expect(flight.state.propellant).toBeLessThan(s.propellant);
        expect(flight.simultaneousTicks).toBeGreaterThan(0);
      });
      it('uses the translation channel on a spinning hull without a main engine', () => {
        const jets = new Model({ ...ratings, thrust: 0 });
        const s = { ...start(), angVel: deg(1) };
        const goal = { pos: vec(0.01, -0.03) };
        const flight = fly(jets, new Pilot(), s, goal, 2500);
        expect(flight.pilot.arrived).toBe(true);
        expect(flight.state.angVel).toBe(s.angVel);
        expect(flight.state.propellant).toBeLessThan(s.propellant);
      });
      it('flies a forward-only leg on a hull without verniers and rejects unreachable transverse velocity', () => {
        const axial = new Model({ ...ratings, rcsThrust: 0, maxTorque: 0 });
        const s = start();
        const goal = { pos: vec(0.005, 0), arrive: vec(0.002, 0) };
        const flight = fly(axial, new Pilot(), s, goal, 480);
        expect(flight.pilot.arrived).toBe(true);
        expect(flight.state.propellant).toBeLessThan(s.propellant);
        const sideways = { ...goal, arrive: vec(0.002, 0.001) };
        const pilot = new Pilot();
        expect(pilot.estimate(observe(axial, s), sideways, dt)).toEqual({ ticks: Infinity, deltaV: Infinity });
        for (let tick = 0; tick < 3; tick++) {
          expect(pilot.steer(observe(axial, s), sideways, dt).accel).toEqual(vec(0, 0));
          expect(pilot.ticksLeft).toBe(Infinity);
        }
      });
      it('clones the deadline and feedback exactly during a turn', () => {
        const pilot = new Pilot();
        let s = start();
        const goal = { pos: vec(-1, 2) };
        for (let n = 0; n < 60; n++) s = model.step(s, pilot.steer(observe(model, s), goal, dt), dt).state;
        const copy = pilot.clone();
        for (let n = 0; n < 40; n++) {
          const view = observe(model, s);
          const actual = pilot.steer(view, goal, dt);
          expect(copy.steer(view, goal, dt)).toEqual(actual);
          s = model.step(s, actual, dt).state;
        }
        copy.steer(observe(model, s), { pos: vec(1, 0) }, dt);
        expect(pilot.goal).toEqual(goal);
      });
      it('prices and executes a fuel-free drift on an empty hydrogen tank', () => {
        const s = { ...start(), propellant: 0, vel: vec(1, 0), angVel: 0.01 };
        const flight = fly(model, new Pilot(), s, { pos: vec(1, 0), arrive: s.vel }, 90);
        const arrival = flight.pilot.schedulesArrival ? 60 : 0;
        expect(flight.initial).toEqual({ ticks: arrival, deltaV: 0 });
        expect(flight.ticks).toBe(arrival);
      });
    });
  }
}

it('spends increasing RCS acceleration on an earlier M8 arrival', () => {
  const shortBurn = { ...ratings, dryMass: 20, propellantCapacity: 30, thrust: 0, rcsExhaustVelocity: 0.03 };
  const s = { ...start(), propellant: 30 };
  // Seven metres is long enough for the gain in authority to save several
  // whole ticks, including the last velocity correction at this low exhaust speed.
  const goal = { pos: vec(0.005, 0.005) };
  for (const Pilot of [VernierZemPilot, VernierBangBangPilot]) {
    const fixed = fly(new ConstantMassVernier(shortBurn), new Pilot(), s, goal, 400);
    const rocket = fly(new VariableMassVernier(shortBurn), new Pilot(), s, goal, 400);
    expect(fixed.pilot.arrived).toBe(true);
    expect(rocket.pilot.arrived).toBe(true);
    expect(rocket.ticks).toBeLessThan(fixed.ticks);
    const short = fly(new VariableMassVernier(shortBurn), new Pilot(), s, { pos: vec(0.001, 0.001) }, 100);
    expect(short.pilot.arrived).toBe(true);
  }
});
