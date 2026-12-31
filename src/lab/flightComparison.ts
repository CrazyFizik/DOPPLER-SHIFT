import { SIM_DT } from '../sim/clock';
import { coastArrivalTicks, copyGoal, ZERO, type Goal } from '../sim/flight/flightPilot';
import type { FuelUsed, HullState } from '../sim/flight/hull';
import { createRoute, routeGoal } from '../sim/flight/route';
import { add, dot, length, scale, sub, type Vec2 } from '../sim/vec';
import { designAcceleration, KESTREL_BLUEPRINT } from '../sim/blueprints';
import { createFlight, routeAcceleration, type InstalledFlight } from '../sim/flight/installed';
import { hasFlightPropellant } from '../sim/ship/flightState';
import { DEFAULT_INTEGRATION_METHOD } from '../sim/physics/integrator';
import { ePilotKind, eFlightModelId } from '../sim/flight/enums';
import type { eIntegrationMethod } from '../sim/physics/enums';

export interface ComparisonGoal extends Goal {
  arrive: Vec2;
}

/** Trials share the initial motion and waypoints. Explicit velocity orders stay fixed. */
export interface ComparisonRoute {
  model: eFlightModelId;
  /** Captured with the order so live flight, preview and workers use the same equations. */
  integrationMethod?: eIntegrationMethod;
  state: HullState;
  startTick: number;
  goals: ComparisonGoal[];
  /** Present for plotted routes. Reactive pilots choose their speed when entering each leg. */
  keepCourse?: boolean;
  /** Ceiling on commanded main-drive acceleration, km/s², captured with the order. The game's
   * full-load ceiling when absent; Infinity flies the trial at full rated thrust. */
  accelLimit?: number;
}

/** The lab hull's default ceiling: its full-load acceleration, as a game ship starts with. */
export const LAB_ACCEL_LIMIT = designAcceleration(KESTREL_BLUEPRINT);

/** The lab hull with the trial's ceiling. Every trial, preview and worker builds its drive here. */
export function trialFlight(route: Pick<ComparisonRoute, 'model' | 'integrationMethod' | 'accelLimit'>, pilot: ePilotKind): InstalledFlight {
  return createFlight(route.model, pilot, route.integrationMethod, 1, 1, KESTREL_BLUEPRINT, 1, route.accelLimit ?? LAB_ACCEL_LIMIT);
}

export interface FlightComparisonResult {
  pilot: ePilotKind;
  status: 'arrived' | 'dry' | 'noPlan' | 'limit';
  /** One-based index in the captured route. */
  leg: number;
  elapsedSeconds: number;
  /** Sum of delivered velocity-change magnitudes, km/s. */
  deltaV: number;
  /** Distance (km) and speed error (km/s) at the end of the replay. */
  positionError: number;
  velocityError: number;
  /** Measured tank draw and its consumers during a vernier trial, all in tonnes. */
  fuelUsed?: FuelUsed & { total: number };
}

/** Short legs get one simulated day to absorb replans. A longer planned leg gets its full ETA. */
const MIN_LEG_HORIZON = Math.round(24 * 60 * 60 / SIM_DT);

function copyState(state: HullState): HullState {
  return { ...state, pos: { ...state.pos }, vel: { ...state.vel } };
}

/** Capture the route and the scheduled pilots' pass velocities at plot time. */
export function plotComparisonRoute(model: eFlightModelId, state: HullState, startTick: number,
  points: Vec2[], keepCourse: boolean, integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD,
  accelLimit = LAB_ACCEL_LIMIT): ComparisonRoute {
  const leg = createRoute(state.pos, points);
  const flight = trialFlight({ model, integrationMethod, accelLimit }, ePilotKind.Zem);
  const acceleration = routeAcceleration(flight, state);
  const hull = flight.view(state);
  const goals: ComparisonGoal[] = [];
  for (; leg.index < points.length; leg.index++) {
    const goal = copyGoal(routeGoal(leg, acceleration, !keepCourse, flight.pilot, hull));
    goals.push({ ...goal, arrive: goal.arrive ?? { ...ZERO } });
  }
  return { model, integrationMethod, state: copyState(state), startTick, goals, keepCourse, accelLimit };
}

/** Resolve a plotted waypoint once at leg entry, using the installed pilot and current mass. */
export function comparisonLegGoal(route: ComparisonRoute, leg: number, flight: InstalledFlight, state: HullState): ComparisonGoal {
  if (route.keepCourse === undefined || flight.pilot.kind !== ePilotKind.Reactive) return route.goals[leg];
  const previous = leg === 0 ? route.state.pos : route.goals[leg - 1].pos;
  const current = route.goals[leg].pos;
  const next = route.goals[leg + 1];
  const geometry = createRoute(previous, next ? [current, next.pos] : [current]);
  const goal = routeGoal(geometry, routeAcceleration(flight, state), !route.keepCourse, flight.pilot, flight.view(state));
  return { ...goal, arrive: goal.arrive ?? ZERO };
}

export function goalAt(goal: ComparisonGoal, elapsedSeconds: number): ComparisonGoal {
  if (!goal.vel || (goal.vel.x === 0 && goal.vel.y === 0)) {
    return goal;
  }
  return { ...goal, pos: add(goal.pos, scale(goal.vel, elapsedSeconds)) };
}

