import { inertialRatingsFromBlueprint, vernierRatingsFromBlueprint, specFromBlueprint, KESTREL_BLUEPRINT, type ShipBlueprint } from '../blueprints';
import { ConstantMassVernier, VariableMassVernier } from './vernier/dynamics';
import { createVernierPilot, VernierFlight } from './installedVernier';
export { VernierFlight } from './installedVernier';
import { angleOf, dot, fromAngle, length, scale, type Vec2 } from '../vec';
import { coastTicksToEntry, slewTicks } from './attitude';
import { TerminalImpulse } from './TerminalImpulse';
import { AxialStop } from './AxialStop';
import { ZERO, type Goal, type LegEstimate, type VectorView } from './flightPilot';
import { limitCommand, type CruiseLeg } from './speedLimit';
import type { HullState, HullStep } from './hull';
import { ConstantMassInertial, VariableMassInertial, type InertialCommand, type InertialView } from './inertial/dynamics';
import { InertialBangBangPilot } from './inertial/bangBang';
import { InertialReactivePilot } from './inertial/reactive';
import { InertialZemPilot } from './inertial/zem';
import { ConstantMassPoint, VariableMassPoint } from './vector/dynamics';
import { VectorBangBangPilot } from './vector/bangBang';
import { VectorReactivePilot } from './vector/reactive';
import { VectorZemPilot } from './vector/zem';
import { DEFAULT_INTEGRATION_METHOD } from '../physics/integrator';

import { ConstantMassAxial, VariableMassAxial, rateLimitedCoastTicks, type AxialCommand, type RateLimitedView } from './axial/dynamics';
import { RateLimitedZemPilot } from './axial/zem';
import { RateLimitedBangBangPilot } from './axial/bangBang';
import { RateLimitedReactivePilot } from './axial/reactive';
import { ePilotKind, eAutopilotTier, eFlightModelId } from './enums';
import type { eIntegrationMethod } from '../physics/enums';

