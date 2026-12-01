import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { ConstantMassAxial, VariableMassAxial, rateLimitedCoastTicks, type AxialState, type RateLimitedView } from '../src/sim/flight/axial/dynamics';
import { RateLimitedBangBangPilot } from '../src/sim/flight/axial/bangBang';
import { rocketBrakingDistance } from '../src/sim/flight/rocketBrake';
import { atGoal, type Goal } from '../src/sim/flight/flightPilot';
import { add, length, scale, sub, vec } from '../src/sim/vec';

const ratings = { thrust: 3500, exhaustVelocity: 35, maxTurnRate: Math.PI / 30 };
const fixed = new ConstantMassAxial({ ...ratings, mass: 1545 });
const rocket = new VariableMassAxial({ ...ratings, dryMass: 515 });
const dt = SIM_DT;

function fly(model: ConstantMassAxial | VariableMassAxial, start: AxialState, goal: Goal, kickTick = -1) {
  const pilot = new RateLimitedBangBangPilot();
  let ship = start;
  function observe(): RateLimitedView {
    const view: RateLimitedView = { ...ship, accel: model.accelNow(ship.propellant), turnRate: model.maxTurnRate };
    if (model instanceof VariableMassAxial) {
      view.exhaustVelocity = model.exhaustVelocity;
      view.availableDeltaV = model.deltaVLeft(ship.propellant);
    }
    return view;
  }
  const estimate = pilot.estimate(observe(), goal, dt);
  let deltaV = 0;
  const powers = [];
  let previousPower = 0;
  for (let tick = 0; tick < 200000; tick++) {
    const view = observe();
    let current = goal;
    if (goal.vel) {
      current = { ...goal, pos: add(goal.pos, scale(goal.vel, tick * dt)) };
    }
    if (tick === kickTick) {
      ship = { ...ship, vel: add(ship.vel, vec(0.002, -0.001)) };
      view.vel = ship.vel;
    }
    let copy = null;
    if (tick === 1600) {
      copy = pilot.clone();
    }
    const command = pilot.steer(view, current, dt);
    if (copy) {
      expect(copy.steer(view, current, dt)).toEqual(command);
      expect(copy.ticksLeft).toBe(pilot.ticksLeft);
      const before = pilot.ticksLeft;
      copy.steer(view, { pos: vec(999, 1) }, dt);
      expect(pilot.ticksLeft).toBe(before);
      expect(pilot.goal).toEqual(goal);
    }
    if (pilot.arrived) {
      expect(atGoal(view, current, dt)).toBe(true);
      return { estimate, tick, deltaV, powers, ship, current };
    }
    const next = model.step(ship, command, dt);
    let power = length(command.accel);
    if (next.throttle === 0) {
      power = 0;
    }
    if (power !== previousPower) {
      powers.push(power);
      previousPower = power;
    }
    deltaV += length(sub(next.state.vel, ship.vel));
    ship = next.state;
  }
  throw new Error('Axial bang-bang missed the terminal state');
}

test('a rest-to-rest axial bang-bang flight solves the full-thrust distance including the unpowered flip', function () {
  const start = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 2, propellant: 1030 };
  const goal = { pos: vec(100, 0) };
  for (const model of [fixed, rocket]) {
    const a = model.accelNow(start.propellant);
    const turn = rateLimitedCoastTicks(model.maxTurnRate, Math.PI / 2, dt);
    const flip = rateLimitedCoastTicks(model.maxTurnRate, Math.PI, dt);
    const burn = Math.ceil((Math.sqrt((flip * dt) ** 2 + 4 * 100 / a) - flip * dt) / (2 * dt));
    const result = fly(model, start, goal);
    expect(result.estimate.ticks).toBe(turn + flip + 2 * burn);
    if (model === fixed) {
      expect(result.tick).toBe(result.estimate.ticks);
      expect(result.deltaV).toBeCloseTo(result.estimate.deltaV, 10);
      expect(result.powers.length).toBe(3);
      expect(result.powers[1]).toBe(0);
      expect(result.powers[2]).toBe(result.powers[0]);
    } else {
      expect(result.tick).toBeLessThan(result.estimate.ticks);
      expect(Math.max(...result.powers)).toBeGreaterThan(a);
      expect(result.powers.filter(function (power) { return power === 0; })).toHaveLength(1);
    }
    expect(result.powers[0]).toBeGreaterThan(0.999 * a);
    expect(result.ship.pos.x).toBeCloseTo(100, 6);
    expect(length(result.ship.vel)).toBeLessThan(1e-11);
  }
});

