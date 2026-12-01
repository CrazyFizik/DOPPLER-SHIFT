import { expect, test } from 'vitest';
import { addRoutePoint, createFlightForecast, createFlightState, goToPoint, orderStop, toggleKeepCourse } from '../src/sim/ship/flightState';
import { flightTrackExtension } from '../src/game/plotForecast';
import { vec } from '../src/sim/vec';

test('the estimate starts on the last published sample and skips waypoints already flown by the copy', function () {
  const ship = createFlightState('m1');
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
  const ship = createFlightState('m6');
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
  const ship = createFlightState('m6');
  ship.s.vel = vec(10, 0);
  ship.s.heading = Math.PI;
  const count = Math.ceil(10 * 515 * Math.exp(10 / 35) / (3.5 / 60));
  ship.s.propellant = 515 * Math.expm1(-count * Math.log1p(-10 / (count * 35)));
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
  const ship = createFlightState('m8');
  ship.s.vel = vec(4, 0);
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
