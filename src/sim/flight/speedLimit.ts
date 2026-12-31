import { add, angleOf, dot, fromAngle, length, normalize, scale, sub, type Vec2 } from '../vec';
import { clampLength, coastArrivalTicks, deadbeat, endpointTolerances, onTrack, roundingBound, tolerances, velocityOnly, ZERO, type Goal } from './flightPilot';
import type { VectorCommand } from './flightModel';
import { brakingSpeed } from './rocketBrake';
import { zemArrivalTicks, zemProfile } from './vector/zem';

// Order speed limits. A navigation order fixes one limit for its whole route: sqrt(A R), the peak
// speed of a transfer that accelerates from rest and stops again inside R at the full-thrust
// acceleration A the ship had when the order was given. R is the view radius the order was plotted
// on, and never more than the cruise distance.
// The pilot always receives the real point. The governor limits the requested velocity
// change. At the limit the ship can steer, coast and prepare the braking burn.

/**
 * The size of Enceladus's space, km: the longest clear straight line inside its Hill sphere, 1,820 km,
 * rounded. Enceladus is the smallest theatre in the Solar System. Smaller bodies are ports inside a
 * larger one. Nothing else sets this number, so do not derive it again from weapons or sensors.
 *
 * Every ship's cruise speed is √(a·D): the peak speed of a transfer from rest to rest across D. A ship
 * at that speed can cross Enceladus's space from edge to edge and stop, and all hulls share one braking
 * distance, D/2. Check this scale against a straight S1 SARH pursuit of a ship running at 1 g
 * and the mutual horizon of two ships in low orbit of a large moon, from 1,430 km (Europa)
 * to 2,410 km (Ganymede). The number must
 * stay under about 3,000 km, where five legs of 2v would empty the tank of a Swift.
 */
export const CRUISE_DISTANCE_km = 1_800;

/** Heliocentric escape speed minus orbital speed at perihelion, km/s (vis-viva). */
export function solarEscapeExcess(sunMu_km3s2: number, semiMajorAxis_km: number, eccentricity: number): number {
  const perihelion = semiMajorAxis_km * (1 - eccentricity);
  const escape = Math.sqrt(2 * sunMu_km3s2 / perihelion);
  const orbital = Math.sqrt(sunMu_km3s2 * (2 / perihelion - 1 / semiMajorAxis_km));
  return escape - orbital;
}

/** Escape speed from a body's surface, km/s. */
export function escapeSpeed(mu_km3s2: number, radius_km: number): number {
  return Math.sqrt(2 * mu_km3s2 / radius_km);
}

/** Fastest speed that still lets a ship accelerate from rest and stop within `radius_km`, km/s. */
export function viewSpeedLimit(accel_kms2: number, radius_km: number): number {
  return Math.sqrt(Math.max(0, accel_kms2) * Math.max(0, radius_km));
}

/**
 * The gap over which a torpedo still catches a ship running straight away from it, km. Both start at
 * the same velocity, as a round does when it leaves its launcher. The round spends `impulse_kms` at
 * `torpedoAccel_kms2` and coasts; the ship holds `shipAccel_kms2`. The greatest gap closed is
 * U²/2 · (1/a − 1/A), reached at t = U/a. This is an upper bound for a straight burn.
 */
export function pursuitReach(impulse_kms: number, torpedoAccel_kms2: number, shipAccel_kms2: number): number {
  if (shipAccel_kms2 <= 0) return Infinity;
  return Math.max(0, impulse_kms ** 2 / 2 * (1 / shipAccel_kms2 - 1 / torpedoAccel_kms2));
}

/**
 * One order's limit, km/s: the view limit over the plot the order came from, or over `cruise_km` when
 * that is shorter or the order has no plot. An infinite `cruise_km` leaves an order without a plot unlimited.
 */
export function orderSpeedLimit(accel_kms2: number, viewRadius_km: number | undefined, cruise_km: number): number {
  const radius = Math.min(viewRadius_km ?? Infinity, cruise_km);
  return Number.isFinite(radius) ? viewSpeedLimit(accel_kms2, radius) : Infinity;
}

/** One step of a speed-limited leg. A coast can also prepare the next burn. */
export interface CruiseLeg {
  index: number;
  limit: number;
  active: boolean;
  /** A late turn missed the point. Capture the outbound line without going back. */
  rejoining?: boolean;
  /** Remaining ticks to the waypoint, in the exit burn, in the initial slew and in the entry burn. */
  turn?: { left: number; burn: number; slew: number; entry: number };
  command?: VectorCommand & { heading?: number; targetHeading?: number; spin?: number; dampRotation: boolean };
}

