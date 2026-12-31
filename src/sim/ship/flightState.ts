// Route orders, prediction and plotter telemetry for the flight-model ladder.
import { designAcceleration, KESTREL_BLUEPRINT, type ShipBlueprint } from '../blueprints';
import { SIM_DT, TICKS_PER_SECOND } from '../clock';
import { sameHull, sampleHull, type HullState } from '../flight/hull';
import { StationKeeping } from '../flight/vernier/StationKeeping';
import { goalFrame, minimumDeltaV, tolerances, THRUST_MARGIN, ZERO, type Goal, type RouteView } from '../flight/flightPilot';
import { createRoute, routeGoal, routeGoalForStep, type Route } from '../flight/route';
import { advanceBrake, brakeBurns, brakingDrift } from '../flight/rocketBrake';
import { cruiseControl } from '../flight/speedLimit';
import { CourseHold } from '../flight/CourseHold';
import { RateLimitedFlight, VernierFlight, brakeAlignmentTicks, halfTurnTicks, createFlight, routeAcceleration, type InstalledFlight } from '../flight/installed';
import { RollingTrack, type TrackForecast, type TrackPoint } from '../rollingTrack';
import { add, angleOf, dot, length, normalize, scale, sub, vec, wrapAngle, type Vec2 } from '../vec';
import type { WorldView } from '../worldView';
import { DEFAULT_INTEGRATION_METHOD } from '../physics/integrator';
import { ePilotKind, eFlightModelId, eOrderStatus, eFuelFeasibility } from '../flight/enums';
import type { eIntegrationMethod } from '../physics/enums';

export interface FlightState {
  readonly blueprint: ShipBlueprint;
  model: eFlightModelId;
  flight: InstalledFlight;
  s: HullState;
  route: Route | null;
  orderKind: 'coast' | 'goTo' | 'stop' | 'course' | 'station' | 'rendezvous';
  /** The velocity of a 'course' order, km/s. */
  course: Vec2 | null;
  station: StationKeeping | null;
  /** Last reported moving fix. Forecasts advance it on their own clock. */
  rendezvous: { pos: Vec2; vel: Vec2; timeTicks: number } | null;
  /** COURSE: pass the last route point and keep the course (true), or stop on it (false). */
  keepCourse: boolean;
  /** Nose turn rate this step (axial hulls), rad/s. */
  angVel: number;
  /** Mean thrust this step as a fraction of full thrust. */
  thrust: number;
  rcsTranslation: number;
  rcsVector?: Vec2;
  rcsTorque: number;
  /** Acceleration this step, km/s². */
  accel: number;
  /** Share of the commanded acceleration the hull could not deliver this step. */
  saturation: number;
  tick: number;
  /** Elapsed game time in 1/60 s units; `tick` counts executed flight steps. */
  timeTicks: number;
  dt: number;
  /** Bumped on new orders or integration settings, so forecasts and budgets rebuild. */
  version: number;
  mainEffectiveness: number;
  rcsEffectiveness: number;
  exhaustFactor: number;
  /** Ceiling on commanded main-drive acceleration, km/s². The design's full-load acceleration by default. */
  accelLimit: number;
}

export function createFlightState(model: eFlightModelId = eFlightModelId.M1, pilot: ePilotKind = ePilotKind.Zem,
  method: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD, blueprint = KESTREL_BLUEPRINT): FlightState {
  const accelLimit = designAcceleration(blueprint);
  const flight = createFlight(model, pilot, method, 1, 1, blueprint, 1, accelLimit);
  const s: HullState = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 2, propellant: blueprint.propellant.capacity_t, angVel: 0 };
  return {
    blueprint,
    model,
    flight,
    s,
    route: null,
    orderKind: 'coast',
    course: null,
    station: null,
    rendezvous: null,
    keepCourse: false,
    angVel: 0,
    thrust: 0,
    rcsTranslation: 0,
    rcsTorque: 0,
    accel: 0,
    saturation: 0,
    tick: 0,
    timeTicks: 0,
    dt: SIM_DT,
    version: 0,
    mainEffectiveness: 1,
    rcsEffectiveness: 1,
    exhaustFactor: 1,
    accelLimit,
  };
}