test('the two constant burns also fly a moving pass, recover after a knock and isolate a forecast clone', function () {
  const start = { pos: vec(2, 0.2), vel: vec(-0.12, 0.16), heading: -2.6, propellant: 500 };
  const goal = { pos: vec(90, 45), vel: vec(0.06, -0.02), arrive: vec(-0.025, 0.12) };
  for (const model of [fixed, rocket]) {
    const result = fly(model, start, goal);
    if (model === fixed) {
      expect(result.tick).toBe(result.estimate.ticks);
      expect(result.deltaV).toBeCloseTo(result.estimate.deltaV, 8);
    } else {
      expect(result.tick).toBeLessThan(result.estimate.ticks);
    }
    expect(result.ship.vel.x).toBeCloseTo(goal.arrive.x, 8);
    expect(result.ship.vel.y).toBeCloseTo(goal.arrive.y, 8);
    expect(length(sub(result.ship.pos, result.current.pos))).toBeLessThan(0.00003);
    fly(model, start, goal, Math.floor(result.tick / 2));
  }
});

test('a STOP marker calls for one straight brake after turning, and a ballistic flyby spends zero impulse', function () {
  const start = { pos: vec(0, 0), vel: vec(0.4, 0), heading: Math.PI / 2, propellant: 100 };
  for (const model of [fixed, rocket]) {
    const brake = Math.ceil(start.vel.x / (model.accelNow(start.propellant) * dt));
    const wait = rateLimitedCoastTicks(model.maxTurnRate, Math.PI / 2, dt);
    let position = scale(start.vel, (wait + (brake - 1) / 2) * dt);
    if (model instanceof VariableMassAxial) {
      position = vec(rocketBrakingDistance(start.vel.x, model.accelNow(start.propellant), model.exhaustVelocity, wait, dt), 0);
    }
    const stop = fly(model, start, { pos: position });
    if (model === fixed) {
      expect(stop.estimate.ticks).toBe(wait + brake);
      expect(stop.powers.length).toBe(1);
    } else {
      expect(stop.tick).toBe(wait + brake);
      expect(stop.powers.at(-1)!).toBeCloseTo(stop.powers[0], 12);
    }
    expect(stop.deltaV).toBeCloseTo(0.4, 10);
    const coast = fly(model, { ...start, propellant: 0 }, { pos: vec(40, 0), arrive: start.vel });
    expect(coast.estimate.ticks).toBe(6000);
    expect(coast.estimate.deltaV).toBe(0);
    expect(coast.tick).toBe(6000);
  }
});

test('a slow constant push or a long free drift does not take priority over an earlier two-burn pass', function () {
  const goal = { pos: vec(100, 0), arrive: vec(0.01, 0) };
  for (const velocity of [vec(0, 0), vec(0.01, 0)]) {
    const start = { pos: vec(0, 0), vel: velocity, heading: 0, propellant: 1030 };
    const pilot = new RateLimitedBangBangPilot();
    const view = { ...start, accel: fixed.accelNow(start.propellant), turnRate: fixed.maxTurnRate };
    const estimate = pilot.estimate(view, goal, dt);
    expect(estimate.ticks * dt).toBeLessThan(500);
    const flown = fly(fixed, start, goal);
    expect(flown.tick).toBe(estimate.ticks);
    expect(flown.ship.vel.x).toBeCloseTo(goal.arrive.x, 10);
  }
});