export interface CruiseShip {
  pos: Vec2;
  vel: Vec2;
  /** Main-drive full-thrust acceleration now, km/s². */
  accel: number;
  /** Seconds the nose needs to point along a direction before a burn. */
  alignment(direction: Vec2): number;
  /** Seconds of a half-turn from rest to rest: one flip of the main engine. */
  halfTurn: number;
  dt: number;
  scheduled: boolean;
  /** Can correct transverse error without first pointing the main engine. */
  canTrim: boolean;
}

function pointVelocity(goal: Goal): Vec2 {
  return goal.vel ?? { x: 0, y: 0 };
}

/** The arrival velocity relative to the point, scaled down to the limit. */
export function limitArrival(goal: Goal, limit: number): Goal {
  if (!goal.arrive || !Number.isFinite(limit) || !(limit > 0)) return goal;
  const relative = sub(goal.arrive, pointVelocity(goal));
  const speed = length(relative);
  if (speed <= limit) return goal;
  return { ...goal, arrive: add(pointVelocity(goal), scale(relative, limit / speed)) };
}

/** Distance the ship covers while it turns and changes its velocity from `from` to `to` along `dir`. */
function changeDistance(ship: CruiseShip, change: Vec2, to: Vec2, dir: Vec2): number {
  const dv = length(change);
  const along = Math.max(0, dot(ship.vel, dir));
  const turn = ship.alignment(change);
  if (!Number.isFinite(turn) || !(ship.accel > 0)) return Infinity;
  const exit = Math.max(0, dot(to, dir));
  // One flip in reserve, whatever the nose does now: it keeps a scheduled pilot's late flip and
  // rounded burns from turning a tight handover into an overshoot.
  return along * (turn + ship.halfTurn) + (dv / ship.accel) * (along + exit) / 2;
}

/** Positive intersection of the burn ray with the speed circle. The conjugate
 * form avoids cancellation when a prograde impulse nearly reaches the limit. */
function impulseRoom(velocity: Vec2, axis: Vec2, speed: number, limit: number): number
{
    const along = dot(velocity, axis);
    const room = (limit - speed) * (limit + speed);
    const root = Math.sqrt(along * along + room);
    return along > 0 ? room / (root + along) : root - along;
}

/** Use the same entry-speed decision for both command selection and
 * clipping. A rounded cap sample must not switch a lateral trim into a
 * near-zero pulse on the free pilot's unrelated burn axis. */
function atCruiseLimit(speed: number, limit: number): boolean
{
    return speed >= limit * (1 - roundingBound(12));
}

/**
 * Bound the requested next velocity, never the physical state. A ship already faster
 * than a new order may decelerate or steer but cannot ask for a further speed increase.
 * The actuator still owns pointing, saturation, mass loss and the impulse it can deliver.
 */
export function limitCommand<T extends VectorCommand & { ticks?: number; targetHeading?: number }>(
    command: T, velocity: Vec2, dt: number, control?: CruiseLeg | null, axialHeading?: number): T
{
    if (!control || (command.ticks ?? 0) > 0) return command;
    const speed = length(velocity);
    const limit = Math.max(control.limit, speed);
    if (axialHeading !== undefined)
    {
        // The nozzle delivers only the projection on the entry nose.
        const nose = fromAngle(axialHeading);
        const impulse = impulseRoom(velocity, nose, speed, limit);
        if (dot(command.accel, nose) * dt <= impulse) return command;
        const targetHeading = command.targetHeading ?? angleOf(command.accel);
        return { ...command, targetHeading, accel: scale(nose, impulse / dt) };
    }
    const requested = add(velocity, scale(command.accel, dt));
    const allowed = clampLength(requested, limit);
    if (allowed === requested) return command;
    if (!control.active && !atCruiseLimit(speed, limit))
    {
        // Shorten the last free burn on its own bearing. Projecting the new
        // velocity instead can turn a main-engine pulse into a sideways RCS
        // request and start slewing the nose away from the scheduled burn.
        const axis = normalize(command.accel);
        return { ...command, accel: scale(axis, impulseRoom(velocity, axis, speed, limit) / dt) };
    }
    const impulse = sub(allowed, velocity);
    const accel = length(impulse) <= roundingBound(12) * speed ? ZERO : scale(impulse, 1 / dt);
    return { ...command, accel };
}