/** Game ships use M8 dynamics and Tier II bang-bang guidance with their fitted propulsion. */
export function createDefaultFlight(blueprint = KESTREL_BLUEPRINT): FlightState {
  return createFlightState(eFlightModelId.M8, ePilotKind.BangBang, DEFAULT_INTEGRATION_METHOD, blueprint);
}

function resetPilot(ship: FlightState): void {
  ship.flight = ship.flight.withPilot(ship.flight.pilot.kind);
}

/** Rebuild the drive and pilot from the ship's current equipment and settings. */
function installFlight(ship: FlightState): void
{
    ship.flight = createFlight(ship.model, ship.flight.pilot.kind, ship.flight.integrationMethod,
        ship.mainEffectiveness, ship.rcsEffectiveness, ship.blueprint, ship.exhaustFactor, ship.accelLimit);
}

/** Handover is normally observed at the next tick boundary. Check it
 * against the old goal before discarding a pilot or its capped schedule.
 * A governed VIA may have flown without consulting the free pilot at all. */
function creditArrival(ship: FlightState): void
{
    const { route, flight, s } = ship;
    if (ship.orderKind !== 'goTo' || !route?.legOrder || route.finished) return;
    routeGoalForStep(route, flight.pilot, routeAcceleration(flight, s), flight.view(s), stopsAtEnd(ship), ship.dt);
}

/** Keep the measured hull and the captain's orders when changing dynamics or mass law. */
export function setFlightModel(ship: FlightState, model: eFlightModelId): void
{
    if (ship.model === model) return;
    creditArrival(ship);
    ship.model = model;
    installFlight(ship);
    if (ship.orderKind === 'stop')
    {
        planStop(ship);
        return;
    }
    if (ship.station && !(ship.flight instanceof VernierFlight))
    {
        // Only verniers can execute a formation sample. The controller remains in charge.
        orderCoast(ship);
        return;
    }
    invalidatePlan(ship);
}

/** A changed installed drive rating invalidates the pilot's schedule and its predicted route. */
export function setFlightEffectiveness(ship: FlightState, main: number, rcs: number, exhaustFactor = 1): void {
  if (main === ship.mainEffectiveness && rcs === ship.rcsEffectiveness && exhaustFactor === ship.exhaustFactor) return;
  ship.mainEffectiveness = main;
  ship.rcsEffectiveness = rcs;
  ship.exhaustFactor = exhaustFactor;
  reinstallDrive(ship);
}

/** Set the ceiling on commanded main-drive acceleration (km/s²; Infinity removes it) and replan. */
export function setAccelLimit(ship: FlightState, limit: number): void {
  if (!(limit > 0) || limit === ship.accelLimit) return;
  ship.accelLimit = limit;
  reinstallDrive(ship);
}

/** A changed drive rating or ceiling invalidates the pilot's schedule and the route's leg plan. */
function reinstallDrive(ship: FlightState): void {
  creditArrival(ship);
  installFlight(ship);
  // STOP's point is derived from the available brake. A change in thrust
  // invalidates the marker itself, even when the route still exists.
  if (ship.orderKind === 'stop' && !(ship.flight instanceof VernierFlight)) {
    planStop(ship);
    return;
  }
  if (ship.route) {
    ship.route.legAccel = null;
    ship.route.legOrder = undefined;
    ship.route.cruise = null;
  }
  ship.version++;
}

/** Hand the current order to another pilot; it plans afresh from where the ship is. */
export function setPilot(ship: FlightState, kind: ePilotKind): void {
  creditArrival(ship);
  ship.flight = ship.flight.withPilot(kind);
  invalidatePlan(ship);
}

