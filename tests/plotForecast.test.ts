import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { addRoutePoint, createFlightForecast, createFlightState, goToPoint, orderStop, toggleKeepCourse } from '../src/sim/ship/flightState';
import { flightTrackExtension, forecastTargetVelocity } from '../src/game/plotForecast';
import { SIM_DT } from '../src/sim/clock';
import { vec } from '../src/sim/vec';
import { eFlightModelId } from '../src/sim/flight/enums';

test('the estimate starts on the last published sample and skips waypoints already flown by the copy', function () {
  const ship = createFlightState(eFlightModelId.M1);
  goToPoint(ship, vec(1, 0));
  addRoutePoint(ship, vec(1, 10000));
  toggleKeepCourse(ship);
  const track = createFlightForecast();
  const building = track.updateWithEnd(ship, ship.version, 7200, 60);
  expect(building.points).toHaveLength(1);
  expect(flightTrackExtension(building)?.waypoints).toEqual([vec(1, 0), vec(1, 10000)]);
  const ready = track.updateWithEnd(ship, ship.version, 7200);
  expect(ready.end.s.pos).toEqual(ready.points.at(-1)!.pos);
  expect(ready.end.route!.index).toBe(1);
  const extension = flightTrackExtension(ready)!;
  expect(extension.waypoints).toEqual([vec(1, 10000)]);
  expect(extension.velocity).toEqual(ready.end.s.vel);
  expect(extension.exitVelocity.x).toBe(0);
  expect(extension.exitVelocity.y).toBeGreaterThan(0);
  expect(ship.route!.index).toBe(0);
});

test('STOP terminates the trace at arrival while a dry moving ship projects its drift', function () {
  const ship = createFlightState(eFlightModelId.M6);
  const track = createFlightForecast();
  expect(flightTrackExtension(track.updateWithEnd(ship, ship.version, 60))).toBeNull();
  ship.s.vel = vec(0.01, 0);
  ship.s.heading = Math.PI;
  orderStop(ship);
  const braking = track.updateWithEnd(ship, ship.version, 60);
  expect(flightTrackExtension(braking)?.waypoints).toEqual(ship.route!.points);
  expect(flightTrackExtension(braking)?.exitVelocity).toEqual(vec(0, 0));
  expect(flightTrackExtension(track.updateWithEnd(ship, ship.version, 1200))).toBeNull();
  ship.s.propellant = 0.001;
  orderStop(ship);
  const dry = track.updateWithEnd(ship, ship.version, 1200);
  expect(dry.end.s.propellant).toBe(0);
  expect(flightTrackExtension(dry)).toEqual({ velocity: dry.end.s.vel, waypoints: [], exitVelocity: dry.end.s.vel });
});

test('a funded long STOP still ends at its marker after 15 minutes of simulated braking', function () {
  const ship = createFlightState(eFlightModelId.M6);
  ship.s.vel = vec(10, 0);
  ship.s.heading = Math.PI;
  const count = Math.ceil(10 * KESTREL.dryMass * Math.exp(10 / KESTREL.exhaustVelocity) / (KESTREL.maxThrust / 1000 / 60));
  ship.s.propellant = KESTREL.dryMass * Math.expm1(-count * Math.log1p(-10 / (count * KESTREL.exhaustVelocity)));
  orderStop(ship);
  const track = createFlightForecast();
  const funded = track.updateWithEnd(ship, ship.version, 54000);
  expect(funded.stopped).toBe(false);
  expect(flightTrackExtension(funded)?.waypoints).toEqual(ship.route!.points);
  ship.s.propellant -= 0.001;
  orderStop(ship);
  const short = track.updateWithEnd(ship, ship.version, 54000);
  expect(short.end.s.propellant).toBeGreaterThan(0);
  expect(flightTrackExtension(short)?.waypoints).toEqual([]);
});

