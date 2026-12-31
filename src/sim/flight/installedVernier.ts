import { atGoal, ZERO, type Goal } from './flightPilot';
import { limitCommand, type CruiseLeg } from './speedLimit';
import { length, scale } from '../vec';
import { TerminalImpulse } from './TerminalImpulse';
import type { HullState, HullStep } from './hull';
import { ConstantMassVernier, VariableMassVernier, RCS_CHANNEL_SHARE, type VernierModel, type VernierCommand } from './vernier/dynamics';

import type { VernierView } from './vernier/pilot';
import { VernierBangBangPilot } from './vernier/bangBang';
import { VernierReactivePilot } from './vernier/reactive';
import { VernierZemPilot } from './vernier/zem';
import { resolveVernierActuation } from './vernier/actuator';
import { ePilotKind } from './enums';
import type { eIntegrationMethod } from '../physics/enums';

export function createVernierPilot(kind: ePilotKind) {
  if (kind === ePilotKind.BangBang) {
    return new VernierBangBangPilot();
  }
  if (kind === ePilotKind.Reactive) return new VernierReactivePilot();
  if (kind !== ePilotKind.Zem) throw new RangeError('Unsupported vernier pilot: ' + kind);
  return new VernierZemPilot();
}

/** Connects the shared-tank plant to waypoint guidance, direct braking and forecasts.
 * The observation exposes measured actuator ratings and a conservative fuel-time bound.
 * A terminal one-tick candidate is checked by the same plant step used in live flight.
 * Translation completion and final spin damping are separate events. */
export class VernierFlight {
  constructor(readonly propulsion: VernierModel, readonly pilot: VernierZemPilot | VernierBangBangPilot | VernierReactivePilot) {}

  get integrationMethod(): eIntegrationMethod {
    return this.propulsion.integrationMethod;
  }

  withIntegrationMethod(method: eIntegrationMethod): VernierFlight {
    const drive = this.propulsion;
    let propulsion: VernierModel;
    if (drive instanceof ConstantMassVernier) {
      propulsion = new ConstantMassVernier(drive.ratings, method);
    } else {
      propulsion = new VariableMassVernier(drive.ratings, method);
    }
    return new VernierFlight(propulsion, createVernierPilot(this.pilot.kind));
  }

  view(s: HullState): VernierView {
    const drive = this.propulsion;
    let mainBudget = 0;
    if (drive.ratings.thrust > 0) {
      mainBudget = drive.deltaVLeft(s.propellant);
    }
    let rcsBudget = 0;
    if (drive.ratings.rcsThrust > 0) {
      rcsBudget = drive.rcsDeltaVLeft(s.propellant);
    }
    return {
      integrationMethod: drive.integrationMethod,
      pos: s.pos, vel: s.vel, heading: s.heading, angVel: s.angVel,
      turnRate: drive.maxTurnRate, angularAccel: drive.angularAccelNow(s.propellant),
      accel: drive.accelNow(s.propellant), rcsAccel: drive.rcsAccelNow(s.propellant),
      // Even if torque were free, the best installed nozzle cannot buy more translation.
      availableDeltaV: Math.max(mainBudget, rcsBudget),
      fullFlowSeconds: s.propellant / (drive.ratings.thrust / (1000 * drive.exhaustVelocity) + drive.rcsFullFlow),
      permitsPointing: (command, dt) => {
        // Query the real allocator, without propagating a physical tick. A dark
        // slew cannot start if the existing spin-damping reserve cancels its
        // torque. Otherwise an almost empty tank would retry the same idle plan.
        const requested = resolveVernierActuation(drive, s, { ...command, dampRotation: false }, dt);
        const funded = resolveVernierActuation(drive, s, { ...command, dampRotation: true }, dt);
        return requested.actuation.torqueFraction === funded.actuation.torqueFraction;
      },
      reachesInOneTick: (accel, goal, dt) => {
        const next = drive.step(s, { accel, dampRotation: true }, dt).state;
        const authority = Math.max(drive.accelNow(s.propellant), drive.rcsAccelNow(s.propellant),
          drive.accelNow(next.propellant), drive.rcsAccelNow(next.propellant));
        return TerminalImpulse.Reaches({ ...next, accel: authority }, goal, dt);
      },
    };
  }

  stopped(s: HullState, dt: number): boolean {
    // Keep the arrival resolution meaningful when the last impulse empties the tank.
    const ratings = this.propulsion.ratings;
    const mass = this.propulsion.massOf(s.propellant);
    const accel = Math.min(ratings.thrust / (1000 * mass), ratings.accelLimit ?? Infinity)
      + ratings.rcsThrust * RCS_CHANNEL_SHARE / (1000 * mass);
    return atGoal({ ...s, accel, availableDeltaV: this.translationBudget(s) }, { pos: s.pos }, dt);
  }

  brake(s: HullState, dt: number): HullStep {
    let accel = ZERO;
    if (s.propellant > 0 && !this.stopped(s, dt)) {
      // As in Pioneer's velocity matching, cancel the error in one tick if the aligned engines can deliver it.
      // The allocator measures the remaining shortfall at the ship's actual heading.
      const speed = length(s.vel);
      const drive = this.propulsion;
      const mainAccel = drive.accelNow(s.propellant);
      let demand = Math.min(speed / dt, mainAccel + drive.rcsAccelNow(s.propellant));
      // Euler buys impulse at each tick's entry mass. Require enough exhaust
      // speed even if the entire remainder were spent at today's mass: m0*dv/fuel.
      // This is a physical lower bound on future impulse per tonne, because mass
      // cannot increase. It prevents inefficient RCS boost from using fuel needed
      // by a tightly funded main-only stop; no empirical reserve is introduced.
      const requiredVe = drive.massOf(s.propellant) * speed / s.propellant;
      const jetVe = drive.ratings.rcsExhaustVelocity;
      if (drive.exhaustVelocity > jetVe && requiredVe > jetVe) {
        const boostRatio = Math.max(0, 1 - requiredVe / drive.exhaustVelocity) / (requiredVe / jetVe - 1);
        demand = Math.min(demand, mainAccel * (1 + boostRatio));
      }
      accel = scale(s.vel, -demand / speed);
    }
    return this.propulsion.step(s, { accel, dampRotation: true }, dt);
  }

  estimate(s: HullState, goal: Goal, dt: number) {
    return this.pilot.estimate(this.view(s), goal, dt);
  }

  step(s: HullState, goal: Goal | null, dt: number, control?: CruiseLeg | null): HullStep {
    let command: VernierCommand = { accel: ZERO };
    if (goal) {
      const axialHeading = control && this.propulsion.rcsAccelNow(s.propellant) === 0 ? s.heading : undefined;
      command = limitCommand(control?.command ?? this.pilot.steer(this.view(s), goal, dt), s.vel, dt, control, axialHeading);
    }
    const delivered = this.propulsion.step(s, { ...command, dampRotation: true }, dt);
    if (this.pilot instanceof VernierBangBangPilot) this.pilot.RecordExit(delivered.state, dt);
    return delivered;
  }

  /** Optimistic upper bound: spend all propellant through the more efficient nozzle. */
  translationBudget(s: HullState): number {
    return Math.max(this.propulsion.deltaVLeft(s.propellant), this.propulsion.rcsDeltaVLeft(s.propellant));
  }

  withPilot(kind: ePilotKind): VernierFlight {
    return new VernierFlight(this.propulsion, createVernierPilot(kind));
  }

  clone(): VernierFlight {
    return new VernierFlight(this.propulsion, this.pilot.clone());
  }
}