/** Fly the exit profile from the measured state. A short approach may have
 * reached the speed limit with no room for a separate coast. */
function waypointBurn(ship: CruiseShip, offset: Vec2, goal: Goal, direct: CruiseLeg, plan?: CruiseLeg['turn']): CruiseLeg
{
    const { dt, vel, accel } = ship;
    const exit = goal.arrive ?? ZERO;
    const frame = { r: sub(offset, scale(sub(exit, vel), dt / 2)), w: vel, u: exit };
    const fastest = Math.max(direct.limit, length(vel));
    let ticks = plan?.left ?? zemArrivalTicks(frame, Math.ceil(length(offset) / (fastest * dt)), dt, accel);
    if (!Number.isFinite(ticks) || ticks <= 0) return direct;

    // The norm along an affine profile is convex. Only a thrust shortfall at
    // either end can require a later arrival after pointing or saturation.
    // A long coast can accumulate small position roundoff. A correction
    // proportional to 1/dt² can saturate the jets on the last two ticks.
    // Prefer the uniform burn if it already lands within half tolerance.
    const steady = velocityOnly(ship, goal, frame, ticks, dt, false);
    let profile = steady ? { first: steady, last: steady } : zemProfile(frame, ticks, dt);
    const rounding = roundingBound(10) * (accel + (length(vel) + length(exit)) / dt);
    if (ticks > 1 && Math.max(length(profile.first), length(profile.last)) > accel + rounding)
    {
        ticks = zemArrivalTicks(frame, ticks + 1, dt, accel);
        if (!Number.isFinite(ticks)) return direct;
        profile = zemProfile(frame, ticks, dt);
    }
    return { ...direct, active: true, turn: { left: ticks - 1, burn: ticks, slew: 0, entry: 0 },
        command: { accel: ticks === 1 ? deadbeat(frame, 1, dt) : profile.first, dampRotation: true } };
}

/** Size two constant burns with a coast between them. A dark slew of S
 * ticks and N entry kicks at constant acceleration put S+(N-1)/2 ticks
 * of the entry velocity into the displacement. M exit kicks contribute
 * (M+1)/2 ticks of exit velocity. The balance belongs to cruise.
 *
 * Start with the direct cruise bearing, then reserve the actual impulse
 * and pointing time needed for the corrected bearing. Each retry grows
 * at least one integer reservation. The speed limit bounds both impulses
 * by the sum of the corresponding endpoint speed and the limit. */
function planTurn(ship: CruiseShip, offset: Vec2, exit: Vec2, limit: number): CruiseLeg['turn']
{
    const { vel, dt, accel, halfTurn } = ship;
    const impulse = accel * dt;
    const flip = Math.ceil(halfTurn / dt);
    const displacement = scale(offset, 1 / dt);
    let cruise = scale(normalize(offset), limit);
    let slew = 0;
    let entry = 1;
    let burn = 2;
    for (;;)
    {
        const change = sub(cruise, vel);
        const wait = length(change) > 0 ? Math.ceil(ship.alignment(change) / dt) : 0;
        slew = Math.max(slew, wait);
        entry = Math.max(entry, Math.ceil(length(change) / impulse));
        burn = Math.max(burn, Math.ceil(length(sub(exit, cruise)) / impulse));
        const first = slew + (entry - 1) / 2;
        const last = (burn + 1) / 2;
        const remaining = sub(sub(displacement, scale(vel, first)), scale(exit, last));
        if (dot(remaining, offset) <= 0) return undefined;
        const earliest = Math.ceil(length(remaining) / limit + first + last);
        const left = Math.max(earliest, slew + entry + flip + burn);
        if (!Number.isSafeInteger(left)) return undefined;
        cruise = scale(remaining, 1 / (left - first - last));
        const start = sub(cruise, vel);
        if (Math.ceil(length(start) / impulse) <= entry &&
            Math.ceil(length(sub(exit, cruise)) / impulse) <= burn &&
            (length(start) === 0 || Math.ceil(ship.alignment(start) / dt) <= slew))
        {
            return { left, burn, slew, entry };
        }
    }
}

/** Reserve the two slews once. Track the remaining displacement from
 * measurements, then point for the exit throughout the coast. The exit
 * profile corrects the actual residual, including actuator saturation. */
