import { dot, fromAngle, length, scale, sub, wrapAngle, type Vec2 } from '../../vec';
import { attitudeAlignsIn, attitudeCoastTicks, attitudeOnBearing, attitudeStep, type AttitudeLimits } from '../attitude';
import { roundingBound } from '../flightPilot';
import type { VernierModel } from './dynamics';
import { RCS_CHANNEL_SHARE, stepVernierPhysics, type VernierActuation, type VernierState, type VernierStep } from './physics';

/** Navigation demand. Only the actuator interprets desired acceleration and damping. */
export interface VernierCommand {
  accel: Vec2;
  /** Bearing prepared independently of the acceleration delivered on this tick. */
  targetHeading?: number;
  /** Whole ticks until the requested bearing is needed at a burn's entry. */
  pointingTicks?: number;
  /** Angular velocity of the future thrust direction, rad/s. */
  spin?: number;
  /** Whole unpowered translation ticks before ignition; accel names that future burn. */
  ticks?: number;
  /** Planned angular authority. M8 may throttle torque to retain an existing schedule. */
  angularAccelLimit?: number;
  dampRotation?: boolean;
}

interface AttitudeView { heading: number; angVel: number; angularAccel: number; turnRate: number }

export function vernierAttitudeLimits(view: AttitudeView): AttitudeLimits {
  return { accel: view.angularAccel, rate: view.turnRate, positionWeight: 1 };
}

/** SIE samples thrust at entry, before this tick's angular acceleration is applied. */
export function vernierAlignsAtEntry(view: AttitudeView, target: number, spin: number | undefined, wait: number, dt: number): boolean {
  const limits = vernierAttitudeLimits(view);
  if (wait === 0) {
    return attitudeOnBearing(view.heading, target, limits, dt)
      && (spin === undefined || Math.abs(view.angVel - spin) <= limits.accel * dt);
  }
  return attitudeAlignsIn(view.heading, view.angVel, target, spin, wait - 1, limits, dt);
}

export function vernierCoastTicks(view: AttitudeView, target: number, spin: number | undefined, dt: number): number {
  if (vernierAlignsAtEntry(view, target, spin, 0, dt)) {
    return 0;
  }
  return attitudeCoastTicks(view.heading, view.angVel, target, spin, vernierAttitudeLimits(view), dt) + 1;
}

/** Radial intersection with the sum of the main-engine segment and the RCS disk. */
export function directionalAcceleration(direction: Vec2, heading: number, mainAccel: number, rcsAccel: number): number {
  const magnitude = length(direction);
  if (magnitude === 0) {
    return 0;
  }
  const nose = fromAngle(heading);
  const forward = dot(direction, nose) / magnitude;
  if (forward <= 0 || mainAccel === 0) {
    return rcsAccel;
  }
  const lateral = Math.abs(direction.y * nose.x - direction.x * nose.y) / magnitude;
  if (rcsAccel === 0) {
    // Collinearity of the same bearing represented by two floating-point vectors.
    const requestedBearing = Math.atan2(direction.y, direction.x);
    if (wrapAngle(requestedBearing - heading) === 0 || lateral <= Number.EPSILON) {
      return mainAccel;
    }
    return 0;
  }
  if (mainAccel * lateral >= rcsAccel * forward) {
    return rcsAccel / lateral;
  }
  const offset = mainAccel * lateral;
  return mainAccel * forward + Math.sqrt(Math.max(0, (rcsAccel - offset) * (rcsAccel + offset)));
}

