import type { Vec2 } from '../vec';

export interface VectorCommand {
  /** Desired mean acceleration in the world frame, km/s². */
  accel: Vec2;
}

export interface FlightStep<State> {
  state: State;
  /** Mean thrust over this step as a fraction of the drive rating. */
  throttle: number;
  /**
   * Fraction of the requested impulse beyond the actuator limit on this tick (0–1).
   * An unplanned axial burn before alignment counts as a full shortfall. The vernier hull
   * compares demand with its directional thrust envelope before reserving fuel for damping.
   * Scheduled turns and an empty tank are reported separately.
   */
  saturation?: number;
}

/** Shortfall of a tick whose requested impulse exceeds the full-thrust tick. */
export function impulseShortfall(requested: number, delivered: number): number {
  if (!(requested > 0) || delivered >= requested) {
    return 0;
  }
  return 1 - delivered / requested;
}

/** Each model defines the physical state it advances and the commands it accepts. */
export abstract class FlightModel<State, Command> {
  abstract step(state: State, command: Command, dt: number): FlightStep<State>;
}
