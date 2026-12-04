import { wrapAngle, type Vec2 } from '../../vec';
import { DEFAULT_INTEGRATION_METHOD, integrateMechanical, type MechanicalState } from '../../physics/integrator';
import { zeroSmallAngularVelocity, zeroSmallLinearVelocity } from '../../physics/rest';
import type { eIntegrationMethod } from '../../physics/enums';

export interface InertialState {
  pos: Vec2;
  vel: Vec2;
  /** Radians, counterclockwise from east. */
  heading: number;
  /** rad/s */
  angVel: number;
  /** Main-drive propellant, tonnes. */
  propellant: number;
}

/** Held physical inputs. Their authority limits are applied by the actuator. */
export interface InertialActuation {
  /** Main nozzle propellant flow, tonnes/s, nonnegative. */
  mainFlow: number;
  /** Constant angular acceleration, rad/s². M5/M6 use an uncharged torque servo. */
  angularAccel: number;
}

export interface InertialPhysicsStep {
  state: InertialState;
  usedFuel: number;
}

export interface InertialPhysicsParameters {
  /** Entry mass, tonnes. */
  mass: number;
  /** Main nozzle exhaust speed, km/s. */
  exhaustVelocity: number;
  /** M5 retains wet mass; M6 loses the expended main propellant. */
  variableMass: boolean;
}

/** Integrate low-level inputs without selecting a bearing, ignition policy or guidance target.
 * Each numerical stage observes its own body angle and mass. The main tank cuts only
 * translation; the ideal constant-angular-acceleration servo is uncharged on both hulls. */
export function stepInertialPhysics(
  state: InertialState, actuation: InertialActuation, dt: number, parameters: InertialPhysicsParameters,
  method: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD,
): InertialPhysicsStep {
  const requestedFuel = actuation.mainFlow * dt;
  const used = Math.min(state.propellant, requestedFuel);
  let burnTime = 0;
  if (used > 0) {
    burnTime = dt;
    if (requestedFuel > state.propellant) {
      burnTime = used / actuation.mainFlow;
    }
  }
  const velocity = zeroSmallLinearVelocity(state.vel);
  const angularVelocity = zeroSmallAngularVelocity(state.angVel);
  let mechanical: MechanicalState = {
    q: [state.pos.x, state.pos.y, state.heading], v: [velocity.x, velocity.y, angularVelocity],
  };
  function advance(duration: number, start: number, powered: boolean): void {
    if (duration === 0) {
      return;
    }
    let force = 0;
    if (powered) {
      force = actuation.mainFlow * parameters.exhaustVelocity;
    }
    function acceleration(time: number, heading: number): readonly number[] {
      let mass = parameters.mass;
      if (parameters.variableMass) {
        mass -= actuation.mainFlow * Math.min(time, burnTime);
      }
      return [force * Math.cos(heading) / mass, force * Math.sin(heading) / mass, actuation.angularAccel];
    }
    mechanical = integrateMechanical(mechanical, start, duration, {
      acceleration: (time, q) => acceleration(time, q[2]),
      backwardAcceleration: (time, q, v, step) => {
        const rate = v[2] + step * actuation.angularAccel;
        return acceleration(time, q[2] + step * rate);
      },
    }, method);
  }
  advance(burnTime, 0, true);
  advance(dt - burnTime, burnTime, false);
  return {
    state: {
      pos: { x: mechanical.q[0], y: mechanical.q[1] },
      vel: zeroSmallLinearVelocity({ x: mechanical.v[0], y: mechanical.v[1] }),
      heading: wrapAngle(mechanical.q[2]), angVel: zeroSmallAngularVelocity(mechanical.v[2]), propellant: state.propellant - used,
    },
    usedFuel: used,
  };
}
