import { angleOf, type Vec2 } from '../../vec';
import { inertialAlignsAtEntry, inertialCoastTicks } from './actuator';
import { tolerances, type Goal, type LegEstimate } from '../flightPilot';
import { tryRocketBrake, type RocketBrake } from '../rocketBrake';
import type { InertialView } from './dynamics';

/** Certify the finite equal-impulse SIE brake against the actual mass recurrence.
 * Continuum delta-v remains useful elsewhere as an upper estimate, not this fuel certificate. */
export function inertialBrakeEstimate(view: InertialView, goal: Goal, dt: number, brake: RocketBrake): LegEstimate {
  let available = view.availableDeltaV ?? Infinity;
  if (view.exhaustVelocity !== undefined) {
    const powered = brake.ticks - brake.ticksBeforeBurn;
    const scale = powered * view.exhaustVelocity;
    available = -scale * Math.expm1(-available / scale);
  }
  let ticks = brake.ticks;
  if (brake.deltaV > available + tolerances(view, goal, dt).vel) {
    ticks = Infinity;
  }
  return { ticks, deltaV: brake.deltaV };
}

export function inertialRocketBrake(view: InertialView, goal: Goal, dt: number,
  scheduledWait?: number, scheduledTicks?: number): RocketBrake | null {
  function alignRetrograde(direction: Vec2): number {
    const bearing = angleOf(direction);
    // Preserve the booked entry ignition even if current reachability improves.
    // STOP's marker already includes the drift through every scheduled dark tick.
    if (scheduledWait !== undefined && inertialAlignsAtEntry(view, bearing, 0, scheduledWait, dt)) {
      return scheduledWait;
    }
    return inertialCoastTicks(view, bearing, 0, dt);
  }
  return tryRocketBrake(view, goal, dt, alignRetrograde, scheduledTicks);
}
