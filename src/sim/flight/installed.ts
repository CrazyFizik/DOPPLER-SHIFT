import { inertialRatingsFromBlueprint, vernierRatingsFromBlueprint, KESTREL, KESTREL_BLUEPRINT } from '../blueprints';
import { ConstantMassVernier, VariableMassVernier } from './vernier/dynamics';
import { createVernierPilot, VernierFlight } from './installedVernier';
export { VernierFlight } from './installedVernier';
import { angleOf, type Vec2 } from '../vec';
import { ZERO, type Goal, type LegEstimate, type PilotKind, type VectorView } from './flightPilot';
import type { HullState, HullStep } from './hull';
import { inertialCoastTicks } from './inertial/actuator';
import { ConstantMassInertial, VariableMassInertial, type InertialCommand, type InertialView } from './inertial/dynamics';
import { InertialBangBangPilot } from './inertial/bangBang';
import { InertialReactivePilot } from './inertial/reactive';
import { InertialZemPilot } from './inertial/zem';
import { ConstantMassPoint, VariableMassPoint } from './vector/dynamics';
import { VectorBangBangPilot } from './vector/bangBang';
import { VectorReactivePilot } from './vector/reactive';
import { VectorZemPilot } from './vector/zem';
import { DEFAULT_INTEGRATION_METHOD, type IntegrationMethod } from '../physics/integrator';

import { ConstantMassAxial, VariableMassAxial, rateLimitedCoastTicks, type AxialCommand, type RateLimitedView } from './axial/dynamics';
import { RateLimitedZemPilot } from './axial/zem';
import { RateLimitedBangBangPilot } from './axial/bangBang';
import { RateLimitedReactivePilot } from './axial/reactive';

export type FlightModelId = 'm1' | 'm2' | 'm3' | 'm4' | 'm5' | 'm6' | 'm7' | 'm8';

export const PILOT_KINDS = ['zem', 'bangBang', 'reactive'] as const satisfies readonly PilotKind[];

/**
 * Autopilot grades, as in ΔV (game-autopilots/delta-v.md): Tier I the Reactive Pilot (braking-curve
 * feedback), Tier II bang-bang (a time-optimal schedule), Tier III ZEM/ZEV (an exact least-effort plan).
 */
export type AutopilotTier = 'I' | 'II' | 'III';
export const AUTOPILOT_TIER: Readonly<Record<PilotKind, AutopilotTier>> = { reactive: 'I', bangBang: 'II', zem: 'III' };

export function pilotLabel(model: FlightModelId, pilot: PilotKind): string {
  if (pilot === 'reactive') return 'Reactive Pilot';
  if (pilot === 'zem') {
    if (model === 'm7' || model === 'm8') return 'VERNIER ZEM/ZEV';
    return 'ZEM/ZEV';
  }
  if (model === 'm3' || model === 'm4') {
    return 'AXIAL BANG-BANG';
  }
  if (model === 'm7' || model === 'm8') return 'VERNIER BANG-BANG';
  if (model === 'm5' || model === 'm6') {
    return 'INERTIAL BANG-BANG';
  }
  return 'VECTOR BANG-BANG';
}

type PointDynamics = ConstantMassPoint | VariableMassPoint;
type VectorPilot = VectorZemPilot | VectorBangBangPilot | VectorReactivePilot;

function createVectorPilot(kind: PilotKind): VectorPilot {
  if (kind === 'bangBang') {
    return new VectorBangBangPilot();
  }
  if (kind === 'reactive') return new VectorReactivePilot();
  if (kind !== 'zem') throw new RangeError('Unsupported vector pilot: ' + kind);
  return new VectorZemPilot();
}

type InertialPilot = InertialZemPilot | InertialBangBangPilot | InertialReactivePilot;

function createInertialPilot(kind: PilotKind): InertialPilot {
  if (kind === 'bangBang') {
    return new InertialBangBangPilot();
  }
  if (kind === 'reactive') return new InertialReactivePilot();
  if (kind !== 'zem') throw new RangeError('Unsupported inertial pilot: ' + kind);
  return new InertialZemPilot();
}

/** Adapts the standalone point models to the plot, which also displays a heading. */
export class VectorFlight {
  constructor(readonly propulsion: PointDynamics, readonly pilot: VectorPilot) {}

  get integrationMethod(): IntegrationMethod {
    return this.propulsion.integrationMethod;
  }

  withIntegrationMethod(method: IntegrationMethod): VectorFlight {
    const drive = this.propulsion;
    let propulsion: PointDynamics;
    if (drive instanceof ConstantMassPoint) {
      propulsion = new ConstantMassPoint(drive.ratings, method);
    } else {
      propulsion = new VariableMassPoint(drive.ratings, method);
    }
    return new VectorFlight(propulsion, createVectorPilot(this.pilot.kind));
  }

