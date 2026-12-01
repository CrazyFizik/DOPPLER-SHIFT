import type { TrackExtension } from '../render/trackExtension';
import { SIM_DT } from '../sim/clock';
import { tolerances, ZERO } from '../sim/flight/flightPilot';
import { routeGoal } from '../sim/flight/route';
import type { TrackForecast } from '../sim/rollingTrack';
import { length } from '../sim/vec';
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