test('a powered vernier STOP beyond the preview does not draw a ballistic ray until cutoff', function () {
  const ship = createFlightState(eFlightModelId.M8);
  // Twice the speed the commanded acceleration can cancel inside the 900 s preview.
  ship.s.vel = vec(2 * ship.accelLimit * 900, 0);
  ship.s.heading = Math.PI;
  orderStop(ship);
  const track = createFlightForecast();
  const braking = track.updateWithEnd(ship, ship.version, 54000);
  expect(braking.stopped).toBe(false);
  expect(braking.end.s.vel.x).toBeGreaterThan(0);
  expect(braking.end.s.propellant).toBeGreaterThan(0);
  expect(flightTrackExtension(braking)).toBeNull();

  ship.s.propellant = 0.001;
  orderStop(ship);
  const dry = track.updateWithEnd(ship, ship.version, 60);
  expect(dry.end.s.propellant).toBe(0);
  expect(flightTrackExtension(dry)).toEqual({ velocity: dry.end.s.vel, waypoints: [], exitVelocity: dry.end.s.vel });
});

test('TV is the velocity the flown preview reaches: at its peak when speeding up, at its floor when slowing down', () => {
  const tv = (points: Parameters<typeof forecastTargetVelocity>[0], current: number) => forecastTargetVelocity(points, current, SIM_DT)?.velocity.x;
  // Positions every second along x: a ship at 1 km/s speeding up to 3 km/s, then braking.
  const track = (speeds: number[]) => {
    let x = 0;
    return [{ tick: 0, pos: { x: 0, y: 0 } }, ...speeds.map((speed, i) => ({ tick: (i + 1) * 60, pos: { x: (x += speed), y: 0 } }))];
  };
  expect(tv(track([1, 2, 3, 2, 0.5]), 1)).toBeCloseTo(3, 9);
  // STOP from 2 km/s: the floor, zero.
  expect(tv(track([1.5, 1, 0.5, 0]), 2)).toBeCloseTo(0, 9);
  // KEEP: the same speed throughout.
  expect(tv(track([2, 2, 2]), 2)).toBeCloseTo(2, 9);
  // Turning back: it brakes to a halt, then speeds up past its present speed: the peak.
  expect(tv(track([1, 0, 1, 2, 3]), 2)).toBeCloseTo(3, 9);
  // A turn at cruising speed: the speed regained on the new course, not the slowest moment of the turn.
  const turn = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 1 }, { x: 3, y: 3 }, { x: 3, y: 5 }].map((pos, i) => ({ tick: 60 * i, pos }));
  expect(forecastTargetVelocity(turn, 2, SIM_DT)?.velocity).toEqual({ x: 0, y: 2 });
  // Slower on the new course: still the lowest speed ahead.
  expect(tv(track([2, 1, 1.5]), 2)).toBeCloseTo(1, 9);
  // The vector, for ENG's X / Y: a ship flying north-east at 3 / 4 km/s.
  expect(forecastTargetVelocity([{ tick: 0, pos: { x: 0, y: 0 } }, { tick: 60, pos: { x: 3, y: 4 } }], 5, SIM_DT)?.velocity).toEqual({ x: 3, y: 4 });
  // Still speeding up where a preview that has not ended stops: the peak lies beyond, TV is "at least".
  expect(forecastTargetVelocity(track([1, 2, 3]), 1, SIM_DT, false)).toMatchObject({ speedingUp: true, open: true });
  expect(forecastTargetVelocity(track([1, 2, 3]), 1, SIM_DT, true)).toMatchObject({ open: false });
  expect(forecastTargetVelocity(track([1, 2, 3, 2]), 1, SIM_DT, false)).toMatchObject({ open: false });
  // No preview yet (a new order is still being flown ahead): nothing to show.
  expect(forecastTargetVelocity([{ tick: 0, pos: { x: 0, y: 0 } }], 1, SIM_DT)).toBeNull();
});