function waypointTurn(ship: CruiseShip, offset: Vec2, goal: Goal, direct: CruiseLeg,
    previous: CruiseLeg | null, atLimit: boolean): CruiseLeg
{
    const { dt, vel, accel } = ship;
    const exit = goal.arrive ?? ZERO;
    const sameLeg = previous?.index === direct.index;
    // At the speed ceiling a drift that meets both endpoint conditions
    // is already a transfer. A vanishing velocity difference has no
    // bearing to prepare. Verify the coast again on each observation.
    if (atLimit)
    {
        const coast = coastArrivalTicks(ship, goal, dt);
        if (coast !== null && coast > 0)
        {
            return { ...direct, active: true, turn: { left: coast - 1, burn: 0, slew: 0, entry: 0 },
                command: { accel: ZERO, dampRotation: true } };
        }
    }
    // A lost ballistic passage has no reserved correction phase.
    let plan = sameLeg && previous.turn?.burn ? previous.turn : undefined;
    if (plan && plan.entry === 0 && plan.left > plan.burn)
    {
        // An impulse on the coast can invalidate both the bearing and the
        // ignition point. Reacquire while there is still room to steer.
        const last = (plan.burn + 1) / 2;
        const drift = add(scale(vel, (plan.left - last) * dt), scale(exit, last * dt));
        if (!onTrack(length(sub(offset, drift)), 0, tolerances(ship, goal, dt)))
        {
            plan = planTurn(ship, offset, exit, direct.limit) ?? plan;
        }
    }
    if (!plan)
    {
        // A straight transfer without slew can reach V² = A D + (v²+u²)/2.
        // Leave shorter legs with their own pilot unless the limit actually binds.
        if (!atLimit && (sameLeg || 2 * accel * length(offset) + dot(vel, vel) + dot(exit, exit) < 2 * direct.limit ** 2))
        {
            return direct;
        }
        plan = planTurn(ship, offset, exit, direct.limit);
        if (!plan) return atLimit && ship.canTrim ? waypointBurn(ship, offset, goal, direct) : direct;
    }
    const { left, burn, slew, entry } = plan;
    if (left <= burn) return waypointBurn(ship, offset, goal, direct, plan);
    const first = slew + Math.max(0, entry - 1) / 2;
    const last = (burn + 1) / 2;
    const remaining = sub(sub(scale(offset, 1 / dt), scale(vel, first)), scale(exit, last));
    const cruise = scale(remaining, 1 / (left - first - last));
    const change = sub(cruise, vel);
    const heading = angleOf(entry > 0 ? change : sub(exit, vel));
    const demand = slew > 0 || entry === 0 ? ZERO : scale(change, 1 / (dt * entry));
    const turn = { left: left - 1, burn, slew: Math.max(0, slew - 1), entry: slew > 0 ? entry : Math.max(0, entry - 1) };
    return { ...direct, active: true, turn,
        command: { accel: demand, heading, targetHeading: heading, spin: 0, dampRotation: true } };
}

/** A clipped acceleration burn invalidates the free transfer's switch time.
 * Once on the stopping line, point retrograde throughout the coast and
 * price the remaining kick-drift distance from the measured speed. */
function cruiseStop(ship: CruiseShip, offset: Vec2, speed: number, direct: CruiseLeg,
    tolerance: ReturnType<typeof tolerances>): CruiseLeg
{
    const { accel, dt, vel } = ship;
    const axis = scale(vel, 1 / speed);
    const distance = dot(offset, axis);
    if (length(offset) <= tolerance.pos && speed <= tolerance.vel) return direct;
    const miss = length(sub(offset, scale(axis, distance)));
    const reverse = scale(vel, -1);
    const turn = ship.alignment(reverse);

    // After braking across the approach line a jet can start a new leg at
    // just one tick of translation speed. At the last braking impulse
    // release control if the new line has room for a fresh transfer.
    if (speed <= accel * dt && speed < direct.limit - tolerance.vel)
    {
        const restart = ship.alignment(vel) + dt + ship.halfTurn;
        if (distance > speed * (restart + speed / (2 * accel))) return direct;
    }

    // Re-evaluate the time to point retrograde after each steering tick.
    // When one more correction would spend the remaining brake window,
    // arrest the closing velocity first and leave the residual to the pilot.
    if (distance > 0 && !onTrack(miss, 0, tolerance))
    {
        const correction = sub(scale(normalize(offset), direct.limit), vel);
        // Near the chart origin positional precision can be much finer
        // than a useful change of bearing over a long remaining coast.
        const impulse = length(correction);
        const delay = turn + dt + impulse / accel;
        // During steering the old velocity projection can be short even
        // when the marker is far away abeam. Bound the path by the higher
        // speed throughout the correction. Brake on the projected line.
        const peak = Math.max(speed, direct.limit);
        if (!onTrack(0, impulse, tolerance) && length(offset) > peak * (delay + peak / (2 * accel)))
        {
            const demand = clampLength(scale(correction, 1 / dt), accel);
            return { ...direct, active: true, command: { accel: demand, dampRotation: true } };
        }
    }

    const next = Math.min(speed, direct.limit, brakingSpeed(distance, accel, dt));
    // A projected impulse while yawing can deflect an axial ship off
    // its braking line. Translation jets can hold the line during yaw.
    const wait = !ship.canTrim && turn > 0;
    const demand = wait ? ZERO : scale(axis, Math.max(-accel, (next - speed) / dt));
    const heading = angleOf(reverse);
    return { ...direct, active: true, command: { accel: demand, heading, targetHeading: heading, spin: 0, dampRotation: true } };
}

