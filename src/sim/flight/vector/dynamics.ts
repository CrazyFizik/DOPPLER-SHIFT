import { DEFAULT_INTEGRATION_METHOD } from '../../physics/integrator';
/** Compatibility model facades: existing desired-motion callers compose an actuator
 * allocation with the independent low-level physics kernel. */
import { FlightModel, type FlightStep, type VectorCommand } from '../flightModel';
import { ConstantMassLaw, RocketMassLaw, type MassLaw } from '../massLaws';
import { allocateVectorActuation } from './actuator';
import { stepVectorPhysics, type VectorState } from './physics';
import type { eIntegrationMethod } from '../../physics/enums';

export type { VectorCommand } from '../flightModel';
export type { VectorState } from './physics';

interface DriveRatings {
  /** kN */
  thrust: number;
  /** km/s */
  exhaustVelocity: number;
  /** km/s². Commanded ceiling on main-drive acceleration; the drive's capability stays in `thrust`. */
  accelLimit?: number;
}

/** M1 isolates translational guidance. It can apply any vector inside a circular thrust bound.
 * Constant wet mass gives Δv = Ve·Δfuel/m. The tank still limits the total impulse. */
export class ConstantMassPoint extends FlightModel<VectorState, VectorCommand> {
  readonly thrust: number;
  readonly exhaustVelocity: number;
  private readonly massLaw: ConstantMassLaw;

  constructor(readonly ratings: DriveRatings & { mass: number }, readonly integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
    super();
    this.thrust = ratings.thrust;
    this.exhaustVelocity = ratings.exhaustVelocity;
    this.massLaw = new ConstantMassLaw(ratings.mass, ratings.exhaustVelocity);
  }

  massOf(propellant: number): number {
    return this.massLaw.massOf(propellant);
  }

  accelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return Math.min(this.thrust / this.massOf(propellant) / 1000, this.ratings.accelLimit ?? Infinity);
  }

  deltaVLeft(propellant: number): number {
    return this.massLaw.deltaVLeft(propellant);
  }

  burnFuel(initialMass: number, deltaV: number): number {
    return this.massLaw.burnFuel(initialMass, deltaV);
  }

  step(state: VectorState, command: VectorCommand, dt: number): FlightStep<VectorState> {
    const fullFlow = this.thrust / this.exhaustVelocity / 1000;
    // The acceleration ceiling caps the flow at the entry mass.
    const flowLimit = Math.min(fullFlow, (this.ratings.accelLimit ?? Infinity) * this.massOf(state.propellant) / this.exhaustVelocity);
    return stepVector(this.massLaw, fullFlow, flowLimit, state, command, dt, this.exhaustVelocity, this.integrationMethod);
  }
}

/** M2 adds rocket mass loss to the same vector actuator. Full flow raises available acceleration
 * as the tank empties. The integrated burn and subsequent coast also cover a partly dry tick. */
export class VariableMassPoint extends FlightModel<VectorState, VectorCommand> {
  readonly thrust: number;
  readonly exhaustVelocity: number;
  private readonly massLaw: RocketMassLaw;

  constructor(readonly ratings: DriveRatings & { dryMass: number }, readonly integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
    super();
    this.thrust = ratings.thrust;
    this.exhaustVelocity = ratings.exhaustVelocity;
    this.massLaw = new RocketMassLaw(ratings.dryMass, ratings.exhaustVelocity);
  }

  massOf(propellant: number): number {
    return this.massLaw.massOf(propellant);
  }

  accelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return Math.min(this.thrust / this.massOf(propellant) / 1000, this.ratings.accelLimit ?? Infinity);
  }

  deltaVLeft(propellant: number): number {
    return this.massLaw.deltaVLeft(propellant);
  }

  burnFuel(initialMass: number, deltaV: number): number {
    return this.massLaw.burnFuel(initialMass, deltaV);
  }

  step(state: VectorState, command: VectorCommand, dt: number): FlightStep<VectorState> {
    const fullFlow = this.thrust / this.exhaustVelocity / 1000;
    // The acceleration ceiling caps the flow at the entry mass.
    const flowLimit = Math.min(fullFlow, (this.ratings.accelLimit ?? Infinity) * this.massOf(state.propellant) / this.exhaustVelocity);
    return stepVector(this.massLaw, fullFlow, flowLimit, state, command, dt, this.exhaustVelocity, this.integrationMethod);
  }
}

/** Compatibility composition: public desired acceleration -> nozzle allocation -> physics.
 * Direct physical commands belong to stepVectorPhysics, not this navigation-facing facade. */
function stepVector(
  massLaw: MassLaw,
  fullFlow: number,
  flowLimit: number,
  state: VectorState,
  command: VectorCommand,
  dt: number,
  exhaustVelocity: number,
  method: eIntegrationMethod,
): FlightStep<VectorState> {
  const { actuation, saturation } = allocateVectorActuation(state, command, dt, flowLimit, massLaw, exhaustVelocity);
  const next = stepVectorPhysics(state, actuation, dt, massLaw, method);
  let throttle = 0;
  if (next.fuelUsed > 0) {
    throttle = next.fuelUsed / (fullFlow * dt);
  }
  return {
    state: next.state,
    throttle,
    saturation,
  };
}
