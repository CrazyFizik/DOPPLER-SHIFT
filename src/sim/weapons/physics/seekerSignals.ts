import { KESTREL_BLUEPRINT } from '../../blueprints';
import { Signature, RadiansPerDegree, type ISignature } from '../../sensors/signals/Signature';
// What a torpedo's seeker components detect (TorpedoBlueprint.ts), by their own physics. The
// round's fitted receiver (Seeker.Sample) and the captain's shot model
// (weaponChoice.ts `seekerChance`) both read these, so the AI weighs a shot by what the round
// will actually do.
//
//   active      its own radar: the monostatic track equation of its transmitter, dwell and receiver.
//   semiActive  the launcher's LOCK dwell, reflected and heard on the seeker's own aperture: the
//               bistatic track equation (RadarEquation.BistaticTrackSnrPerM2).
//   An echo is detected once its mean SNR reaches SNR_REF, the single-look SNR at which a Swerling I
//   echo is detected even odds: the same reach the bridge shows for its own radar (`sees_km`). It is
//   a reach, not a draw: the seeker looks many times a second, so near that SNR it holds the echo.
//   All channels share a narrow cue and track field. Local loss permits a broader search.

import { RadarEquation, type IReceiver, type ITrackSet } from '../../sensors/radar/RadarEquation';
import type { IFireControlBlueprint } from '../../sensors/catalog/RadarBlueprints';
import { Detection } from '../../sensors/signals/Detection';
import { EmitterActivity } from '../../sensors/picture/EmitterActivity';
import { SensorTuning } from '../../sensors/SensorTuning';
import { angleOf, sub, wrapAngle, type Vec2 } from '../../vec';
import type { ActiveSeeker, AntiRadiationSeeker, InfraredSeeker, SemiActiveSeeker } from '../catalog/TorpedoBlueprint';

/** The SNR at which a seeker detects an echo (see above). */
export const SEEKER_SNR = Detection.ReferenceSnr;

/** Noise is received at the torpedo, including SARH; the launcher's receiver noise is separate. */
export function seekerNoise(receiver: IReceiver, pos: Vec2, bearing: number, others: readonly ISignature[], fov_deg: number): number {
  return 1 + RadarEquation.JammingTowards(receiver, pos, others, bearing, fov_deg * RadiansPerDegree);
}

/**
 * Deliberate RF salience in the existing ESM-normalized units, with inverse-square path loss.
 * Jammer power already includes its radiometer integration; do not mix its W/Hz density here or
 * integrate it again. This is detected RF salience, not a comparison of literal received watts.
 * Addressed FC is heard only by its specified receiver, as in ESM. DRFM echoes are not emitters.
 */
export function receivedRf(source: ISignature, receiverId: number, pos: Vec2): number {
  let power = 0;
  for (const transmission of source.transmissions ?? []) {
    if (!EmitterActivity.IsDeliberate(transmission.kind)
      || !Signature.ReachesReceiver(transmission, source.pos, receiverId, pos)) continue;
    power = Math.max(power, transmission.boresight?.receiverId === receiverId ? transmission.boresight.power : transmission.power);
  }
  // Hand-built signatures can omit transmissions, but a jammer density is never a power proxy.
  if (source.transmissions === undefined) power = Math.max(source.radar?.power ?? 0,
    source.directedRadar?.receiverId === receiverId ? source.directedRadar.power : 0);
  const offset = sub(source.pos, pos);
  return power / Math.max(1, offset.x * offset.x + offset.y * offset.y);
}

/**
 * Received deliberate RF relative to this weapon's own threshold: >= 1 is detectable.
 * Undo the signature's reference-distance normalization, then apply the fitted sensitivity.
 * The shipboard ESM instrument cap and launcher's receiver model do not constrain this seeker.
 * Noise-emitter integration is the existing shared intercept approximation, applied once.
 */
export function antiRadiationMargin(seeker: AntiRadiationSeeker, source: ISignature, receiverId: number, pos: Vec2): number {
  return receivedRf(source, receiverId, pos) * SensorTuning.esm.rangeRef_km ** 2
    * RadarEquation.EsmReceiverGain(seeker.sensitivity_dBm);
}

function activeSet(seeker: ActiveSeeker): ITrackSet {
  return { averagePower_kW: RadarEquation.AveragePower_kW(seeker.peakPower_kW, seeker.emission), dwell_s: seeker.dwell_s, band_GHz: seeker.emission.band_GHz,
    aperture_m2: seeker.aperture_m2, noiseTemperature_K: seeker.noiseTemperature_K, losses_dB: seeker.losses_dB };
}

/** The launcher's fire-control set as a track transmitter. */
function fireControlSet(fireControl: IFireControlBlueprint): ITrackSet {
  return { ...fireControl, band_GHz: fireControl.emission.band_GHz };
}

/** An active seeker's SNR on a target of `sigma_m2` at `range_km`. */
export function activeSnr(seeker: ActiveSeeker, sigma_m2: number, range_km: number): number {
  return RadarEquation.TrackSnrPerM2(activeSet(seeker), range_km) * sigma_m2;
}

/** Absent a measured echo, plan against the same standard corvette as the sensor reference trials. */
export function acquisitionRcs_m2(measured?: number): number {
  return measured !== undefined && Number.isFinite(measured) && measured > 0 ? measured : Signature.HullRcs(KESTREL_BLUEPRINT);
}

/** How far an active seeker detects a target of `sigma_m2`, km. */
export function activeReach_km(seeker: ActiveSeeker, sigma_m2: number): number {
  return (RadarEquation.TrackSnrPerM2(activeSet(seeker), 1) * sigma_m2 / SEEKER_SNR) ** 0.25;
}

/** A semi-active seeker's SNR on a target of `sigma_m2` lit by the LOCK at `illuminator_km` and heard at `range_km`. */
export function semiActiveSnr(seeker: SemiActiveSeeker, fireControl: IFireControlBlueprint, effectiveness: number, sigma_m2: number,
  illuminator_km: number, range_km: number): number {
  return RadarEquation.BistaticTrackSnrPerM2(fireControlSet(fireControl), seeker, illuminator_km, range_km, effectiveness) * sigma_m2;
}

/** How far a semi-active seeker detects a target of `sigma_m2` lit by the LOCK from `illuminator_km`, km. */
export function semiActiveReach_km(seeker: SemiActiveSeeker, fireControl: IFireControlBlueprint, effectiveness: number, sigma_m2: number,
  illuminator_km: number): number {
  return Math.sqrt(semiActiveSnr(seeker, fireControl, effectiveness, sigma_m2, illuminator_km, 1) / SEEKER_SNR);
}

/** Whether `object` lies within `fov_deg` of the receiver boresight. */
export function inView(fov_deg: number, from: Vec2, bearing: number, object: Vec2): boolean {
  return Math.abs(wrapAngle(angleOf(sub(object, from)) - bearing)) <= fov_deg * RadiansPerDegree;
}

/** How far a seeker of this fit picks up an infrared source of brightness `heat` (1: a full Kestrel plume), km. */
export function irPickupRange(infrared: InfraredSeeker | undefined, heat: number): number {
  return infrared ? infrared.range_km * Math.sqrt(Math.max(0, heat)) : 0;
}
