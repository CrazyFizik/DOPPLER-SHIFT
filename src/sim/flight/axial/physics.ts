import { integrateMechanical, DEFAULT_INTEGRATION_METHOD } from '../../physics/integrator';
import { zeroSmallLinearVelocity } from '../../physics/rest';
import { wrapAngle, type Vec2 } from '../../vec';
import type { MassLaw } from '../massLaws';
import type { eIntegrationMethod } from '../../physics/enums';

/** km, km/s, radians and tonnes. M3/M4 use a kinematic drive rather than torque dynamics. */
export interface AxialState {
  pos: Vec2;
  vel: Vec2;
  heading: number;
  propellant: number;
}

export interface AxialActuation {
  /** Executed angular displacement, radians, at a constant bounded rate during this tick. */
  turn: number;
  /** Held body-axis force, tonne km/s² (kN / 1000). */
  mainForce: number;
  /** Constant main-nozzle flow, tonnes/s. Turns are uncharged on M3/M4. */
  fuelFlow: number;
}

/** Integrate the supplied kinematic motion and body-axis force at each numerical stage.
 * SIE samples the entry bearing; BE samples the exit bearing. Depletion splits the burn
 * from the coast, while the uncharged kinematic rotation continues through the full tick. */
export function stepAxialPhysics(state: AxialState, actuation: AxialActuation, dt: number, massLaw: MassLaw,
  method: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
  const requestedFuel = actuation.fuelFlow * dt;
  const used = Math.min(state.propellant, requestedFuel);
  let burnTime = 0;
  if (used > 0) {
    burnTime = dt;
    if (requestedFuel > state.propellant) {
      burnTime = used / actuation.fuelFlow;
    }
  }
  const rate = actuation.turn / dt;
  const velocity = zeroSmallLinearVelocity(state.vel);
  let next = { q: [state.pos.x, state.pos.y, state.heading], v: [velocity.x, velocity.y, rate] };
  if (burnTime > 0) {
    function acceleration(time: number, q: readonly number[]): number[] {
      const mass = massLaw.massOf(Math.max(0, state.propellant - actuation.fuelFlow * time));
      const magnitude = actuation.mainForce / mass;
      return [Math.cos(q[2]) * magnitude, Math.sin(q[2]) * magnitude, 0];
    }
    const integrated = integrateMechanical(next, 0, burnTime, {
      acceleration,
      backwardAcceleration: (end, q, v, h) => acceleration(end, [q[0], q[1], q[2] + h * v[2]]),
    }, method);
    next = { q: [...integrated.q], v: [...integrated.v] };
  }
  const coast = dt - burnTime;
  let heading = state.heading;
  if (actuation.turn !== 0) {
    heading = wrapAngle(state.heading + actuation.turn);
  }
  return {
    state: {
      pos: { x: next.q[0] + next.v[0] * coast, y: next.q[1] + next.v[1] * coast },
      vel: zeroSmallLinearVelocity({ x: next.v[0], y: next.v[1] }),
      heading,
      propellant: state.propellant - used,
    },
    fuelUsed: used,
  };
}
