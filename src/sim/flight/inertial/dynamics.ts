import type { AttitudeLimits } from '../attitude';
import { FlightModel, type FlightStep } from '../flightModel';
import { ConstantMassLaw, RocketMassLaw, type MassLaw } from '../massLaws';
import { resolveInertialActuation, type InertialCommand } from './actuator';
import { stepInertialPhysics, type InertialState } from './physics';
import { DEFAULT_INTEGRATION_METHOD } from '../../physics/integrator';

import type { Goal, VectorView } from '../flightPilot';
import type { eIntegrationMethod } from '../../physics/enums';

export type { InertialCommand } from './actuator';
export type { InertialState } from './physics';

/** Propulsion and attitude authority at the start of this tick. */
export interface InertialView extends VectorView {
  /** Test a terminal impulse through the installed actuator at this entry bearing. */
  reachesInOneTick?: (accel: InertialCommand['accel'], goal: Goal, dt: number) => boolean;
  heading: number;
  angVel: number;
  turnRate: number;
  angularAccel: number;
}

export interface InertialRatings {
  /** kN */
  thrust: number;
  /** km/s */
  exhaustVelocity: number;
  /** tonnes */
  dryMass: number;
  propellantCapacity: number;
  /** kg m² about the transverse axis */
  dryInertia: number;
  /** kg m² contributed per tonne of fuel */
  propellantInertiaPerTonne: number;
  /** N m, either sign. The RCS supplies a pure couple. */
  maxTorque: number;
  /** rad/s, commanded slew rate limit */
  maxTurnRate: number;
  /** km/s². Commanded ceiling on main-drive acceleration; the drive's capability stays in `thrust`. */
  accelLimit?: number;
}

/** M5 adds angular momentum to the axial engine. A bounded torque and rate determine when
 * an aligned burn can start. Fixed wet mass and inertia isolate slew dynamics. Only main thrust consumes fuel. */
export class ConstantMassInertial extends FlightModel<InertialState, InertialCommand> {
  readonly maxTurnRate: number;
  private readonly inertia: number;
  private readonly massLaw: ConstantMassLaw;
  private readonly fullFlow: number;

  constructor(readonly ratings: InertialRatings, readonly integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
    super();
    this.maxTurnRate = ratings.maxTurnRate;
    this.inertia = ratings.dryInertia + ratings.propellantCapacity * ratings.propellantInertiaPerTonne;
    this.massLaw = new ConstantMassLaw(ratings.dryMass + ratings.propellantCapacity, ratings.exhaustVelocity);
    this.fullFlow = ratings.thrust / ratings.exhaustVelocity / 1000;
  }

  massOf(propellant: number): number {
    return this.massLaw.massOf(propellant);
  }

  inertiaOf(_propellant: number): number {
    return this.inertia;
  }

  angularAccelNow(_propellant: number): number {
    return this.ratings.maxTorque / this.inertia;
  }

  accelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return Math.min(this.ratings.thrust / this.massOf(propellant) / 1000, this.ratings.accelLimit ?? Infinity);
  }

  deltaVLeft(propellant: number): number {
    return this.massLaw.deltaVLeft(propellant);
  }

  burnFuel(initialMass: number, deltaV: number): number {
    return this.massLaw.burnFuel(initialMass, deltaV);
  }

  step(state: InertialState, command: InertialCommand, dt: number): FlightStep<InertialState> {
    const limits = { accel: this.angularAccelNow(state.propellant), rate: this.maxTurnRate, positionWeight: 1 };
    const flowLimit = Math.min(this.fullFlow, (this.ratings.accelLimit ?? Infinity) * this.massOf(state.propellant) / this.ratings.exhaustVelocity);
    return stepInertial(state, command, dt, limits, this.fullFlow, flowLimit, this.massLaw, this.ratings.exhaustVelocity, false, this.integrationMethod);
  }
}

/** M6 couples the axial burn to the remaining mass and tank inertia. Available F/m and
 * torque/I limits rise between ticks. Its ideal servo holds angular acceleration within
 * the tick without consuming fuel, unlike the held physical torque of the M8 RCS. */
export class VariableMassInertial extends FlightModel<InertialState, InertialCommand> {
  readonly maxTurnRate: number;
  readonly exhaustVelocity: number;
  private readonly massLaw: RocketMassLaw;
  private readonly fullFlow: number;

  constructor(readonly ratings: InertialRatings, readonly integrationMethod: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD) {
    super();
    this.maxTurnRate = ratings.maxTurnRate;
    this.exhaustVelocity = ratings.exhaustVelocity;
    this.massLaw = new RocketMassLaw(ratings.dryMass, ratings.exhaustVelocity);
    this.fullFlow = ratings.thrust / ratings.exhaustVelocity / 1000;
  }

  massOf(propellant: number): number {
    return this.massLaw.massOf(propellant);
  }

  inertiaOf(propellant: number): number {
    return this.ratings.dryInertia + propellant * this.ratings.propellantInertiaPerTonne;
  }

  angularAccelNow(propellant: number): number {
    return this.ratings.maxTorque / this.inertiaOf(propellant);
  }

  accelNow(propellant: number): number {
    if (propellant <= 0) {
      return 0;
    }
    return Math.min(this.ratings.thrust / this.massOf(propellant) / 1000, this.ratings.accelLimit ?? Infinity);
  }

  deltaVLeft(propellant: number): number {
    return this.massLaw.deltaVLeft(propellant);
  }

  burnFuel(initialMass: number, deltaV: number): number {
    return this.massLaw.burnFuel(initialMass, deltaV);
  }

  step(state: InertialState, command: InertialCommand, dt: number): FlightStep<InertialState> {
    // Command constant angular acceleration over a tick using the starting inertia.
    // Required torque can only fall as the tank drains. Expelled mass carries its share of spin.
    const limits = { accel: this.angularAccelNow(state.propellant), rate: this.maxTurnRate, positionWeight: 1 };
    // The acceleration ceiling caps the flow at the entry mass.
    const flowLimit = Math.min(this.fullFlow, (this.ratings.accelLimit ?? Infinity) * this.massOf(state.propellant) / this.ratings.exhaustVelocity);
    return stepInertial(state, command, dt, limits, this.fullFlow, flowLimit, this.massLaw, this.ratings.exhaustVelocity, true, this.integrationMethod);
  }
}

/** Compatibility composition for existing callers: resolve the requested command, then
 * integrate only the resulting physical inputs. Neither layer calls the other in reverse. */
function stepInertial(
  state: InertialState, command: InertialCommand, dt: number, limits: AttitudeLimits, fullFlow: number, flowLimit: number, massLaw: MassLaw,
  exhaustVelocity: number, variableMass: boolean, method: eIntegrationMethod,
): FlightStep<InertialState> {
  const parameters = { mass: massLaw.massOf(state.propellant), exhaustVelocity, variableMass };
  const resolved = resolveInertialActuation(state, command, dt, limits, flowLimit, parameters);
  const result = stepInertialPhysics(state, resolved.actuation, dt, parameters, method);
  let throttle = 0;
  if (result.usedFuel > 0) {
    throttle = result.usedFuel / (fullFlow * dt);
  }
  return { state: result.state, throttle, saturation: resolved.saturation };
}
