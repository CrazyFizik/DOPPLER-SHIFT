import type { Vec2 } from '../vec';

export interface HullState {
  pos: Vec2;
  vel: Vec2;
  /** Nose direction (axial thrust) or the last thrust direction (vector thrust), rad. */
  heading: number;
  /** Propellant left, t. */
  propellant: number;
  /** Nose turn rate, rad/s: the state of a hull with angular inertia, 0 for the others. */
  angVel: number;
}

/** Propellant actually consumed during one step, in tonnes. */
export interface FuelUsed {
  main: number;
  rcsTranslation: number;
  rcsRotation: number;
}

export interface HullStep {
  state: HullState;
  /** Mean thrust over the tick as a fraction of full thrust. */
  throttle: number;
  /** Share of the commanded acceleration the hull could not deliver (see FlightStep). */
  saturation?: number;
  rcsTranslation?: number;
  rcsTorque?: number;
  rcsVector?: Vec2;
  fuelUsed?: FuelUsed;
}
