import { angleOf, type Vec2 } from '../../vec';
import type { Goal } from '../flightPilot';
import { tryRocketBrake, type RocketBrake } from '../rocketBrake';
import { rateLimitedCoastTicks, type RateLimitedView } from './dynamics';

/** Drift while the axial drive turns to retrograde, then brake with equal SIE impulses. */
export function axialRocketBrake(view: RateLimitedView, goal: Goal, dt: number, scheduledTicks = 0): RocketBrake | null {
  function align(direction: Vec2): number {
    const earliest = rateLimitedCoastTicks(view.turnRate, angleOf(direction) - view.heading, dt);
    return Math.max(earliest, goal.brake?.wait ?? 0);
  }
  return tryRocketBrake(view, goal, dt, align, scheduledTicks);
}
