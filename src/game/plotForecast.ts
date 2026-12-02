import type { TrackExtension } from '../render/trackExtension';
import { SIM_DT } from '../sim/clock';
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
  if (!hasFlightPropellant(s) || route?.finished) return drift;
  // A vernier STOP brakes without a destination marker. Only the flown preview
  // can locate its endpoint while the jets still have hydrogen.
  if (!route) return orderKind === 'stop' ? null : drift;
  if (orderKind === 'stop') {
    const available = flight.propulsion.deltaVLeft(s.propellant);
    const residual = length(velocity) - available;
    const tolerance = tolerances(flight.view(s), { pos: route.points[route.index] }, SIM_DT);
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
 * slower COURSE). Velocities come from consecutive preview positions. Null until the preview is ready.
 * `open`: the speed still changes at the end of a preview that has not reached its stop (it runs a
 * fixed time ahead), so the ship goes on past it: TV is then a bound, "at least" or "at most".
 */
export function forecastTargetVelocity(points: readonly TrackPoint[], current: number, dt: number, complete = true):
  { velocity: Vec2; speedingUp: boolean; open: boolean } | null {
  let fastest: { velocity: Vec2; at: number } | null = null;
  let slowest: { velocity: Vec2; at: number } | null = null;
  for (let i = 1; i < points.length; i++) {
    const seconds = (points[i].tick - points[i - 1].tick) * dt;
    if (seconds <= 0) continue;
    const velocity = scale(sub(points[i].pos, points[i - 1].pos), 1 / seconds);
    if (!fastest || length(velocity) > length(fastest.velocity)) fastest = { velocity, at: i };
    if (!slowest || length(velocity) < length(slowest.velocity)) slowest = { velocity, at: i };
  }
  if (!fastest || !slowest) return null;
  const speedingUp = length(fastest.velocity) > current + SPEED_READOUT_KMS;
  const pick = speedingUp ? fastest : slowest;
  return { velocity: pick.velocity, speedingUp, open: !complete && pick.at === points.length - 1 };
}
