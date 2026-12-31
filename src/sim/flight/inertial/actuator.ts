import { angleOf, dot, fromAngle, length, type Vec2 } from '../../vec';
import { attitudeOnBearing, attitudeStep, type AttitudeLimits } from '../attitude';
import { impulseShortfall } from '../flightModel';
import { roundingBound } from '../flightPilot';
import type { InertialActuation, InertialPhysicsParameters, InertialState } from './physics';

export interface InertialCommand {
  /** Requested mean acceleration in the world frame, km/s². */
  accel: Vec2;
  /** Angular velocity of the requested thrust direction, rad/s. */
  spin?: number;
  /** Bearing to prepare at the next tick boundary, independently of this tick's thrust. */
  targetHeading?: number;
  /** Whole steps until targetHeading must be attained; independent of the main-drive coast request. */
  pointingTicks?: number;
  /** Whole ticks to slew with the main drive off before ignition. */
  ticks?: number;
  /** With no burn direction, ask the ideal angular servo to bring the spin to zero. */
  dampRotation?: boolean;
}

export interface InertialActuatorResult {
  actuation: InertialActuation;
  saturation: number;
}

export {
    entryAttitudeLimits as inertialAttitudeLimits,
    alignsAtEntry as inertialAlignsAtEntry,
    coastTicksToEntry as inertialCoastTicks,
} from '../attitude';

/** Resolve the high-level request into held nozzle flow and angular acceleration.
 * Scheduled SIE guidance prepares the next bearing while the current entry bearing supplies thrust.
 * The projection is the achievable component of a world-space request on the axial nozzle. */
export function resolveInertialActuation(
  state: InertialState, command: InertialCommand, dt: number,
  limits: AttitudeLimits, fullFlow: number, parameters: InertialPhysicsParameters,
): InertialActuatorResult {
  let angularAccel = 0;
  const requested = length(command.accel);
  const nose = fromAngle(state.heading);
  let acceleration = Math.max(0, dot(command.accel, nose));
  let saturation = 0;
  if (requested > 0 || command.targetHeading !== undefined) {
    const direction = command.targetHeading ?? angleOf(command.accel);
    const ticks = Math.max(0, (command.pointingTicks ?? command.ticks ?? 0) - 1);
    const turn = attitudeStep(state.heading, state.angVel, direction, command.spin, limits, dt, ticks);
    angularAccel = (turn.angVel - state.angVel) / dt;
    if (command.ticks !== undefined && command.ticks > 0) {
      acceleration = 0;
    } else if (requested > 0 && state.propellant > 0) {
      const residual = Math.hypot(command.accel.x - acceleration * nose.x, command.accel.y - acceleration * nose.y);
      if (!attitudeOnBearing(state.heading, angleOf(command.accel), limits, dt)
          && residual > roundingBound(8) * requested) {
        saturation = residual / requested;
      }
    }
  } else if (command.dampRotation) {
    const turn = attitudeStep(state.heading, state.angVel, null, undefined, limits, dt);
    angularAccel = (turn.angVel - state.angVel) / dt;
  }

  const fullTickFuel = fullFlow * dt;
  // SIE samples mass and force at entry: delta-v = Ve * flow * dt / m0.
  // Other integration methods are experimental; their pilots retain this SIE allocation law.
  const wantedFuel = parameters.mass * acceleration * dt / parameters.exhaustVelocity;
  const requestedFuel = Math.min(fullTickFuel, wantedFuel);
  if (state.propellant > 0 && wantedFuel > fullTickFuel) {
    saturation = Math.max(saturation, impulseShortfall(acceleration * dt, parameters.exhaustVelocity * fullTickFuel / parameters.mass));
  }
  return { actuation: { angularAccel, mainFlow: requestedFuel / dt }, saturation };
}
