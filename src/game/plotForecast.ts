import type { TrackExtension } from '../render/trackExtension';
import { tolerances, ZERO } from '../sim/flight/flightPilot';
import { routeGoal } from '../sim/flight/route';
import type { TrackForecast, TrackPoint } from '../sim/rollingTrack';
import { length, scale, sub, type Vec2 } from '../sim/vec';
import { hasFlightPropellant, type FlightState } from '../sim/ship/flightState';
import { routeAcceleration } from '../sim/flight/installed';

/** Continue from the predicted ship. Its route index and tank can differ from the live ship's. */
export function flightTrackExtension(forecast: TrackForecast<FlightState>): TrackExtension | null {
  if (forecast.stopped) return null;
  const { s, route, orderKind, keepCourse, flight } = forecast.end;
  const velocity = s.vel;
  const drift = { velocity, waypoints: [], exitVelocity: velocity };
  if (!hasFlightPropellant(s) || route?.finished || route?.cruise?.rejoining) return drift;
  // A vernier STOP brakes without a destination marker. Only the flown preview
  // can locate its endpoint while the jets still have propellant.
  if (!route) return orderKind === 'stop' ? null : drift;
  if (orderKind === 'stop') {
    const available = flight.propulsion.deltaVLeft(s.propellant);
    const residual = length(velocity) - available;
    const tolerance = tolerances(flight.view(s), { pos: route.points[route.index] }, forecast.end.dt);
    if (residual > tolerance.vel) return drift;
  }

  let exitVelocity = ZERO;
  if (keepCourse && orderKind === 'goTo') {
    const finalIndex = route.points.length - 1;
    const lastLeg = { ...route, index: finalIndex, legAccel: route.index === finalIndex ? route.legAccel : null };
    const goal = routeGoal(lastLeg, routeAcceleration(flight, s), false, flight.pilot, flight.view(s));
    if (goal.arrive) exitVelocity = goal.arrive;
  }
  return { velocity, waypoints: route.points.slice(route.index), exitVelocity };
}

/**
 * Half the last digit of the speed readouts (0.001 km/s): a change smaller than this does not
 * show, so it does not count as speeding up.
 */
const SPEED_READOUT_KMS = 0.0005;

/**
 * TV, the velocity the autopilot is taking the ship to, read from the flown preview (the same
 * hull and pilot flown ahead tick by tick, so it holds for every pilot and order): the velocity at
 * the highest speed ahead if that is faster than now, otherwise at the lowest (a STOP's zero, a
 * slower COURSE). A turn at cruising speed loses speed and regains it: TV is then the speed regained
 * on the new course, not the slowest moment of the turn. Velocities come from consecutive preview
 * positions. Null until the preview is ready.
 * `open`: the speed still changes at the end of a preview that has not reached its stop (it runs a
 * fixed time ahead), so the ship goes on past it: TV is then a bound, "at least" or "at most".
 */
export function forecastTargetVelocity(points: readonly TrackPoint[], current: number, dt: number, complete = true):
  { velocity: Vec2; speedingUp: boolean; open: boolean } | null {
  let fastest: { velocity: Vec2; at: number } | null = null;
  let slowest: { velocity: Vec2; at: number } | null = null;
  /** The highest speed after the slowest moment. */
  let regained: { velocity: Vec2; at: number } | null = null;
  for (let i = 1; i < points.length; i++) {
    const seconds = (points[i].tick - points[i - 1].tick) * dt;
    if (seconds <= 0) continue;
    const velocity = scale(sub(points[i].pos, points[i - 1].pos), 1 / seconds);
    if (!fastest || length(velocity) > length(fastest.velocity)) fastest = { velocity, at: i };
    if (!slowest || length(velocity) < length(slowest.velocity)) {
      slowest = { velocity, at: i };
      regained = null;
    } else if (!regained || length(velocity) > length(regained.velocity)) regained = { velocity, at: i };
  }
  if (!fastest || !slowest) return null;
  const speedingUp = length(fastest.velocity) > current + SPEED_READOUT_KMS;
  const back = regained && length(regained.velocity) >= current - SPEED_READOUT_KMS ? regained : slowest;
  const pick = speedingUp ? fastest : back;
  return { velocity: pick.velocity, speedingUp, open: !complete && pick.at === points.length - 1 };
}