/** Select the feasible split with minimum instantaneous combined propellant flow. */
export function allocateAcceleration(request: Vec2, heading: number, mainAccel: number, rcsAccel: number,
  mainVe: number, rcsVe: number): { main: number; rcs: Vec2 } {
  const magnitude = length(request);
  if (magnitude === 0) {
    return { main: 0, rcs: { x: 0, y: 0 } };
  }
  const axis = fromAngle(heading);
  if (rcsAccel === 0) {
    // An axial-only drive can deliver the forward component of the request.
    return { main: Math.max(0, Math.min(mainAccel, dot(request, axis))), rcs: { x: 0, y: 0 } };
  }
  const limit = directionalAcceleration(request, heading, mainAccel, rcsAccel);
  const achieved = scale(request, Math.min(magnitude, limit) / magnitude);
  if (mainAccel === 0) {
    return { main: 0, rcs: achieved };
  }
  const forward = dot(achieved, axis);
  const lateral = Math.abs(achieved.y * axis.x - achieved.x * axis.y);
  const room = Math.sqrt(Math.max(0, (rcsAccel - lateral) * (rcsAccel + lateral)));
  const low = Math.max(0, forward - room);
  const high = Math.min(mainAccel, forward + room);
  let main = low;
  if (mainVe > rcsVe) {
    // Minimise aM/VeM + hypot(forward - aM, lateral)/VeR over the feasible interval.
    const optimum = forward - lateral * rcsVe / Math.sqrt((mainVe - rcsVe) * (mainVe + rcsVe));
    main = Math.max(low, Math.min(high, optimum));
  }
  main = Math.max(0, Math.min(mainAccel, main));
  return { main, rcs: sub(achieved, scale(axis, main)) };
}

function turnTo(state: VernierState, target: number | null, alpha: number, rate: number, dt: number) {
  // Two angular impulses can meet both the requested bearing and zero terminal spin.
  const turn = attitudeStep(state.heading, state.angVel, target, 0, { accel: alpha, rate, positionWeight: 1 }, dt, 1);
  const torque = Math.max(-1, Math.min(1, (turn.angVel - state.angVel) / (dt * alpha)));
  return { rate: turn.angVel, torque };
}

function commandedTurn(state: VernierState, command: VernierCommand, main: number, rcs: number, alpha: number, rate: number, dt: number) {
  const request = command.accel;
  if (rcs === 0 || alpha === 0) {
    return { rate: state.angVel, torque: 0 };
  }
  if (command.targetHeading !== undefined || command.pointingTicks !== undefined || command.ticks !== undefined) {
    let target = command.targetHeading;
    if (target === undefined) {
      target = Math.atan2(request.y, request.x);
    }
    let ticks = command.pointingTicks;
    if (ticks === undefined) {
      ticks = command.ticks ?? 0;
    }
    const plannedAlpha = Math.min(alpha, command.angularAccelLimit ?? alpha);
    const turn = attitudeStep(state.heading, state.angVel, target, command.spin,
      { accel: plannedAlpha, rate, positionWeight: 1 }, dt, Math.max(0, ticks - 1));
    // The scheduled alpha is a control bound, not a replacement for physical inertia.
    const torque = Math.max(-1, Math.min(1, (turn.angVel - state.angVel) / (dt * alpha)));
    return { rate: turn.angVel, torque };
  }
  // A zero slew-rate command still permits the live torque jets to arrest existing spin.
  if (length(request) === 0 && command.dampRotation && state.angVel !== 0) {
    return turnTo(state, null, alpha, rate, dt);
  }
  if (main === 0 || length(request) === 0) {
    return { rate: state.angVel, torque: 0 };
  }
  // As in Pioneer's independent attitude and translation loops, point the main drive
  // while the translational allocator follows the world-space command on the same tick.
  const target = Math.atan2(request.y, request.x);
  return turnTo(state, target, alpha, rate, dt);
}

/** Resolve the bounded main/RCS split, pointing torque and damping fuel reserve.
 * The physical kernel receives only the resulting forces and torque setting. */
