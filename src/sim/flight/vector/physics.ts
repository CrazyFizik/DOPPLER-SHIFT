import { integrateMechanical, DEFAULT_INTEGRATION_METHOD } from '../../physics/integrator';
import { zeroSmallLinearVelocity } from '../../physics/rest';
import type { Vec2 } from '../../vec';
import type { MassLaw } from '../massLaws';
import type { eIntegrationMethod } from '../../physics/enums';

/** Position in km, velocity in km/s and propellant in tonnes. */
export interface VectorState {
  pos: Vec2;
  vel: Vec2;
  propellant: number;
}

export interface VectorActuation {
  /** Held world force, tonne km/s² (kN / 1000). */
  force: Vec2;
  /** Constant nozzle flow, tonnes/s. */
  fuelFlow: number;
}

/** Held force with mass sampled at the numerical stages. Fuel depletion is an exact
 * event boundary; the remaining time coasts. There are no navigation decisions here. */
export function stepVectorPhysics(state: VectorState, actuation: VectorActuation, dt: number, massLaw: MassLaw,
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
  const velocity = zeroSmallLinearVelocity(state.vel);
  let next = { q: [state.pos.x, state.pos.y], v: [velocity.x, velocity.y] };
  if (burnTime > 0) {
    function acceleration(time: number): number[] {
      const mass = massLaw.massOf(Math.max(0, state.propellant - actuation.fuelFlow * time));
      return [actuation.force.x / mass, actuation.force.y / mass];
    }
    const integrated = integrateMechanical(next, 0, burnTime,
      { acceleration, backwardAcceleration: acceleration }, method);
    next = { q: [...integrated.q], v: [...integrated.v] };
  }
  const coast = dt - burnTime;
  return {
    state: {
      pos: { x: next.q[0] + next.v[0] * coast, y: next.q[1] + next.v[1] * coast },
      vel: zeroSmallLinearVelocity({ x: next.v[0], y: next.v[1] }),
      propellant: state.propellant - used,
    },
    fuelUsed: used,
  };
}