/** Keep the measured state and orders; rebuild the same rated model and replan. */
export function setIntegrationMethod(ship: FlightState, method: eIntegrationMethod): void {
  if (ship.flight.integrationMethod === method) {
    return;
  }
  creditArrival(ship);
  ship.flight = ship.flight.withIntegrationMethod(method);
  invalidatePlan(ship);
}

function invalidatePlan(ship: FlightState): void
{
    if (ship.route && !ship.route.finished)
    {
        ship.route.legAccel = null;
        ship.route.legOrder = undefined;
        ship.route.cruise = null;
    }
    ship.version++;
}

/** A schedule built on the old time grid cannot be continued on a different step. */
export function setFlightStep(ship: FlightState, dt: number): void {
  if (ship.dt === dt) return;
  creditArrival(ship);
  ship.dt = dt;
  if (ship.orderKind === 'stop' && !(ship.flight instanceof VernierFlight) && !ship.route?.finished) {
    planStop(ship);
    return;
  }
  if (ship.rendezvous) resetPilot(ship);
  if (ship.route && !ship.route.finished) {
    ship.route.legAccel = null;
    ship.route.legOrder = undefined;
    ship.route.cruise = null;
    resetPilot(ship);
  }
  ship.version++;
}

function replaceRoute(ship: FlightState, order: 'goTo' | 'stop' | 'course' | 'coast', route: Route | null, course: Vec2 | null = null): void
{
    ship.station = null;
    ship.rendezvous = null;
    ship.course = course;
    ship.orderKind = order;
    ship.route = route;
    resetPilot(ship);
    ship.version++;
}

/** Click replaces the route with one point and keeps the selected COURSE setting. */
export function goToPoint(ship: FlightState, p: Vec2, speedLimit = Infinity): void
{
    replaceRoute(ship, 'goTo', createRoute(ship.s.pos, [p], speedLimit));
}

/** Shift+click: append a point; the current last point becomes a pass point. */
export function addRoutePoint(ship: FlightState, p: Vec2, speedLimit = Infinity): void {
  const route = ship.route;
  if (!route || ship.orderKind === 'stop') return goToPoint(ship, p, speedLimit);
  if (route.speedLimit !== speedLimit) creditArrival(ship);
  const passed = route.finished || route.cruise?.rejoining;
  route.points.push(p);
  // The newest order's limit applies to the rest of the route; the current leg plans afresh.
  if (route.speedLimit !== speedLimit) {
    route.speedLimit = speedLimit;
    route.legOrder = undefined;
    route.cruise = null;
  }
  if (passed) {
    // A reactive COURSE can be acquired upstream of its marker. Appending makes
    // that marker a VIA with a new turn angle, including a possible reversal.
    const course = route.legOrder?.goal ?? ship.flight.pilot.goal;
    const ahead = course?.arrive && dot(sub(course.pos, ship.s.pos), normalize(course.arrive));
    if (!course || ahead === undefined
        || ahead <= tolerances(ship.flight.view(ship.s), course, ship.dt).pos) route.index++;
    route.finished = false;
    route.cruise = null;
    route.legAccel = null;
    route.legOrder = undefined;
    resetPilot(ship);
  }
  ship.version++;
}

/** Drift through the turn, then brake along the track under the installed mass law. */
function stoppingRoute(ship: FlightState): Route | null
{
    const { pos, vel } = ship.s;
    const speed = length(vel);
    if (speed === 0) return createRoute(pos, [pos]);
    const accel = ship.flight.view(ship.s).accel * (1 - THRUST_MARGIN);
    if (!(accel > 0)) return null;
    const turn = brakeAlignmentTicks(ship.flight, ship.s, scale(vel, -1), ship.dt);
    if (!Number.isFinite(turn)) return null;
    const burns = brakeBurns(speed, accel, ship.dt);
    const marker = add(pos, scale(vel, brakingDrift(turn, burns, ship.dt)));
    const route = createRoute(pos, [marker]);
    route.brake = { wait: turn, burns };
    return route;
}

