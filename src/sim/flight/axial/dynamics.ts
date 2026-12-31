import { DEFAULT_INTEGRATION_METHOD } from '../../physics/integrator';
/** Compatibility model facades: existing desired-motion callers compose pointing and
 * nozzle allocation with the independent low-level physics kernel. */
import { FlightModel, type FlightStep } from '../flightModel';
import type { VectorView } from '../flightPilot';
import { ConstantMassLaw, RocketMassLaw, type MassLaw } from '../massLaws';
import { allocateAxialActuation, type AxialCommand } from './actuator';
import { stepAxialPhysics, type AxialState } from './physics';
import type { eIntegrationMethod } from '../../physics/enums';

export { rateLimitedCoastTicks } from './actuator';
export type { AxialCommand } from './actuator';
export type { AxialState } from './physics';

/** Measurements shared by the rate-limited pilots. Angles are in radians. */
export interface RateLimitedView extends VectorView {
  heading: number;
  turnRate: number;
}

interface DriveRatings {
  /** kN */
  thrust: number;
  /** km/s */
  exhaustVelocity: number;
  /** rad/s */
  maxTurnRate: number;
  /** km/s². Commanded ceiling on main-drive acceleration; the drive's capability stays in `thrust`. */
  accelLimit?: number;
}

/** M3 isolates the cost of pointing an axial engine. The nose slews at a bounded rate and the
 * engine fires on alignment. Fixed wet mass and uncharged turns isolate slew time from fuel effects. */
export class ConstantMassAxial extends FlightModel<AxialState, AxialCommand> {
  readonly maxTurnRate: number;
  private readonly thrust: number;
  private readonly fullFlow: number;
  private readonly massLaw: ConstantMassLaw;

  constructor(readonly ratings: DriveRatings & { mass: number }, readonly integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
    super();
    this.maxTurnRate = ratings.maxTurnRate;
    this.thrust = ratings.thrust;
    this.fullFlow = ratings.thrust / ratings.exhaustVelocity / 1000;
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

  step(state: AxialState, command: AxialCommand, dt: number): FlightStep<AxialState> {
    // The acceleration ceiling caps the flow at the entry mass.
    const flowLimit = Math.min(this.fullFlow, (this.ratings.accelLimit ?? Infinity) * this.massOf(state.propellant) / this.ratings.exhaustVelocity);
    return stepAxial(state, command, dt, this.maxTurnRate, this.fullFlow, flowLimit, this.massLaw, this.ratings.exhaustVelocity, this.integrationMethod);
  }
}

/** M4 retains the rate-limited nose of M3 and samples the draining mass at numerical stages.
 * A turn costs time and drift while the main drive is dark. Acceleration grows with mass loss. */
export class VariableMassAxial extends FlightModel<AxialState, AxialCommand> {
  readonly maxTurnRate: number;
  readonly exhaustVelocity: number;
  private readonly thrust: number;
  private readonly fullFlow: number;
  private readonly massLaw: RocketMassLaw;

  constructor(readonly ratings: DriveRatings & { dryMass: number }, readonly integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
    super();
    this.exhaustVelocity = ratings.exhaustVelocity;
    this.maxTurnRate = ratings.maxTurnRate;
    this.thrust = ratings.thrust;
    this.fullFlow = ratings.thrust / ratings.exhaustVelocity / 1000;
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

  step(state: AxialState, command: AxialCommand, dt: number): FlightStep<AxialState> {
    // The acceleration ceiling caps the flow at the entry mass.
    const flowLimit = Math.min(this.fullFlow, (this.ratings.accelLimit ?? Infinity) * this.massOf(state.propellant) / this.ratings.exhaustVelocity);
    return stepAxial(state, command, dt, this.maxTurnRate, this.fullFlow, flowLimit, this.massLaw, this.ratings.exhaustVelocity, this.integrationMethod);
  }
}

/** Compatibility composition. Pointing, ignition and saturation belong to the actuator;
 * the physics kernel receives only the executed turn and main-nozzle flow. */
function stepAxial(
  state: AxialState, command: AxialCommand, dt: number, maxTurnRate: number, fullFlow: number, flowLimit: number, massLaw: MassLaw,
  exhaustVelocity: number, method: eIntegrationMethod,
): FlightStep<AxialState> {
  const { actuation, saturation } = allocateAxialActuation(state, command, dt, maxTurnRate, flowLimit, massLaw, exhaustVelocity);
  const next = stepAxialPhysics(state, actuation, dt, massLaw, method);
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
