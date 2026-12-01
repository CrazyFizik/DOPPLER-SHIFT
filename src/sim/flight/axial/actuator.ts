import { angleOf, length, wrapAngle, type Vec2 } from '../../vec';
import type { MassLaw } from '../massLaws';
import { impulseShortfall } from '../flightModel';
import type { AxialActuation, AxialState } from './physics';

export interface AxialCommand {
  /** Desired world-frame mean acceleration; the actuator owns pointing and ignition. */
  accel: Vec2;
  /** Coast this tick if positive, while turning toward the requested burn direction. */
  ticks?: number;
  /** Optional next-tick nozzle bearing. Current thrust still follows the entry nose. */
  heading?: number;
}

/** Number of complete dark ticks needed before an entry-bearing burn.
 * Accumulating a half-turn adds at most pi/step roundings at heading magnitude pi.
 * Planning and ignition share this bound, limited to half a tick. */
export function rateLimitedCoastTicks(maxTurnRate: number, angle: number, dt: number): number {
  const turn = Math.abs(wrapAngle(angle));
  if (turn === 0) {
    return 0;
  }
  const step = maxTurnRate * dt;
  if (step <= 0) {
    return Infinity;
  }
  const roundoff = Math.min(step / 2, Math.PI / step * Math.PI * Number.EPSILON);
  if (turn <= roundoff) {
    return 0;
  }
  return Math.ceil((turn - roundoff) / step);
}

/** Allocate the uncharged rate-limited turn and main flow before physical propagation. */
export function allocateAxialActuation(
  state: AxialState, command: AxialCommand, dt: number, maxTurnRate: number, fullFlow: number, massLaw: MassLaw, exhaustVelocity: number,
): { actuation: AxialActuation; saturation: number } {
  let turn = 0;
  let acceleration = command.accel;
  const plannedCoast = command.ticks !== undefined && command.ticks > 0;
  let saturation = 0;
  if (length(acceleration) > 0 || command.heading !== undefined) {
    const direction = command.heading ?? angleOf(acceleration);
    const remaining = wrapAngle(direction - state.heading);
    turn = Math.sign(remaining) * Math.min(Math.abs(remaining), maxTurnRate * dt);
    // The numerical kick is at entry: a final slew tick cannot borrow its exit bearing.
    const burnError = wrapAngle(angleOf(acceleration) - state.heading);
    if (length(acceleration) > 0 && rateLimitedCoastTicks(maxTurnRate, burnError, dt) > 0) {
      acceleration = { x: 0, y: 0 };
      if (!plannedCoast && state.propellant > 0) {
        saturation = 1;
      }
    }
  }
  if (plannedCoast) {
    acceleration = { x: 0, y: 0 };
  }
  // This family owns its nozzle allocation. SIE samples the entry mass;
  // the scalar force follows the body axis in the physical kernel.
  const requestedAcceleration = length(acceleration);
  const initialMass = massLaw.massOf(state.propellant);
  const fullTickFuel = fullFlow * dt;
  const wantedFuel = initialMass * requestedAcceleration * dt / exhaustVelocity;
  const requestedFuel = Math.min(fullTickFuel, wantedFuel);
  if (state.propellant > 0 && wantedFuel > fullTickFuel) {
    const deliveredImpulse = exhaustVelocity * fullTickFuel / initialMass;
    saturation = Math.max(saturation, impulseShortfall(requestedAcceleration * dt, deliveredImpulse));
  }
  const fuelFlow = requestedFuel / dt;
  return {
    actuation: { turn, mainForce: fuelFlow * exhaustVelocity, fuelFlow },
    saturation,
  };
}
