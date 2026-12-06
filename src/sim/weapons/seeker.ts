// What a torpedo's seeker components detect (torpedoBlueprints.ts), by their own physics. The
// encounter's terminal phase (encounter.ts `acquire`) and the captain's shot model
// (weaponChoice.ts `seekerChance`) both read these, so the AI weighs a shot by what the round
// will actually do.
//
//   active      its own radar: the monostatic track equation of its transmitter, dwell and receiver.
//   semiActive  the launcher's LOCK dwell, reflected and heard on the seeker's own aperture: the
//               bistatic track equation (radarEquation.bistaticTrackSnrPerM2).
//   An echo is detected once its mean SNR reaches SNR_REF, the single-look SNR at which a Swerling I
//   echo is detected even odds: the same reach the bridge shows for its own radar (`sees_km`). It is
//   a reach, not a draw: the seeker looks many times a second, so near that SNR it holds the echo.
//   Every component looks within its field of view (`fov_deg`) of the line to its aim point.

import { averagePower_kW, bistaticTrackSnrPerM2, trackSnrPerM2, type TrackSet } from '../sensors/radarEquation';
import type { FireControlBlueprint } from '../sensors/radarBlueprints';
import { DEG, SNR_REF } from '../sensors/signature';
import { angleOf, sub, wrapAngle, type Vec2 } from '../vec';
import type { ActiveSeeker, SemiActiveSeeker } from './torpedoBlueprints';

/** The SNR at which a seeker detects an echo (see above). */
export const SEEKER_SNR = SNR_REF;

function activeSet(seeker: ActiveSeeker): TrackSet {
  return { averagePower_kW: averagePower_kW(seeker.peakPower_kW, seeker.emission), dwell_s: seeker.dwell_s, band_GHz: seeker.emission.band_GHz,
    aperture_m2: seeker.aperture_m2, noiseTemperature_K: seeker.noiseTemperature_K, losses_dB: seeker.losses_dB };
}

/** The launcher's fire-control set as a track transmitter. */
function fireControlSet(fireControl: FireControlBlueprint): TrackSet {
  return { ...fireControl, band_GHz: fireControl.emission.band_GHz };
}

/** An active seeker's SNR on a target of `sigma_m2` at `range_km`. */
export function activeSnr(seeker: ActiveSeeker, sigma_m2: number, range_km: number): number {
  return trackSnrPerM2(activeSet(seeker), range_km) * sigma_m2;
}

/** How far an active seeker detects a target of `sigma_m2`, km. */
export function activeReach_km(seeker: ActiveSeeker, sigma_m2: number): number {
  return (trackSnrPerM2(activeSet(seeker), 1) * sigma_m2 / SEEKER_SNR) ** 0.25;
}

/** A semi-active seeker's SNR on a target of `sigma_m2` lit by the LOCK at `illuminator_km` and heard at `range_km`. */
export function semiActiveSnr(seeker: SemiActiveSeeker, fireControl: FireControlBlueprint, effectiveness: number, sigma_m2: number,
  illuminator_km: number, range_km: number): number {
  return bistaticTrackSnrPerM2(fireControlSet(fireControl), seeker, illuminator_km, range_km, effectiveness) * sigma_m2;
}

/** How far a semi-active seeker detects a target of `sigma_m2` lit by the LOCK from `illuminator_km`, km. */
export function semiActiveReach_km(seeker: SemiActiveSeeker, fireControl: FireControlBlueprint, effectiveness: number, sigma_m2: number,
  illuminator_km: number): number {
  return Math.sqrt(semiActiveSnr(seeker, fireControl, effectiveness, sigma_m2, illuminator_km, 1) / SEEKER_SNR);
}

/** Whether `object` lies within `fov_deg` of the line from `from` to `aim`. */
export function inView(fov_deg: number, from: Vec2, aim: Vec2, object: Vec2): boolean {
  return Math.abs(wrapAngle(angleOf(sub(object, from)) - angleOf(sub(aim, from)))) <= fov_deg * DEG;
}