/** STOP: turn if required, then brake along the current track. */
export function orderStop(ship: FlightState): void {
  ship.keepCourse = false;
  planStop(ship);
}

/** Verniers brake directly. Other drives need a reachable stopping point. */
function planStop(ship: FlightState): void
{
    const route = ship.flight instanceof VernierFlight ? null : stoppingRoute(ship);
    if (route) route.stopSample = sampleHull(ship.s, ship.dt);
    replaceRoute(ship, 'stop', route);
}

/** K: COURSE on/off — keep course past the last route point, or stop on it. */
export function toggleKeepCourse(ship: FlightState): void {
  ship.keepCourse = !ship.keepCourse;
  if (!ship.keepCourse && ship.orderKind === 'goTo' && ship.route?.finished) {
    ship.route.finished = false;
    ship.route.legAccel = null;
    ship.route.legOrder = undefined;
    resetPilot(ship);
  }
  ship.version++;
}

/** Course and speed: change to this velocity and keep it. */
export function orderCourse(ship: FlightState, velocity: Vec2): void
{
    replaceRoute(ship, 'course', null, { ...velocity });
}

/** COAST: drop the route, drive off. */
export function orderCoast(ship: FlightState): void
{
    replaceRoute(ship, 'coast', null);
}

const stopsAtEnd = (ship: FlightState): boolean => ship.orderKind === 'stop' || !ship.keepCourse;

function currentLeg(ship: FlightState, route: Route): Goal | null
{
    const { flight, s, dt } = ship;
    const view: RouteView = flight.view(s);
    const goal = routeGoalForStep(route, flight.pilot, routeAcceleration(flight, s), view, stopsAtEnd(ship), dt);
    if (!goal || !Number.isFinite(route.speedLimit) || !(route.speedLimit > 0)) return goal;
    const cruiseShip = {
        pos: s.pos, vel: s.vel, accel: view.accel, dt, scheduled: flight.pilot.schedulesArrival,
        canTrim: view.turnRate === undefined || (view.rcsAccel ?? 0) > 0,
        alignment: (direction: Vec2) => brakeAlignmentTicks(flight, s, direction, dt) * dt,
        halfTurn: halfTurnTicks(flight, s, dt) * dt,
    };
    const control = cruiseControl(cruiseShip, goal, route.index, route.speedLimit, route.cruise);
    if (route.cruise?.active && (!control.active || control.index !== route.cruise.index)) resetPilot(ship);
    route.cruise = control;
    return goal;
}

/** Meet a coasting ship with zero relative velocity. The pilot keeps its plan for consistent fixes. */
export function orderRendezvous(ship: FlightState, point: Vec2, velocity: Vec2): void
{
    if (!ship.rendezvous) resetPilot(ship);
    ship.station = null;
    ship.route = null;
    ship.course = null;
    ship.orderKind = 'rendezvous';
    ship.rendezvous = { pos: { ...point }, vel: { ...velocity }, timeTicks: ship.timeTicks };
    ship.version++;
}

/** A short-lived formation update. Losing further samples must not leave a drive burning. */
export function orderStation(ship: FlightState, leader: number, point: Vec2, velocity: Vec2, speed: number, interval: number,
    followAcceleration = true): void
{
    if (!(ship.flight instanceof VernierFlight)) return;
    if (!ship.station) resetPilot(ship);
    ship.rendezvous = null;
    ship.station = new StationKeeping(leader, { ...point }, { ...velocity }, speed, ship.timeTicks, interval * TICKS_PER_SECOND,
        followAcceleration ? ship.station : null);
    ship.orderKind = 'station';
    ship.route = null;
    ship.course = null;
    ship.version++;
}