  view(s: HullState): VectorView {
    const view: VectorView = { pos: s.pos, vel: s.vel, accel: this.propulsion.accelNow(s.propellant),
      availableDeltaV: this.propulsion.deltaVLeft(s.propellant) };
    if (this.propulsion instanceof VariableMassPoint) {
      view.exhaustVelocity = this.propulsion.exhaustVelocity;
    }
    return view;
  }

  estimate(s: HullState, goal: Goal, dt: number): LegEstimate {
    return this.pilot.estimate(this.view(s), goal, dt);
  }

  step(s: HullState, goal: Goal | null, dt: number): HullStep {
    let command = { accel: ZERO };
    if (goal) {
      command = this.pilot.steer(this.view(s), goal, dt);
    }
    const { state, throttle, saturation } = this.propulsion.step(s, command, dt);
    let heading = s.heading;
    if (throttle > 0) {
      heading = angleOf(command.accel);
    }
    return {
      state: { pos: state.pos, vel: state.vel, propellant: state.propellant, heading, angVel: 0 },
      throttle,
      saturation,
    };
  }

  withPilot(kind: PilotKind): VectorFlight {
    return new VectorFlight(this.propulsion, createVectorPilot(kind));
  }

  clone(): VectorFlight {
    return new VectorFlight(this.propulsion, this.pilot.clone());
  }
}

type RateLimitedModel = ConstantMassAxial | VariableMassAxial;
type RateLimitedPilot = RateLimitedZemPilot | RateLimitedBangBangPilot | RateLimitedReactivePilot;

function createRateLimitedPilot(kind: PilotKind): RateLimitedPilot {
  if (kind === 'bangBang') {
    return new RateLimitedBangBangPilot();
  }
  if (kind === 'reactive') return new RateLimitedReactivePilot();
  if (kind !== 'zem') throw new RangeError('Unsupported axial pilot: ' + kind);
  return new RateLimitedZemPilot();
}

/** Both rate-limited models expose the same turn authority to guidance. */
export class RateLimitedFlight {
  constructor(readonly propulsion: RateLimitedModel, readonly pilot: RateLimitedPilot) {}

  get integrationMethod(): IntegrationMethod {
    return this.propulsion.integrationMethod;
  }

  withIntegrationMethod(method: IntegrationMethod): RateLimitedFlight {
    const drive = this.propulsion;
    let propulsion: RateLimitedModel;
    if (drive instanceof ConstantMassAxial) {
      propulsion = new ConstantMassAxial(drive.ratings, method);
    } else {
      propulsion = new VariableMassAxial(drive.ratings, method);
    }
    return new RateLimitedFlight(propulsion, createRateLimitedPilot(this.pilot.kind));
  }

  view(s: HullState): RateLimitedView {
    const view: RateLimitedView = { pos: s.pos, vel: s.vel, heading: s.heading,
      accel: this.propulsion.accelNow(s.propellant), turnRate: this.propulsion.maxTurnRate,
      availableDeltaV: this.propulsion.deltaVLeft(s.propellant) };
    if (this.propulsion instanceof VariableMassAxial) {
      view.exhaustVelocity = this.propulsion.exhaustVelocity;
    }
    return view;
  }

  estimate(s: HullState, goal: Goal, dt: number): LegEstimate {
    return this.pilot.estimate(this.view(s), goal, dt);
  }

  step(s: HullState, goal: Goal | null, dt: number): HullStep {
    let command: AxialCommand = { accel: ZERO };
    if (goal) {
      command = this.pilot.steer(this.view(s), goal, dt);
    }
    const { state, throttle, saturation } = this.propulsion.step(s, command, dt);
    return {
      state: { pos: state.pos, vel: state.vel, heading: state.heading, propellant: state.propellant, angVel: 0 },
      throttle,
      saturation,
    };
  }

  withPilot(kind: PilotKind): RateLimitedFlight {
    return new RateLimitedFlight(this.propulsion, createRateLimitedPilot(kind));
  }

  clone(): RateLimitedFlight {
    return new RateLimitedFlight(this.propulsion, this.pilot.clone());
  }
}

type InertialModel = ConstantMassInertial | VariableMassInertial;

export class InertialFlight {
  constructor(readonly propulsion: InertialModel, readonly pilot: InertialPilot) {}

  get integrationMethod(): IntegrationMethod {
    return this.propulsion.integrationMethod;
  }

  withIntegrationMethod(method: IntegrationMethod): InertialFlight {
    const drive = this.propulsion;
    let propulsion: InertialModel;
    if (drive instanceof ConstantMassInertial) {
      propulsion = new ConstantMassInertial(drive.ratings, method);
    } else {
      propulsion = new VariableMassInertial(drive.ratings, method);
    }
    return new InertialFlight(propulsion, createInertialPilot(this.pilot.kind));
  }

  view(s: HullState): InertialView {
    const view: InertialView = {
      pos: s.pos,
      vel: s.vel,
      heading: s.heading,
      angVel: s.angVel,
      accel: this.propulsion.accelNow(s.propellant),
      turnRate: this.propulsion.maxTurnRate,
      angularAccel: this.propulsion.angularAccelNow(s.propellant),
      availableDeltaV: this.propulsion.deltaVLeft(s.propellant),
    };
    if (this.propulsion instanceof VariableMassInertial) {
      view.exhaustVelocity = this.propulsion.exhaustVelocity;
    }
    return view;
  }

