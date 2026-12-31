import { add, length, normalize, sub, type Vec2 } from '../vec';
import { endpointRouteVelocity, roundingBound, ZERO, type BrakeSchedule, type FlightPilot, type Goal, type RouteView, type VectorView } from './flightPilot';
import { ePilotKind } from './enums';
import type { HullSample } from './hull';
import { turnTime } from './attitude';
import { limitArrival, type CruiseLeg } from './speedLimit';

// The route owns point order and leg-entry acceleration. Each installed pilot assigns
// its passage speed from the incoming and outgoing displacements.

export interface Route {
  points: Vec2[];
  /** Index of the point being flown to. */
  index: number;
  /** Where the route started (the "previous point" of the first one). */
  start: Vec2;
  /** The helm owns the STOP schedule across pilot changes. */
  brake?: BrakeSchedule;
  /** A derived STOP marker stays valid only on an uninterrupted flight. */
  stopSample?: HullSample;
  /** Fly-on mode only: the last point is passed and the ship keeps its course. */
  finished: boolean;
  /** Full-thrust acceleration at leg entry fixes its requested pass velocity as mass changes. */
  legAccel: number | null;
  /** A copy of a flight may share this immutable order until either copy enters a new leg. */
  legOrder?: { index: number; next?: Vec2; stop: boolean; pilot: ePilotKind; goal: Goal };
  /** Speed limit the order fixed for the whole route, km/s relative to each point (speedLimit.ts). */
  speedLimit: number;
  /** Current speed control. A forecast shares it only until the next step. */
  cruise: CruiseLeg | null;
}

export function createRoute(start: Vec2, points: Vec2[], speedLimit = Infinity): Route {
  return { points: [...points], index: 0, start: { ...start }, finished: false, legAccel: null, speedLimit, cruise: null };
}

type RoutePilot = Pick<FlightPilot<VectorView, unknown>, 'kind' | 'routeVelocity'>;

/** The two neighbouring legs must each leave room to reverse thrust.
 * Replace the straight-line peak sqrt(A D) in the scheduled bisector rule
 * by the positive root of D = V²/A + V T. This only prices an automatic
 * pass on entry. Explicit endpoint velocities are never renegotiated. */
function turnLimit(incoming: Vec2, outgoing: Vec2, accel: number, view: RouteView): number
{
    const distance = Math.min(length(incoming), length(outgoing));
    if (distance === 0 || accel <= 0) return 0;
    const cosine = length(add(normalize(incoming), normalize(outgoing))) / 2;
    if (cosine <= roundingBound(4)) return 0;
    const turn = turnTime(Math.PI, view.turnRate ?? Infinity, view.angularAccel ?? Infinity);
    return cosine * 2 * distance / (turn + Math.hypot(turn, 2 * Math.sqrt(distance / accel)));
}

/** Supply the two leg displacements to the installed pilot's speed policy. */
export function routeGoal(route: Route, currentAccel: number, stopAtEnd = true, pilot?: RoutePilot, view?: RouteView): Goal {
  const acceleration = route.legAccel ?? currentAccel;
  const index = route.index;
  const point = route.points[index];
  const next = route.points[index + 1];
  const order = route.legOrder;
  if (order && order.index === index && order.next === next && order.stop === (!next && stopAtEnd)
      && order.pilot === pilot?.kind && order.goal.pos === point && order.goal.brake === route.brake) return order.goal;
  let previous = route.start;
  if (index > 0) {
    previous = route.points[index - 1];
  }
  const incoming = sub(point, previous);
  if (!next && stopAtEnd)
  {
      const end: Goal = { pos: point, vel: ZERO, arrive: ZERO };
      if (route.brake) end.brake = route.brake;
      return end;
  }
  const outgoing = next && sub(next, point);
  const arrive = pilot ? pilot.routeVelocity(incoming, outgoing, acceleration, view)
    : endpointRouteVelocity(incoming, outgoing, acceleration);
  const goal: Goal = { pos: point, vel: ZERO, arrive };
  if (outgoing) {
    goal.via = true;
    // At zero authority every geometric speed is zero. A true reversal or repeated point
    // requests a stop; an ordinary bend can still hand off on its ballistic crossing.
    if (pilot?.kind === ePilotKind.Reactive && acceleration === 0 && length(incoming) > 0 && length(outgoing) > 0
        && length(add(normalize(incoming), normalize(outgoing))) > 2 * roundingBound(4)) goal.ballisticVia = true;
    if (pilot && pilot.kind !== ePilotKind.Reactive && view?.turnRate !== undefined)
    {
        const limit = turnLimit(incoming, outgoing, acceleration, view);
        if (limit === 0) return { ...goal, arrive: ZERO };
        return limitArrival(goal, Math.min(limit, route.speedLimit));
    }
  }
  return limitArrival(goal, route.speedLimit);
}

function assignLeg(route: Route, accel: number, stop: boolean, pilot: RoutePilot, view: RouteView): Goal {
  const goal = routeGoal(route, accel, stop, pilot, view);
  if (route.legOrder?.goal !== goal) {
    const next = route.points[route.index + 1];
    route.legOrder = { index: route.index, next, stop: !next && stop, pilot: pilot.kind, goal };
  }
  return goal;
}

/**
 * One step along the route: when the pilot completes its current task, move on to the
 * next point and return that goal. Scheduled pilots meet the waypoint endpoint; reactive
 * pilots hand off at braking distance. In fly-on mode a reactive pilot may acquire the
 * final course before the marker, then coast along that line through and beyond it.
 * A stop already flown still counts when a new point is appended after landing.
 */
export function routeGoalForStep(route: Route, pilot: RoutePilot & Pick<FlightPilot<VectorView, unknown>, 'goal' | 'hasArrived'>,
  accel: number, ship: RouteView, stopAtEnd: boolean, dt: number): Goal | null {
  if (route.finished) return null;
  route.legAccel ??= accel;
  // The governor can own a whole leg without waking the free pilot.
  // Observe the VIA it actually flew at every boundary, including a
  // Reactive release before the marker. A clock alone cannot confirm it.
  const governed = route.cruise?.active && route.cruise.index === route.index;
  const previous = governed && route.legOrder?.goal.via ? route.legOrder.goal : pilot.goal;
  let goal = assignLeg(route, accel, stopAtEnd, pilot, ship);
  const samePoint = previous && previous.pos.x === goal.pos.x && previous.pos.y === goal.pos.y;
  if (samePoint && pilot.hasArrived(ship, previous, dt)) {
    if (route.index < route.points.length - 1) {
      route.index++;
      route.legAccel = accel;
      goal = assignLeg(route, accel, stopAtEnd, pilot, ship);
    } else if (!stopAtEnd && pilot.hasArrived(ship, goal, dt)) {
      route.finished = true;
      route.cruise = null;
      return null;
    }
  }
  return goal;
}