// KEEP accepts an actual forward crossing between ticks. The ship need not match
// a scheduled endpoint velocity to continue through the marker.
function passedCourse(ship: FlightState, before: Vec2, state: HullState): boolean
{
    const route = ship.route;
    if (!ship.keepCourse || ship.orderKind !== 'goTo' || !route?.cruise || route.finished
        || route.index !== route.points.length - 1) return false;
    const goal = route.legOrder?.goal;
    if (!goal?.arrive) return false;
    if (route.cruise.rejoining)
    {
        const axis = normalize(goal.arrive);
        const side = { x: -axis.y, y: axis.x };
        const tolerance = tolerances(ship.flight.view(state), goal, ship.dt);
        return dot(state.vel, axis) > 0 && Math.abs(dot(sub(goal.pos, state.pos), side)) <= tolerance.pos
            && Math.abs(dot(state.vel, side)) <= tolerance.vel;
    }
    const offset = sub(goal.pos, before);
    const travel = sub(state.pos, before);
    const along = dot(offset, goal.arrive);
    const advance = dot(travel, goal.arrive);
    if (along < 0 || advance <= 0 || along > advance || dot(state.vel, goal.arrive) <= 0) return false;
    const miss = sub(offset, scale(travel, along / advance));
    const tolerance = tolerances(ship.flight.view(state), goal, ship.dt);
    return length(miss) <= tolerance.pos;
}

export function stepFlightState(ship: FlightState, dt = ship.dt): void {
  if (dt !== ship.dt) setFlightStep(ship, dt);
  const before = ship.s;
  // STOP cancels the measured velocity. A push can move its stopping
  // point or remove the need to burn entirely. Plotted points stay fixed.
  if (ship.route?.stopSample && !sameHull(ship.route.stopSample, before, dt)) planStop(ship);
  if (ship.station?.Expired(ship.timeTicks)) orderCoast(ship);
  let goal: Goal | null = null;
  const fix = ship.rendezvous;
  if (fix)
  {
    const elapsed = (ship.timeTicks - fix.timeTicks) * SIM_DT;
    goal = { pos: add(fix.pos, scale(fix.vel, elapsed)), vel: fix.vel };
  }
  else if (ship.route) {
    goal = currentLeg(ship, ship.route);
  }
  let result;
  if (ship.station && ship.flight instanceof VernierFlight)
  {
    const drive = ship.flight.propulsion;
    result = drive.step(before, ship.station.Steer(before, drive.accelNow(before.propellant), ship.timeTicks, dt), dt);
  }
  else if (ship.orderKind === 'stop' && ship.flight instanceof VernierFlight) {
    result = ship.flight.brake(before, dt);
  } else if (ship.course) {
    const view = ship.flight.view(before);
    result = ship.flight.step(before, CourseHold.Goal(view, ship.course), dt, CourseHold.Control(view, ship.course, dt));
  } else {
    result = ship.flight.step(before, goal, dt, ship.route?.cruise);
  }
  const { state, throttle, rcsTranslation, rcsTorque, rcsVector, saturation } = result;
  if (ship.route?.brake) ship.route.brake = advanceBrake(ship.route.brake);
  if (ship.route?.stopSample) ship.route.stopSample = sampleHull(state, dt);
  if (ship.route && passedCourse(ship, before.pos, state)) {
    ship.route.finished = true;
    ship.route.cruise = null;
  }
  ship.s = state;
  ship.thrust = throttle * ship.mainEffectiveness;
  ship.saturation = saturation ?? 0;
  ship.rcsTranslation = (rcsTranslation ?? 0) * ship.rcsEffectiveness;
  ship.rcsTorque = (rcsTorque ?? 0) * ship.rcsEffectiveness;
  ship.rcsVector = rcsVector && ship.rcsEffectiveness !== 1 ? scale(rcsVector, ship.rcsEffectiveness) : rcsVector;
  ship.accel = length(sub(state.vel, before.vel)) / dt;
  ship.angVel = state.angVel;
  if (ship.flight instanceof RateLimitedFlight) {
    ship.angVel = wrapAngle(state.heading - before.heading) / dt;
  }
  ship.tick++;
  ship.timeTicks += dt * TICKS_PER_SECOND;
}

