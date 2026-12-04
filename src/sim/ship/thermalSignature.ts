import type { ShipBlueprint } from '../blueprints';
import { SENSOR_TUNING } from '../sensors/tuning';
import type { FlightState } from './flightState';

/** Jet power F·Ve/2 in MW, scaled by a calibrated receiver-band response (not bolometric IR). */
export function jetIntensity(thrust_kN: number, exhaustVelocity_kms: number, response = 1): number {
  return response * thrust_kN * exhaustVelocity_kms / (2 * SENSOR_TUNING.ir.referenceJetPower_MW);
}

/**
 * Applied main and RCS exhaust signatures. Flight telemetry already includes damage and the
 * RCS channel split; torque is signed, translation is a non-negative total bank fraction.
 * Thus turning with the main engine off still emits heat, without inventing a main stern cone.
 * Per-cycle plume responses are explicitly provisional until bandpass spectra are calibrated.
 */
export function propulsionIntensity(bp: ShipBlueprint,
  applied: Pick<FlightState, 'thrust' | 'rcsTranslation' | 'rcsTorque'>): { main: number; rcs: number } {
  const { engine, rcs } = bp.thruster;
  return {
    main: applied.thrust * jetIntensity(engine.thrust_kN, engine.exhaustVelocity_kms, engine.plumeResponse),
    rcs: (applied.rcsTranslation + Math.abs(applied.rcsTorque)) * jetIntensity(rcs.translationThrust_kN, rcs.exhaustVelocity_kms),
  };
}
