import { fromAngle, length, scale, wrapAngle, type Vec2 } from '../../vec';
import { DEFAULT_INTEGRATION_METHOD, integrateMechanical, type MechanicalState } from '../../physics/integrator';
import { zeroSmallAngularVelocity, zeroSmallLinearVelocity } from '../../physics/rest';
import type { FlightStep } from '../flightModel';
import type { FuelUsed } from '../hull';
import type { eIntegrationMethod } from '../../physics/enums';

export interface VernierState {
  pos: Vec2;
  vel: Vec2;
  heading: number;
  angVel: number;
  /** Propellant shared by all three channels, tonnes. */
  propellant: number;
}

export interface VernierRatings {
  /** Rated forces in kN, exhaust velocities in km/s, masses in tonnes. */
  thrust: number;
  exhaustVelocity: number;
  dryMass: number;
  propellantCapacity: number;
  rcsThrust: number;
  rcsExhaustVelocity: number;
  /** kg m² and kg m² per tonne, respectively. */
  dryInertia: number;
  propellantInertiaPerTonne: number;
  /** N m, whole installed rotation rating before the bank split. */
  maxTorque: number;
  maxTurnRate: number;
  /** km/s². Commanded ceiling on main-drive acceleration; the drive's capability stays in `thrust`. */
  accelLimit?: number;
}

/** Equal installed RCS halves serve translation and rotation. */
export const RCS_CHANNEL_SHARE = 1 / 2;

/** Held actuator inputs. Force uses MN = tonne km/s²; torque fraction uses
 * the dedicated rotation bank. Inputs must already respect installed ratings.
 * No navigation target, desired acceleration or terminal state enters physics. */
export interface VernierActuation {
  mainForce: number;
  rcsForce: Vec2;
  torqueFraction: number;
}

/** Physical data at the tick's start; the mass law determines its change during a burn. */
export interface VernierPhysicsParameters {
  mass: number;
  inertia: number;
  mainExhaustVelocity: number;
  rcsExhaustVelocity: number;
  /** MN, before the equal RCS bank split. */
  mainForceRating: number;
  rcsForceRating: number;
  /** N m, before the equal RCS bank split. */
  torqueRating: number;
  /** M7 holds wet mass; M8 loses the expelled mass during the powered interval. */
  variableMass: boolean;
  /** Change in inertia per expelled tonne; required by the variable-mass hull. */
  propellantInertiaPerTonne: number;
}

export interface VernierStep extends FlightStep<VernierState> {
  rcsTranslation: number;
  rcsTorque: number;
  rcsVector: Vec2;
  fuelUsed: FuelUsed;
}

/**
 * Propagate M7/M8 from physical actuator inputs, independently of the pilot.
 * A common constant flow funds all channels until the tank is exhausted;
 * afterwards translation and rotation coast. Each numerical stage samples
 * the actual body bearing, mass and inertia. Expelled material carries its
 * share of spin, hence I(t) omega' = applied torque (no extra -I' omega term).
 * The model owns these equations; the numerical engine only advances q/v.
 */
export function stepVernierPhysics(
  state: VernierState, input: VernierActuation, dt: number, parameters: VernierPhysicsParameters,
  method: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD,
): VernierStep {
  const mainFlow = input.mainForce / parameters.mainExhaustVelocity;
  const jetFlow = length(input.rcsForce) / parameters.rcsExhaustVelocity;
  const rcsFullFlow = parameters.rcsForceRating / parameters.rcsExhaustVelocity;
  const torqueFlow = Math.abs(input.torqueFraction) * RCS_CHANNEL_SHARE * rcsFullFlow;
  const totalFlow = mainFlow + jetFlow + torqueFlow;
  const used = Math.min(state.propellant, totalFlow * dt);
  let burnTime = dt;
  if (totalFlow * dt > state.propellant) {
    burnTime = used / totalFlow;
  }

  const velocity = zeroSmallLinearVelocity(state.vel);
  const angularVelocity = zeroSmallAngularVelocity(state.angVel);
  let integrated: MechanicalState = { q: [state.pos.x, state.pos.y, state.heading], v: [velocity.x, velocity.y, angularVelocity] };
  const torque = RCS_CHANNEL_SHARE * parameters.torqueRating * input.torqueFraction;
  function inertiaAt(time: number): number {
    if (parameters.variableMass) {
      return parameters.inertia - totalFlow * time * parameters.propellantInertiaPerTonne;
    }
    return parameters.inertia;
  }
  function acceleration(time: number, coordinates: readonly number[]): number[] {
    let mass = parameters.mass;
    if (parameters.variableMass) {
      mass -= totalFlow * time;
    }
    const main = fromAngle(coordinates[2], input.mainForce);
    return [(main.x + input.rcsForce.x) / mass, (main.y + input.rcsForce.y) / mass, torque / inertiaAt(time)];
  }
  if (used > 0) {
    integrated = integrateMechanical(integrated, 0, burnTime, {
      acceleration,
      // The endpoint equations are triangular: fuel -> inertia -> spin ->
      // bearing -> world force. This is an exact implicit solve, not iteration.
      backwardAcceleration(time, coordinates, velocities, step) {
        const angular = torque / inertiaAt(time);
        const bearing = coordinates[2] + step * (velocities[2] + step * angular);
        return acceleration(time, [coordinates[0], coordinates[1], bearing]);
      },
    }, method);
  }
  let coastTime = dt - burnTime;
  if (used === 0) {
    coastTime = dt;
  }
  if (coastTime > 0) {
    const coast = () => [0, 0, 0];
    integrated = integrateMechanical(integrated, burnTime, coastTime,
      { acceleration: coast, backwardAcceleration: coast }, method);
  }
  const pos = { x: integrated.q[0], y: integrated.q[1] };
  const vel = zeroSmallLinearVelocity({ x: integrated.v[0], y: integrated.v[1] });
  const heading = wrapAngle(integrated.q[2]);
  const angVel = zeroSmallAngularVelocity(integrated.v[2]);

  const fuelUsed = {
    main: mainFlow * burnTime,
    rcsTranslation: jetFlow * burnTime,
    rcsRotation: torqueFlow * burnTime,
  };
  let throttle = 0;
  if (parameters.mainForceRating > 0) {
    throttle = fuelUsed.main / dt * parameters.mainExhaustVelocity / parameters.mainForceRating;
  }
  let rcsTranslation = 0;
  let rcsVector = { x: 0, y: 0 };
  if (rcsFullFlow > 0) {
    rcsTranslation = fuelUsed.rcsTranslation / (dt * rcsFullFlow);
    rcsVector = scale(input.rcsForce, burnTime / (dt * parameters.rcsForceRating));
  }
  return {
    state: { pos, vel, heading, angVel, propellant: state.propellant - used },
    throttle, rcsTranslation, rcsVector,
    rcsTorque: RCS_CHANNEL_SHARE * input.torqueFraction * burnTime / dt,
    fuelUsed,
  };
}