/** Continue an actual helm, including pilot memory and mutable orders. Forecasts retain their lightweight copy. */
export function cloneHelm(ship: FlightState): FlightState {
  // StationKeeping is an immutable order sample with methods. Reissuing replaces it in one branch.
  const { flight, blueprint, station, ...orders } = ship;
  return { ...structuredClone(orders), blueprint, station, flight: flight.clone() };
}

function copyShip(ship: FlightState): FlightState {
  return {
    ...ship,
    flight: ship.flight.clone(),
    route: ship.route ? { ...ship.route, points: [...ship.route.points] } : null,
  };
}

/** Torque is uncharged on inertial hulls. On vernier hulls it consumes the
 * shared tank. Neither should wait for a missing rotation channel. */
function settlingRotation(ship: FlightState): boolean
{
    const drive = ship.flight.propulsion;
    return ship.s.angVel !== 0 && 'angularAccelNow' in drive && drive.angularAccelNow(ship.s.propellant) > 0;
}

/** The ship has arrived at the final stop of its current route. */
function atFinalStop(ship: FlightState): boolean {
  if (settlingRotation(ship)) return false;
  if (ship.orderKind === 'stop' && ship.flight instanceof VernierFlight) {
    return ship.flight.stopped(ship.s, ship.dt);
  }
  const r = ship.route;
  return r !== null && stopsAtEnd(ship) && r.index === r.points.length - 1 && !r.cruise?.active && ship.flight.pilot.arrived;
}

/** The ship flies the ordered course at the ordered speed. */
export function courseReached(ship: FlightState): boolean
{
    return ship.course !== null && CourseHold.Reached(ship.flight.view(ship.s), ship.course, ship.dt);
}

export function createFlightForecast(sampleEvery?: number): RollingTrack<FlightState> {
  return new RollingTrack<FlightState>({
    clone: copyShip,
    position: (ship) => ship.s.pos,
    step: stepFlightState,
    stopped: (ship) => {
      if (atFinalStop(ship)) return true;
      if (!ship.route || ship.route.finished || !hasFlightPropellant(ship.s)) {
        return ship.s.vel.x === 0 && ship.s.vel.y === 0 && !settlingRotation(ship);
      }
      return false;
    },
  }, sampleEvery ?? ((ship) => Math.max(1, Math.round(0.25 / ship.dt))));
}

/** Exact predicted track: the same hull and pilot flown ahead on a copy, tick by tick. */
export function predictFlightTrack(ship: FlightState, horizonTicks: number): TrackPoint[] {
  return createFlightForecast(1).update(ship, ship.version, horizonTicks, Infinity);
}

export function hasFlightPropellant(state: HullState): boolean {
  return state.propellant > 0;
}

export function flightMassTonnes(ship: FlightState): number {
  return ship.flight.propulsion.massOf(ship.s.propellant);
}

/** Full-thrust acceleration available with the propellant currently aboard. */
export function flightMaxAccel(ship: FlightState): number {
  if (ship.flight instanceof VernierFlight) {
    const view = ship.flight.view(ship.s);
    return view.accel + view.rcsAccel;
  }
  return ship.flight.propulsion.accelNow(ship.s.propellant);
}

export function flightDeltaV(ship: FlightState, propellant = ship.s.propellant): number {
  return ship.flight.propulsion.deltaVLeft(propellant);
}

export interface RouteBudget {
  current: eFuelFeasibility;
  firstIssue: { index: number; feasibility: Exclude<eFuelFeasibility, eFuelFeasibility.Feasible> } | null;
  /** Estimated tonnes left after the last waypoint of a fully funded route. */
  remainingAtEnd: number | null;
}

const budgets = new WeakMap<FlightState, { version: number; index: number; dry: boolean; budget: RouteBudget }>();

