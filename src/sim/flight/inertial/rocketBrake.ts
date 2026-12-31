import { angleOf, type Vec2 } from '../../vec';
import { inertialAlignsAtEntry, inertialCoastTicks } from './actuator';
import type { Goal } from '../flightPilot';
import { tryRocketBrake, type RocketBrake } from '../rocketBrake';
import type { InertialView } from './dynamics';

// M5/M6 rotation is uncharged. A verified ignition therefore has the
// same discrete fuel cost as on the vector and rate-limited families.
export { rocketBrakeEstimate as inertialBrakeEstimate } from '../rocketBrake';

export function inertialRocketBrake(view: InertialView, goal: Goal, dt: number,
  scheduledWait?: number, scheduledTicks?: number): RocketBrake | null {
  function alignRetrograde(direction: Vec2): number {
    const bearing = angleOf(direction);
    // Preserve the booked entry ignition even if current reachability improves.
    // STOP's marker already includes the drift through every scheduled dark tick.
    const wait = goal.brake?.wait ?? scheduledWait;
    if (wait !== undefined && inertialAlignsAtEntry(view, bearing, 0, wait, dt)) {
      return wait;
    }
    return inertialCoastTicks(view, bearing, 0, dt);
  }
  return tryRocketBrake(view, goal, dt, alignRetrograde, scheduledTicks);
}