export const PILOT_KINDS = [ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const satisfies readonly ePilotKind[];

export const AUTOPILOT_TIER: Readonly<Record<ePilotKind, eAutopilotTier>> = {
  [ePilotKind.Reactive]: eAutopilotTier.I,
  [ePilotKind.BangBang]: eAutopilotTier.II,
  [ePilotKind.Zem]: eAutopilotTier.III,
};

export function pilotLabel(model: eFlightModelId, pilot: ePilotKind): string {
  if (pilot === ePilotKind.Reactive) return 'Reactive Pilot';
  if (pilot === ePilotKind.Zem) {
    if (model === eFlightModelId.M7 || model === eFlightModelId.M8) return 'VERNIER ZEM/ZEV';
    return 'ZEM/ZEV';
  }
  if (model === eFlightModelId.M3 || model === eFlightModelId.M4) {
    return 'AXIAL BANG-BANG';
  }
  if (model === eFlightModelId.M7 || model === eFlightModelId.M8) return 'VERNIER BANG-BANG';
  if (model === eFlightModelId.M5 || model === eFlightModelId.M6) {
    return 'INERTIAL BANG-BANG';
  }
  return 'VECTOR BANG-BANG';
}

type PointDynamics = ConstantMassPoint | VariableMassPoint;
type VectorPilot = VectorZemPilot | VectorBangBangPilot | VectorReactivePilot;

function createVectorPilot(kind: ePilotKind): VectorPilot {
  if (kind === ePilotKind.BangBang) {
    return new VectorBangBangPilot();
  }
  if (kind === ePilotKind.Reactive) return new VectorReactivePilot();
  if (kind !== ePilotKind.Zem) throw new RangeError('Unsupported vector pilot: ' + kind);
  return new VectorZemPilot();
}

type InertialPilot = InertialZemPilot | InertialBangBangPilot | InertialReactivePilot;

function createInertialPilot(kind: ePilotKind): InertialPilot {
  if (kind === ePilotKind.BangBang) {
    return new InertialBangBangPilot();
  }
  if (kind === ePilotKind.Reactive) return new InertialReactivePilot();
  if (kind !== ePilotKind.Zem) throw new RangeError('Unsupported inertial pilot: ' + kind);
  return new InertialZemPilot();
}

/** Adapts the standalone point models to the plot, which also displays a heading. */
export class VectorFlight {
  constructor(readonly propulsion: PointDynamics, readonly pilot: VectorPilot) {}

  get integrationMethod(): eIntegrationMethod {
    return this.propulsion.integrationMethod;
  }

  withIntegrationMethod(method: eIntegrationMethod): VectorFlight {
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

  step(s: HullState, goal: Goal | null, dt: number, control?: CruiseLeg | null): HullStep {
    let command = { accel: ZERO };
    if (goal) {
      command = limitCommand(control?.command ?? this.pilot.steer(this.view(s), goal, dt), s.vel, dt, control);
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

  withPilot(kind: ePilotKind): VectorFlight {
    return new VectorFlight(this.propulsion, createVectorPilot(kind));
  }

  clone(): VectorFlight {
    return new VectorFlight(this.propulsion, this.pilot.clone());
  }
}

type RateLimitedModel = ConstantMassAxial | VariableMassAxial;
type RateLimitedPilot = RateLimitedZemPilot | RateLimitedBangBangPilot | RateLimitedReactivePilot;

function createRateLimitedPilot(kind: ePilotKind): RateLimitedPilot {
  if (kind === ePilotKind.BangBang) {
    return new RateLimitedBangBangPilot();
  }
  if (kind === ePilotKind.Reactive) return new RateLimitedReactivePilot();
  if (kind !== ePilotKind.Zem) throw new RangeError('Unsupported axial pilot: ' + kind);
  return new RateLimitedZemPilot();
}

/** Both rate-limited models expose the same turn authority to guidance. */
export class RateLimitedFlight {
  constructor(readonly propulsion: RateLimitedModel, readonly pilot: RateLimitedPilot, private readonly _stop = new AxialStop()) {}

  get integrationMethod(): eIntegrationMethod {
    return this.propulsion.integrationMethod;
  }

  withIntegrationMethod(method: eIntegrationMethod): RateLimitedFlight {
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

  step(s: HullState, goal: Goal | null, dt: number, control?: CruiseLeg | null): HullStep {
    let command: AxialCommand = { accel: ZERO };
    if (goal) {
      command = control?.command ?? this.pilot.steer(this.view(s), goal, dt);
      if (control && !command.ticks && length(command.accel) > 0) {
        const aim = angleOf(command.accel);
        const wait = rateLimitedCoastTicks(this.propulsion.maxTurnRate, aim - s.heading, dt);
        if (wait === 0 || (control.active && wait === 1)) {
          // A cruise correction changes bearing every tick. Fire along the entry
          // nose while preparing the new bearing, or a small offset can bar ignition forever.
          const nose = fromAngle(s.heading);
          const accel = wait === 0 ? command.accel : scale(nose, Math.max(0, dot(command.accel, nose)));
          command = limitCommand({ ...command, heading: command.heading ?? aim, accel }, s.vel, dt, control, s.heading);
        }
      }
    }
    return this._stop.Step(this.propulsion, s, command, goal, dt);
  }

  withPilot(kind: ePilotKind): RateLimitedFlight {
    return new RateLimitedFlight(this.propulsion, createRateLimitedPilot(kind));
  }

  clone(): RateLimitedFlight {
    return new RateLimitedFlight(this.propulsion, this.pilot.clone(), this._stop.Clone());
  }
}

type InertialModel = ConstantMassInertial | VariableMassInertial;

export class InertialFlight {
  constructor(readonly propulsion: InertialModel, readonly pilot: InertialPilot, private readonly _stop = new AxialStop()) {}

  get integrationMethod(): eIntegrationMethod {
    return this.propulsion.integrationMethod;
  }

  withIntegrationMethod(method: eIntegrationMethod): InertialFlight {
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
    const drive = this.propulsion;
    const view: InertialView = {
      reachesInOneTick: (accel, goal, dt) =>
      {
          const next = drive.step(s, { accel, dampRotation: true }, dt).state;
          const authority = Math.max(drive.accelNow(s.propellant), drive.accelNow(next.propellant));
          return TerminalImpulse.Reaches({ ...next, accel: authority }, goal, dt);
      },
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

  step(s: HullState, goal: Goal | null, dt: number, control?: CruiseLeg | null): HullStep {
    let command: InertialCommand = { accel: ZERO, dampRotation: true };
    if (goal) {
      command = limitCommand(control?.command ?? this.pilot.steer(this.view(s), goal, dt), s.vel, dt, control, s.heading);
    }
    return this._stop.Step(this.propulsion, s, command, goal, dt);
  }

  withPilot(kind: ePilotKind): InertialFlight {
    return new InertialFlight(this.propulsion, createInertialPilot(kind));
  }

  clone(): InertialFlight {
    return new InertialFlight(this.propulsion, this.pilot.clone(), this._stop.Clone());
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

export function createFlight(model: eFlightModelId.M1 | eFlightModelId.M2, kind: ePilotKind, method?: eIntegrationMethod): VectorFlight;
export function createFlight(model: eFlightModelId.M3 | eFlightModelId.M4, kind: ePilotKind, method?: eIntegrationMethod): RateLimitedFlight;
export function createFlight(model: eFlightModelId.M5 | eFlightModelId.M6, kind: ePilotKind, method?: eIntegrationMethod): InertialFlight;
export function createFlight(model: eFlightModelId.M7 | eFlightModelId.M8, kind: ePilotKind, method?: eIntegrationMethod): VernierFlight;
export function createFlight(model: eFlightModelId, kind: ePilotKind, method?: eIntegrationMethod, main?: number, rcs?: number, blueprint?: ShipBlueprint, exhaustFactor?: number, accelLimit?: number): InstalledFlight;
/** `accelLimit`, km/s²: the commanded ceiling on main-drive acceleration. Infinity leaves
 * the drive's full thrust to the pilot; ships pass their design ceiling (flightState.ts). */
export function createFlight(model: eFlightModelId, kind: ePilotKind,
  method: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD, main = 1, rcs = 1, blueprint = KESTREL_BLUEPRINT, exhaustFactor = 1,
  accelLimit = Infinity): InstalledFlight {
  const limit = Number.isFinite(accelLimit) ? { accelLimit } : {};
  if (model === eFlightModelId.M7 || model === eFlightModelId.M8) {
    const ratings = { ...vernierRatingsFromBlueprint(blueprint), ...limit };
    ratings.thrust *= main;
    ratings.exhaustVelocity *= exhaustFactor;
    ratings.rcsThrust *= rcs;
    ratings.maxTorque *= rcs;
    if (model === eFlightModelId.M7) return new VernierFlight(new ConstantMassVernier(ratings, method), createVernierPilot(kind));
    return new VernierFlight(new VariableMassVernier(ratings, method), createVernierPilot(kind));
  }
  if (model === eFlightModelId.M5 || model === eFlightModelId.M6) {
    const ratings = { ...inertialRatingsFromBlueprint(blueprint), ...limit };
    ratings.thrust *= main;
    ratings.exhaustVelocity *= exhaustFactor;
    ratings.maxTorque *= rcs;
    const propulsion = model === eFlightModelId.M5 ? new ConstantMassInertial(ratings, method) : new VariableMassInertial(ratings, method);
    return new InertialFlight(propulsion, createInertialPilot(kind));
  }
  const spec = specFromBlueprint(blueprint);
  const { dryMass } = spec;
  const exhaustVelocity = spec.exhaustVelocity * exhaustFactor;
  const mass = dryMass + spec.propellantCapacity;
  const thrust = spec.maxThrust * main;
  if (model === eFlightModelId.M1) {
    return new VectorFlight(new ConstantMassPoint({ mass, thrust, exhaustVelocity, ...limit }, method), createVectorPilot(kind));
  }
  if (model === eFlightModelId.M2) {
    return new VectorFlight(new VariableMassPoint({ dryMass, thrust, exhaustVelocity, ...limit }, method), createVectorPilot(kind));
  }
  const maxTurnRate = spec.maxAngRate * rcs;
  if (model === eFlightModelId.M3) {
    return new RateLimitedFlight(new ConstantMassAxial({ mass, thrust, exhaustVelocity, maxTurnRate, ...limit }, method), createRateLimitedPilot(kind));
  }
  if (model === eFlightModelId.M4) {
    return new RateLimitedFlight(new VariableMassAxial({ dryMass, thrust, exhaustVelocity, maxTurnRate, ...limit }, method), createRateLimitedPilot(kind));
  }
  throw new RangeError('Unknown flight model: ' + model);
}

/** Ticks of a half-turn from rest to rest: the flip a main engine needs to reverse its thrust. */
export function halfTurnTicks(flight: InstalledFlight, state: HullState, dt: number): number {
  if (flight instanceof RateLimitedFlight) return rateLimitedCoastTicks(flight.propulsion.maxTurnRate, Math.PI, dt);
  if (flight instanceof InertialFlight || flight instanceof VernierFlight) {
    const view = flight.view(state);
    return slewTicks(Math.PI, 0, 0, { accel: view.angularAccel, rate: view.turnRate }, dt);
  }
  return 0;
}

export function brakeAlignmentTicks(flight: InstalledFlight, state: HullState, direction: Vec2, dt: number): number {
  if (flight instanceof RateLimitedFlight) {
    return rateLimitedCoastTicks(flight.propulsion.maxTurnRate, angleOf(direction) - state.heading, dt);
  }
  if (flight instanceof InertialFlight || flight instanceof VernierFlight) {
    // Quote the same SIE entry bearing and winding as the main engine.
    // Translation jets can already push during these dark main-drive ticks.
    return coastTicksToEntry(flight.view(state), angleOf(direction), 0, dt);
  }
  return 0;
}