/** A course order needs the difference of the two velocities and nothing more. */
function courseBudget(ship: FlightState, course: Vec2, end?: FlightState): RouteBudget | null
{
    if (courseReached(ship)) return null;
    const { flight, s } = ship;
    const available = flight instanceof VernierFlight ? flight.translationBudget(s) : flight.propulsion.deltaVLeft(s.propellant);
    if (length(sub(course, s.vel)) > available)
    {
        const issue = eFuelFeasibility.InsufficientDeltaV;
        return { current: issue, firstIssue: { index: 0, feasibility: issue }, remainingAtEnd: null };
    }
    const remainingAtEnd = end && courseReached(end) ? end.s.propellant : null;
    return { current: eFuelFeasibility.Feasible, firstIssue: null, remainingAtEnd };
}

/** Mixed-efficiency thrusters and unscheduled feedback use the separately flown preview.
 * A scheduled single-engine leg can instead price its chosen impulse analytically. */
export function routeBudget(ship: FlightState, forecast?: TrackForecast<FlightState>): RouteBudget | null {
  if (ship.station || ship.rendezvous) return null;
  if (ship.course) return courseBudget(ship, ship.course, forecast?.end);
  if (ship.flight instanceof VernierFlight || !ship.flight.pilot.schedulesArrival) {
    if (ship.orderKind === 'coast' || atFinalStop(ship) || ship.route?.finished) return null;
    const end = forecast?.end;
    if (end && (atFinalStop(end) || end.route?.finished)) {
      return { current: eFuelFeasibility.Feasible, firstIssue: null, remainingAtEnd: end.s.propellant };
    }

    // Until the preview reaches arrival the engine duties and fuel cost are unknown.
    // An ideal translation budget still lets us flag a provably unfunded leg.
    const projected = end ?? ship;
    const route = projected.route;
    let available = ship.flight.propulsion.deltaVLeft(projected.s.propellant);
    if (ship.flight instanceof VernierFlight) {
      available = ship.flight.translationBudget(projected.s);
    }
    let unfunded: boolean;
    if (route) {
      const goal = routeGoal(route, routeAcceleration(projected.flight, projected.s), stopsAtEnd(projected), projected.flight.pilot, projected.flight.view(projected.s));
      const frame = goalFrame(projected.s, goal);
      let needed = minimumDeltaV(frame);
      if (!projected.flight.pilot.schedulesArrival) {
        if (goal.via) {
          // Anchor speed is a hint, so it cannot prove a fuel shortfall.
          needed = 0;
        } else if (length(frame.u) > 0) {
          needed = length(sub(frame.u, frame.w));
        }
      }
      unfunded = needed > available;
    } else {
      const tolerance = tolerances(ship.flight.view(projected.s), { pos: projected.s.pos }, projected.dt);
      unfunded = length(projected.s.vel) - available > tolerance.vel;
    }
    let issue: eFuelFeasibility.InsufficientDeltaV | eFuelFeasibility.Unverified | undefined;
    if (unfunded) {
      issue = eFuelFeasibility.InsufficientDeltaV;
    } else if (route && projected.flight.pilot.schedulesArrival && projected.flight.pilot.ticksLeft === Infinity) {
      issue = eFuelFeasibility.Unverified;
    }
    if (issue) {
      const index = route?.index ?? 0;
      let current: eFuelFeasibility = eFuelFeasibility.Feasible;
      if (index === (ship.route?.index ?? 0)) current = issue;
      return { current, firstIssue: { index, feasibility: issue }, remainingAtEnd: null };
    }
    if (route && !projected.flight.pilot.schedulesArrival && !hasFlightPropellant(projected.s)) {
      const goal = routeGoal(route, routeAcceleration(projected.flight, projected.s), stopsAtEnd(projected), projected.flight.pilot, projected.flight.view(projected.s));
      if (projected.flight.estimate(projected.s, goal, projected.dt).deltaV === 0) {
        // Certify this ballistic leg only. Later route fuel remains unknown.
        return { current: eFuelFeasibility.Feasible, firstIssue: null, remainingAtEnd: null };
      }
    }
    return null;
  }
  const route = ship.route;
  if (!route || route.finished || atFinalStop(ship)) return null;
  const cached = budgets.get(ship);
  const dry = ship.s.propellant <= 0;
  if (cached?.version === ship.version && cached.index === route.index && cached.dry === dry) return cached.budget;

  const budget: RouteBudget = { current: eFuelFeasibility.Feasible, firstIssue: null, remainingAtEnd: null };
  const leg = { ...route };
  let state = ship.s;
  // An appended point can turn a stop already flown into an intermediate waypoint. Start
  // from the same leg the pilot will take next without charging for the completed stop again.
  routeGoalForStep(leg, ship.flight.pilot, ship.flight.propulsion.accelNow(state.propellant), ship.flight.view(state), stopsAtEnd(ship), ship.dt);
  for (; !leg.finished && leg.index < leg.points.length; leg.index++) {
    const goal = routeGoal(leg, ship.flight.propulsion.accelNow(state.propellant), stopsAtEnd(ship), ship.flight.pilot, ship.flight.view(state));
    const { deltaV } = ship.flight.estimate(state, goal, ship.dt);
    const fuel = ship.flight.propulsion.burnFuel(ship.flight.propulsion.massOf(state.propellant), deltaV);
    let feasibility: eFuelFeasibility = eFuelFeasibility.Feasible;
    if (!(fuel <= state.propellant)) {
      feasibility = minimumDeltaV(goalFrame(state, goal)) > ship.flight.propulsion.deltaVLeft(state.propellant)
        ? eFuelFeasibility.InsufficientDeltaV : eFuelFeasibility.Unverified;
    }
    if (leg.index === route.index) budget.current = feasibility;
    if (feasibility !== eFuelFeasibility.Feasible) {
      budget.firstIssue = { index: leg.index, feasibility };
      break;
    }
    const arrive = goal.arrive ?? ZERO;
    state = {
      pos: goal.pos,
      vel: arrive,
      heading: length(arrive) > 0 ? angleOf(arrive) : state.heading,
      propellant: Math.max(0, state.propellant - fuel),
      angVel: 0,
    };
    leg.legAccel = null;
  }
  if (!budget.firstIssue) budget.remainingAtEnd = state.propellant;
  budgets.set(ship, { version: ship.version, index: route.index, dry, budget });
  return budget;
}

