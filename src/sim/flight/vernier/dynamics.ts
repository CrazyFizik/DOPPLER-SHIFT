import { FlightModel } from '../flightModel';
import { DEFAULT_INTEGRATION_METHOD } from '../../physics/integrator';
import { stepControlledVernier, type VernierCommand } from './actuator';
import { RCS_CHANNEL_SHARE, type VernierRatings, type VernierState, type VernierStep } from './physics';
import type { eIntegrationMethod } from '../../physics/enums';

export { allocateAcceleration, directionalAcceleration } from './actuator';
export type { VernierCommand } from './actuator';
export { RCS_CHANNEL_SHARE } from './physics';
export type { VernierRatings, VernierState, VernierStep } from './physics';

// Public model facades retain command-based step() for callers. Actuator control
// lives in actuator.ts; the independent raw-input propagation lives in physics.ts.

/** M7 isolates RCS allocation. The main drive and lateral jets can translate while a dedicated
 * channel turns the hull. All three draw from one tank. Mass and inertia stay at their wet ratings. */
export class ConstantMassVernier extends FlightModel<VernierState, VernierCommand> {
  readonly maxTurnRate: number;
  readonly exhaustVelocity: number;
  readonly rcsFullFlow: number;
  private readonly wetMass: number;
  private readonly wetInertia: number;

  constructor(readonly ratings: VernierRatings, readonly integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
    super();
    this.maxTurnRate = ratings.maxTurnRate;
    this.exhaustVelocity = ratings.exhaustVelocity;
    this.rcsFullFlow = ratings.rcsThrust / (1000 * ratings.rcsExhaustVelocity);
    this.wetMass = ratings.dryMass + ratings.propellantCapacity;
    this.wetInertia = ratings.dryInertia
      + ratings.propellantCapacity * ratings.propellantInertiaPerTonne;
  }

  massOf(_propellant: number): number {
    return this.wetMass;
  }

  inertiaOf(_propellant: number): number {
    return this.wetInertia;
  }

  angularAccelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return RCS_CHANNEL_SHARE * this.ratings.maxTorque / this.wetInertia;
  }

  accelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return Math.min(this.ratings.thrust / (1000 * this.wetMass), this.ratings.accelLimit ?? Infinity);
  }

  rcsAccelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return RCS_CHANNEL_SHARE * this.ratings.rcsThrust / (1000 * this.wetMass);
  }

  deltaVLeft(propellant: number): number {
    return this.exhaustVelocity * propellant / this.wetMass;
  }

  rcsDeltaVLeft(propellant: number): number {
    return this.ratings.rcsExhaustVelocity * propellant / this.wetMass;
  }

  burnFuel(initialMass: number, deltaV: number): number {
    return initialMass * deltaV / this.exhaustVelocity;
  }

  step(state: VernierState, command: VernierCommand, dt: number): VernierStep {
    return stepControlledVernier(this, state, command, dt, false);
  }
}

/** M8 is the game hull. Axial main thrust and translation jets share the requested acceleration,
 * while torque steers the nose. All channels spend propellant and change the next tick’s mass and inertia.
 * The allocator minimizes instantaneous translation flow at the current bearing. */
export class VariableMassVernier extends FlightModel<VernierState, VernierCommand> {
  readonly maxTurnRate: number;
  readonly exhaustVelocity: number;
  readonly rcsFullFlow: number;

  constructor(readonly ratings: VernierRatings, readonly integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
    super();
    this.maxTurnRate = ratings.maxTurnRate;
    this.exhaustVelocity = ratings.exhaustVelocity;
    this.rcsFullFlow = ratings.rcsThrust / (1000 * ratings.rcsExhaustVelocity);
  }

  massOf(propellant: number): number {
    return this.ratings.dryMass + propellant;
  }

  inertiaOf(propellant: number): number {
    return this.ratings.dryInertia + propellant * this.ratings.propellantInertiaPerTonne;
  }

  angularAccelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return RCS_CHANNEL_SHARE * this.ratings.maxTorque / this.inertiaOf(propellant);
  }

  accelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return Math.min(this.ratings.thrust / (1000 * this.massOf(propellant)), this.ratings.accelLimit ?? Infinity);
  }

  rcsAccelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return RCS_CHANNEL_SHARE * this.ratings.rcsThrust / (1000 * this.massOf(propellant));
  }

  deltaVLeft(propellant: number): number {
    return this.exhaustVelocity * Math.log1p(propellant / this.ratings.dryMass);
  }

  rcsDeltaVLeft(propellant: number): number {
    return this.ratings.rcsExhaustVelocity * Math.log1p(propellant / this.ratings.dryMass);
  }

  burnFuel(initialMass: number, deltaV: number): number {
    return -initialMass * Math.expm1(-deltaV / this.exhaustVelocity);
  }

  step(state: VernierState, command: VernierCommand, dt: number): VernierStep {
    return stepControlledVernier(this, state, command, dt, true);
  }
}

export type VernierModel = ConstantMassVernier | VariableMassVernier;