export function resolveVernierActuation(model: VernierModel, state: VernierState, command: VernierCommand, dt: number): {
  actuation: VernierActuation; saturation: number;
} {
  const alpha = model.angularAccelNow(state.propellant);
  const mass = model.massOf(state.propellant);
  const mainCap = model.accelNow(state.propellant);
  const rcsCap = model.rcsAccelNow(state.propellant);
  let turn = commandedTurn(state, command, mainCap, rcsCap, alpha, model.maxTurnRate, dt);
  let request = command.accel;
  if (command.ticks !== undefined && command.ticks > 0) {
    request = { x: 0, y: 0 };
  }
  const split = allocateAcceleration(request, state.heading, mainCap, rcsCap,
    model.exhaustVelocity, model.ratings.rcsExhaustVelocity);
  // The share of the request beyond the allocator's own limit along its direction: the capsule
  // of main thrust and translation jets (the same radial limit `allocateAcceleration` applies).
  const requested = length(request);
  let saturation = 0;
  if (requested > 0 && state.propellant > 0) {
    const reach = directionalAcceleration(request, state.heading, mainCap, rcsCap);
    // The two lengths reach the same boundary through a norm, a normalized
    // projection (two products, sum and divide), and the circular cap
    // (offset, two factors, product, square root, axial product and sum).
    if (requested - reach > roundingBound(12) * requested) {
      saturation = 1 - reach / requested;
    }
  }
  // Convert entry-state acceleration to physical force in tonne km/s² (MN).
  // The physical kernel owns force-direction sampling and the displacement integral.
  const mainForce = split.main * mass;
  const jetForce = scale(split.rcs, mass);
  const mainFlow = split.main * mass / model.exhaustVelocity;
  const jetFlow = length(jetForce) / model.ratings.rcsExhaustVelocity;
  const translationFlow = mainFlow + jetFlow;
  const rotationBankFlow = RCS_CHANNEL_SHARE * model.rcsFullFlow;
  let translationFlowLimit = Infinity;
  if (command.dampRotation && rcsCap > 0 && alpha > 0 && (state.angVel !== 0 || turn.rate !== 0)) {
    // Stopping after this tick costs |ω_next| / α seconds at full rotation-bank flow.
    // Today's α is conservative on M8 because draining propellant lowers its inertia.
    const attitudeFuel = rotationBankFlow * (Math.abs(turn.torque) * dt + Math.abs(turn.rate) / alpha);
    if (translationFlow * dt + attitudeFuel > state.propellant) {
      turn = turnTo(state, null, alpha, model.maxTurnRate, dt);
      if (state.angVel !== 0) {
        const brakeFuel = rotationBankFlow * Math.abs(state.angVel) / alpha;
        translationFlowLimit = Math.max(0, (state.propellant - brakeFuel) / dt);
      }
    }
  }

  // Semi-implicit Euler samples entry mass, so force = m0 * requested a.
  // The only scaling below reserves real fuel for stopping rotation.
  let forceScale = 1;
  if (translationFlow > 0) {
    forceScale = Math.min(forceScale, translationFlowLimit / translationFlow);
  }
  return {
    actuation: { mainForce: mainForce * forceScale, rcsForce: scale(jetForce, forceScale), torqueFraction: turn.torque },
    saturation,
  };
}

/** Compose control with physics without correcting the resulting physical state. */
export function stepControlledVernier(model: VernierModel, state: VernierState, command: VernierCommand, dt: number, variableMass: boolean): VernierStep {
  const resolved = resolveVernierActuation(model, state, command, dt);
  const result = stepVernierPhysics(state, resolved.actuation, dt, {
    mass: model.massOf(state.propellant), inertia: model.inertiaOf(state.propellant),
    mainExhaustVelocity: model.exhaustVelocity, rcsExhaustVelocity: model.ratings.rcsExhaustVelocity,
    mainForceRating: model.ratings.thrust / 1000, rcsForceRating: model.ratings.rcsThrust / 1000,
    torqueRating: model.ratings.maxTorque, variableMass,
    propellantInertiaPerTonne: model.ratings.propellantInertiaPerTonne,
  }, model.integrationMethod);
  return { ...result, saturation: resolved.saturation };
}