/** Project the flight into the telemetry shared by the plot and HUD. */
export function flightWorldView(ship: FlightState, budget = routeBudget(ship)): WorldView {
  const done = ship.route?.finished || atFinalStop(ship) || courseReached(ship);
  const noPropellant = ship.orderKind !== 'coast' && !hasFlightPropellant(ship.s);
  let status: eOrderStatus = eOrderStatus.Active;
  if (done) status = eOrderStatus.Done;
  else if (noPropellant && budget?.current !== eFuelFeasibility.Feasible) status = eOrderStatus.NoPropellant;
  else if (budget && budget.current !== eFuelFeasibility.Feasible) {
    status = budget.current === eFuelFeasibility.InsufficientDeltaV ? eOrderStatus.InsufficientDeltaV : eOrderStatus.Unverified;
  }
  let turning = ship.angVel !== 0;
  if (ship.flight instanceof VernierFlight) turning = ship.rcsTorque !== 0;
  let phase: WorldView['phase'] = 'coast';
  if (ship.thrust > 0 || ship.rcsTranslation > 0) phase = 'burn';
  else if (turning) phase = 'rotate';
  return {
    actualVernierThrust: ship.rcsVector && { ...ship.rcsVector },
    time: ship.timeTicks * SIM_DT,
    propellantCapacity: ship.blueprint.propellant.capacity_t,
    own: { ...ship.s, pos: { ...ship.s.pos }, vel: { ...ship.s.vel }, angVel: ship.angVel },
    throttle: ship.thrust,
    saturation: ship.saturation,
    phase,
    status,
  };
}