/** The game gives each plotted via/course order to the pilot before testing its handoff. */
export function comparisonLegComplete(route: ComparisonRoute, flight: InstalledFlight, state: HullState,
  goal: ComparisonGoal, firstTick: boolean): boolean {
  if (firstTick && route.keepCourse !== undefined && (goal.via || route.keepCourse)) return false;
  return flight.pilot.hasArrived(flight.view(state), goal, SIM_DT);
}

/** Runs in a worker. Observe each pilot's own completion event before coasting the next
 * tick. Position/velocity residuals remain measurements: a reactive anchor/course is not
 * an exact endpoint claim. A failure reports the state at the unfinished leg. */
export function comparePilotRoute(route: ComparisonRoute, pilot: ePilotKind, maxTicks?: number): FlightComparisonResult {
  const flight = trialFlight(route, pilot);
  let state = copyState(route.state);
  let tick = 0;
  let deltaV = 0;
  const fuel = { total: 0, main: 0, rcsTranslation: 0, rcsRotation: 0 };
  let leg = 0;
  let legGoal = comparisonLegGoal(route, leg, flight, state);
  let goal = legGoal;
  let dryCoast = false;
  let reactiveDryCoastCertified = false;
  let legStart = 0;
  let deadline = MIN_LEG_HORIZON;
  let status: FlightComparisonResult['status'] = 'arrived';
  while (true) {
    if (comparisonLegComplete(route, flight, state, goal, tick === legStart)) {
      if (leg + 1 === route.goals.length) {
        break;
      }
      leg++;
      legGoal = comparisonLegGoal(route, leg, flight, state);
      goal = goalAt(legGoal, tick * SIM_DT);
      dryCoast = false;
      reactiveDryCoastCertified = false;
      legStart = tick;
      deadline = legStart + MIN_LEG_HORIZON;
      continue;
    }
    if (tick >= deadline || (maxTicks !== undefined && tick >= maxTicks)) {
      status = 'limit';
      break;
    }
    if (!hasFlightPropellant(state) && !dryCoast && !reactiveDryCoastCertified) {
      if (!flight.pilot.schedulesArrival) {
        const coast = flight.estimate(state, goal, SIM_DT);
        if (!Number.isFinite(coast.deltaV)) {
          status = 'dry';
          break;
        }
        deadline = Math.max(deadline, tick + coast.ticks + 1);
        reactiveDryCoastCertified = true;
        // Keep observing the reactive pilot so it acquires the anchor plane and
        // hands off exactly as live flight does. Certify once per leg: repeatedly
        // extending the deadline could hide numerical stagnation at huge coordinates.
      } else {
        const coast = coastArrivalTicks({ ...state, accel: 0 }, goal, SIM_DT);
        if (coast === null) {
          status = 'dry';
          break;
        }
        deadline = Math.max(deadline, tick + coast + 1);
        dryCoast = true;
      }
    }
    const before = state;
    const previousTime = flight.pilot.ticksLeft;
    let guidanceGoal: Goal | null = goal;
    if (dryCoast) {
      // Ballistic reachability has already been checked for this leg. Fly the
      // hull's usual coast command one tick so attitude and rounding agree
      // with the live simulation without solving the same arrival time again.
      guidanceGoal = null;
    }
    const step = flight.step(before, guidanceGoal, SIM_DT);
    state = step.state;
    if (step.fuelUsed) {
      fuel.main += step.fuelUsed.main;
      fuel.rcsTranslation += step.fuelUsed.rcsTranslation;
      fuel.rcsRotation += step.fuelUsed.rcsRotation;
    }
    deltaV += length(sub(state.vel, before.vel));
    tick++;
    goal = goalAt(legGoal, tick * SIM_DT);
    if (tick === legStart + 1 && Number.isSafeInteger(flight.pilot.ticksLeft)) {
      // A chosen pilot's first step already planned the leg. Leave one tick to observe
      // arrival, and keep this deadline fixed across subsequent corrective manoeuvres.
      deadline = Math.max(deadline, tick + flight.pilot.ticksLeft + 1);
    }
    if (dryCoast) {
      // Accumulated position rounding can move a marginal hit beyond closest approach.
      let relativeVelocity = state.vel;
      if (goal.vel) {
        relativeVelocity = sub(relativeVelocity, goal.vel);
      }
      if (dot(sub(goal.pos, state.pos), relativeVelocity) <= 0) {
        dryCoast = false;
      }
    } else if (flight.pilot.schedulesArrival && flight.pilot.ticksLeft === Infinity) {
      status = 'noPlan';
      break;
    } else if (flight.pilot.schedulesArrival && previousTime === 0 && flight.pilot.ticksLeft === 0 && step.throttle === 0
      && before.propellant === state.propellant
      && !flight.pilot.hasArrived(flight.view(state), goal, SIM_DT)) {
      // An unplanned coast and the last tick of a plan can both leave zero ticks remaining.
      if (!Number.isFinite(flight.estimate(state, goal, SIM_DT).deltaV)) {
        status = 'noPlan';
        break;
      }
    }
  }
  const result: FlightComparisonResult = {
    pilot, status, leg: leg + 1, elapsedSeconds: tick * SIM_DT, deltaV,
    positionError: length(sub(state.pos, goal.pos)), velocityError: length(sub(state.vel, goal.arrive)),
  };
  if (route.model === eFlightModelId.M7 || route.model === eFlightModelId.M8) {
    fuel.total = route.state.propellant - state.propellant;
    result.fuelUsed = fuel;
  }
  return result;
}