  estimate(s: HullState, goal: Goal, dt: number): LegEstimate {
    return this.pilot.estimate(this.view(s), goal, dt);
  }

  step(s: HullState, goal: Goal | null, dt: number): HullStep {
    let command: InertialCommand = { accel: ZERO, dampRotation: true };
    if (goal) {
      command = this.pilot.steer(this.view(s), goal, dt);
    }
    return this.propulsion.step(s, command, dt);
  }

  withPilot(kind: PilotKind): InertialFlight {
    return new InertialFlight(this.propulsion, createInertialPilot(kind));
  }

  clone(): InertialFlight {
    return new InertialFlight(this.propulsion, this.pilot.clone());
  }
}

export type InstalledFlight = VectorFlight | RateLimitedFlight | InertialFlight | VernierFlight;

/** Reference acceleration for the pass speed at a route waypoint. */
export function routeAcceleration(flight: InstalledFlight, s: HullState): number {
  if (flight instanceof VernierFlight) {
    return Math.max(flight.propulsion.accelNow(s.propellant), flight.propulsion.rcsAccelNow(s.propellant));
  }
  return flight.propulsion.accelNow(s.propellant);
}

export function createFlight(model: 'm1' | 'm2', kind: PilotKind, method?: IntegrationMethod): VectorFlight;
export function createFlight(model: 'm3' | 'm4', kind: PilotKind, method?: IntegrationMethod): RateLimitedFlight;
export function createFlight(model: 'm5' | 'm6', kind: PilotKind, method?: IntegrationMethod): InertialFlight;
export function createFlight(model: 'm7' | 'm8', kind: PilotKind, method?: IntegrationMethod): VernierFlight;
export function createFlight(model: FlightModelId, kind: PilotKind, method?: IntegrationMethod, main?: number, rcs?: number): InstalledFlight;
export function createFlight(model: FlightModelId, kind: PilotKind,
  method: IntegrationMethod = DEFAULT_INTEGRATION_METHOD, main = 1, rcs = 1): InstalledFlight {
  const thrust = KESTREL.maxThrust * main;
  const exhaustVelocity = KESTREL.exhaustVelocity;
  if (model === 'm1') {
    const mass = KESTREL.dryMass + KESTREL.propellantCapacity;
    return new VectorFlight(new ConstantMassPoint({ mass, thrust, exhaustVelocity }, method), createVectorPilot(kind));
  }
  if (model === 'm2') {
    const dryMass = KESTREL.dryMass;
    return new VectorFlight(new VariableMassPoint({ dryMass, thrust, exhaustVelocity }, method), createVectorPilot(kind));
  }
  const maxTurnRate = KESTREL.maxAngRate * rcs;
  if (model === 'm3') {
    const mass = KESTREL.dryMass + KESTREL.propellantCapacity;
    return new RateLimitedFlight(new ConstantMassAxial({ mass, thrust, exhaustVelocity, maxTurnRate }, method), createRateLimitedPilot(kind));
  }
  if (model === 'm4') {
    const dryMass = KESTREL.dryMass;
    return new RateLimitedFlight(new VariableMassAxial({ dryMass, thrust, exhaustVelocity, maxTurnRate }, method), createRateLimitedPilot(kind));
  }
  if (model === 'm7' || model === 'm8') {
    const ratings = vernierRatingsFromBlueprint(KESTREL_BLUEPRINT);
    ratings.thrust *= main;
    ratings.rcsThrust *= rcs;
    ratings.maxTorque *= rcs;
    if (model === 'm7') return new VernierFlight(new ConstantMassVernier(ratings, method), createVernierPilot(kind));
    return new VernierFlight(new VariableMassVernier(ratings, method), createVernierPilot(kind));
  }
  const ratings = inertialRatingsFromBlueprint(KESTREL_BLUEPRINT);
  ratings.thrust *= main;
  ratings.maxTorque *= rcs;
  if (model === 'm5') {
    return new InertialFlight(new ConstantMassInertial(ratings, method), createInertialPilot(kind));
  }
  if (model === 'm6') {
    return new InertialFlight(new VariableMassInertial(ratings, method), createInertialPilot(kind));
  }
  throw new RangeError('Unknown flight model: ' + model);
}

export function brakeAlignmentTicks(flight: InstalledFlight, state: HullState, direction: Vec2, dt: number): number {
  if (flight instanceof RateLimitedFlight) {
    return rateLimitedCoastTicks(flight.propulsion.maxTurnRate, angleOf(direction) - state.heading, dt);
  }
  if (flight instanceof InertialFlight) {
    return inertialCoastTicks(flight.view(state), angleOf(direction), 0, dt);
  }
  return 0;
}
