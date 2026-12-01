import { length, scale } from '../../vec';
import { impulseShortfall, type VectorCommand } from '../flightModel';
import type { MassLaw } from '../massLaws';
import type { VectorActuation, VectorState } from './physics';

/** Convert a desired mean acceleration into a bounded nozzle flow. Tank exhaustion is
 * deliberately left to physical propagation, so a partly funded tick retains its flow. */
export function allocateVectorActuation(
  state: VectorState, command: VectorCommand, dt: number, fullFlow: number, massLaw: MassLaw, exhaustVelocity: number,
): { actuation: VectorActuation; saturation: number } {
  const acceleration = length(command.accel);
  const initialMass = massLaw.massOf(state.propellant);
  const fullTickFuel = fullFlow * dt;
  // Default SIE evaluates F/m at the entry mass: invert that delivered impulse.
  const wantedFuel = initialMass * acceleration * dt / exhaustVelocity;
  const requestedFuel = Math.min(fullTickFuel, wantedFuel);
  let saturation = 0;
  if (state.propellant > 0 && wantedFuel > fullTickFuel) {
    saturation = impulseShortfall(acceleration * dt, exhaustVelocity * fullTickFuel / initialMass);
  }
  const fuelFlow = requestedFuel / dt;
  let force = { x: 0, y: 0 };
  if (acceleration > 0) force = scale(command.accel, fuelFlow * exhaustVelocity / acceleration);
  return { actuation: { force, fuelFlow }, saturation };
}
