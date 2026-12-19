import type { ShipBlueprint } from '../blueprints';
import { eSpectralClass } from '../sensors/enums';
import { InfraredBand } from '../sensors/InfraredBand';
import { SENSOR_TUNING } from '../sensors/tuning';
import type { FlightState } from './flightState';

/** Stefan–Boltzmann constant, W m⁻² K⁻⁴. */
const STEFAN_BOLTZMANN = 5.670374419e-8;

/**
 * Natural matter's infrared intensity in the reference band: a grey body's power, S ε σ T⁴ over its
 * radiating surface S, at the Body colour temperature, read on the radiator scale
 * (`ir.radiator_perMW`) for the share of its power the reference band collects against a
 * radiator's (Planck's law, InfraredBand).
 */
export function greyBodyIntensity(surface_m2: number): number {
  const ir = SENSOR_TUNING.ir;
  const temperature = ir.colorTemperature_K[eSpectralClass.Body];
  const power_MW = surface_m2 * ir.bodyEmissivity * STEFAN_BOLTZMANN * temperature ** 4 / 1e6;
  const colour = InfraredBand.Fraction(temperature, ir.referenceBand_um)
    / InfraredBand.Fraction(ir.colorTemperature_K[eSpectralClass.Radiator], ir.referenceBand_um);
  return power_MW * colour * ir.radiator_perMW;
}

/** A large body's intensity: a sphere radiates from its whole surface, 4πR². */
export function bodyIntensity(radius_km: number): number {
  return greyBodyIntensity(4 * Math.PI * (radius_km * 1_000) ** 2);
}

/**
 * An optically thin dust cloud's intensity: each grain radiates from its whole surface, four times
 * its cross-section, so the cloud from four times its total dust cross-section `dust_m2`.
 */
export function dustIntensity(dust_m2: number): number {
  return greyBodyIntensity(4 * dust_m2);
}

/** Jet power F·Ve/2 in MW, scaled by a calibrated receiver-band response (not bolometric IR). */
export function jetIntensity(thrust_kN: number, exhaustVelocity_kms: number, response = 1): number {
  return response * thrust_kN * exhaustVelocity_kms / (2 * SENSOR_TUNING.ir.referenceJetPower_MW);
}

/**
 * The applied main thrust includes the force loss. The exhaust factor separately accounts for
 * the damaged engine's lower exhaust velocity. RCS torque is signed and translation is unsigned.
 * Thus turning with the main engine off still emits heat, without inventing a main stern cone.
 * Per-cycle plume responses are explicitly provisional until bandpass spectra are calibrated.
 */
export function propulsionIntensity(bp: ShipBlueprint,
  applied: Pick<FlightState, 'thrust' | 'exhaustFactor' | 'rcsTranslation' | 'rcsTorque'>): { main: number; rcs: number } {
  const { engine, rcs } = bp.thruster;
  const exhaustVelocity_kms = engine.exhaustVelocity_kms * applied.exhaustFactor;
  return {
    main: applied.thrust * jetIntensity(engine.thrust_kN, exhaustVelocity_kms, engine.plumeResponse),
    rcs: (applied.rcsTranslation + Math.abs(applied.rcsTorque)) * jetIntensity(rcs.translationThrust_kN, rcs.exhaustVelocity_kms),
  };
}
