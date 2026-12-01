import type { HullState } from './flight/hull';
import type { Vec2 } from './vec';

export type OrderStatus = 'active' | 'done' | 'noPropellant' | 'insufficientDeltaV' | 'unverified';

/** Current own-ship telemetry consumed by the plot and the instruments. */
export interface WorldView {
  time: number;
  own: HullState;
  propellantCapacity: number;
  status: OrderStatus;
  phase: 'coast' | 'burn' | 'rotate';
  throttle: number;
  /** Share of the commanded acceleration the ship could not deliver on the last tick, 0 to 1. */
  saturation: number;
  /** Delivered RCS translation in the world frame, as a fraction of full duty. */
  actualVernierThrust?: Vec2;
}
