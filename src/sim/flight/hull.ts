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

/** The deterministic handoff passes the actuator's exact exit state back to
 * the helm. Copy scalar values so a later in-place change is observable.
 * Never compare the measured state to a planned trajectory this way. */
export function sampleHull(state: HullState, dt: number)
{
    return {
        x: state.pos.x, y: state.pos.y, vx: state.vel.x, vy: state.vel.y,
        heading: state.heading, spin: state.angVel, propellant: state.propellant, dt,
    } as const;
}

export type HullSample = ReturnType<typeof sampleHull>;

export function sameMotion(sample: HullSample, next: Omit<HullState, 'propellant'>, dt: number): boolean
{
    return sample.dt === dt && sample.x === next.pos.x && sample.y === next.pos.y
        && sample.vx === next.vel.x && sample.vy === next.vel.y
        && sample.heading === next.heading && sample.spin === next.angVel;
}

export function sameHull(sample: HullSample, next: HullState, dt: number): boolean
{
    return sample.propellant === next.propellant && sameMotion(sample, next, dt);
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