/** Run the free transfer up to VMAX. Use the measured state for the capped
 * approach, including transfers with no whole coast tick before the turn. */
export function cruiseControl(ship: CruiseShip, goal: Goal, index: number, limit: number, previous: CruiseLeg | null): CruiseLeg
{
    const direct = { index, limit, active: false };
    const speed = length(ship.vel);
    const offset = sub(goal.pos, ship.pos);
    const exit = goal.arrive ?? ZERO;
    const scheduledVia = goal.via && ship.scheduled && length(exit) > 0 && ship.accel > 0 && Number.isFinite(ship.halfTurn);
    // A scheduled handover can meet the previous VIA just below VMAX within
    // its velocity tolerance. Keep the hard command limit independent of it.
    const tolerance = tolerances(ship, goal, ship.dt);
    const handover = ship.scheduled && previous && previous.index !== index;
    const atLimit = handover ? speed >= limit - tolerance.vel : atCruiseLimit(speed, limit);
    if (scheduledVia) return waypointTurn(ship, offset, goal, direct, previous, atLimit);
    const keep = !goal.via && length(exit) > 0;
    const rejoining = keep && dot(offset, exit) <= 0 && dot(ship.vel, exit) > 0;
    if (!rejoining && !atLimit && !(previous?.active && previous.index === index)) return direct;
    const direction = normalize(offset);
    // A loss of thrust can put the stop behind us before we are at rest.
    // Finish braking on that line before handing the return to the pilot.
    const stopping = length(exit) === 0 && speed > 0;
    const braking = stopping && previous?.index === index && previous.active;
    if (!rejoining && dot(direction, ship.vel) <= 0 && speed <= limit && !braking) return direct;
    if (stopping && ship.accel > 0 && Number.isFinite(ship.halfTurn))
    {
        return cruiseStop(ship, offset, speed, direct, endpointTolerances(goal, ship.accel, ship.dt));
    }
    const change = sub(exit, ship.vel);
    const prepareBurn = !keep && length(change) > tolerance.vel;
    const lead = prepareBurn ? changeDistance(ship, change, exit, direction) : 0;
    if (!keep && length(offset) <= lead + speed * ship.dt) return direct;

    let desired = scale(direction, limit);
    if (rejoining)
    {
        // A late turn may leave less room than the transverse braking distance.
        // Bound the intercept speed and capture the outbound line on a wide miss.
        const axis = normalize(exit);
        const side = { x: -axis.y, y: axis.x };
        const error = dot(offset, side);
        // Split the available acceleration between steering and braking.
        const brake = ship.accel / 2;
        const reserve = brake * ship.dt;
        const lateral = Math.sqrt(reserve * reserve + 2 * brake * Math.abs(error)) - reserve;
        const forward = Math.min(limit, dot(ship.vel, axis));
        desired = clampLength(add(scale(axis, forward), scale(side, Math.sign(error) * lateral)), limit);
    }
    const correction = sub(desired, ship.vel);
    const accel = !rejoining && length(correction) <= tolerance.vel ? ZERO
        : clampLength(scale(correction, 1 / ship.dt), ship.accel);
    const prepare = accel === ZERO && prepareBurn ? angleOf(change) : undefined;
    // On a passage the next burn bearing must be held until handover. Merely
    // hitting that angle can leave too much spin to stop on the next kick.
    const spin = goal.via ? 0 : undefined;
    return { index, limit, active: true, rejoining, command: { accel, heading: prepare, targetHeading: prepare, spin, dampRotation: true } };
}
