// Passive sensors: they always work and give nothing away (docs/sensors/sensor-model.md §4, §5).
//   Passive radar — the echoes of other radars' pulses: a radar on anywhere lights every target
//                   for us too. Bistatic SNR = SNR_ref · R_ref⁴ / (R_it² · R_tr²) · P · σ · loss.
//   ESM           — the emitters themselves: radars and jammers, a bearing and the emitter type.
//   Wide-field IR — plumes and flares, deliberately half-blind: a coarse bearing every 10 s.
import { angleOf, fromAngle, length, sub, wrapAngle, type Vec2 } from '../vec';
import type { RadarPlot } from './radar';
import {
  crossSection, DEG, detectionProbability, esmSnr, gaussian, inBaffles, radialVelocity, SNR_REF, thresholdFor,
  type Signature, type SpectralClass,
} from './signature';
import { measureParams, type EmitterKind, type MeasuredParams } from './emission';
import { hasRecentSource, trackPosition, trackUncertainty, tracksOnBearing, type Track } from './tracker';
import { SENSOR_TUNING } from './tuning';

export type { EmitterKind } from './emission';

export interface BearingPlot {
  broadcastRole?: Signature['broadcastRole'];
  kind: 'esm' | 'ir';
  /** The object behind the plot: the truth side channel for tests and the dev view. The CMS never reads it. */
  objectId: number;
  bearing: number;
  /** Bearing error, radians. */
  err: number;
  /** ESM: the carrier Doppler, roughly; IR: none (0). km/s, positive opening. */
  radial: number;
  origin: Vec2;
  emitter: EmitterKind | 'plume';
  /** The intercept's or the heat source's SNR (a hand-built plot may leave it out). */
  snr?: number;
  /** ESM: the emitter's parameters as this intercept measured them (§5.2.1). */
  params?: MeasuredParams;
  /**
   * IR: the received intensity, relative to a full Kestrel plume at the IRST's reference range
   * (SNR 1), with its measurement noise; and the spectral class as read, right or not.
   */
  intensity?: number;
  spectral?: SpectralClass;
}

/** Bistatic SNR of target T lit by illuminator I and heard at receiver R. */
export function bistaticSnr(illuminatorToTarget: number, targetToReceiver: number, power: number, sigmaRatio: number): number {
  const ref = SENSOR_TUNING.radar.rangeRef_km;
  return SNR_REF * ref ** 4 / (illuminatorToTarget ** 2 * targetToReceiver ** 2) * power * sigmaRatio
    * SENSOR_TUNING.passive.bistaticLoss;
}

/**
 * Which of our tracks transmits the direct pulse heard on `bearing` (§5.3): the one ranged track,
 * seen by our own radar now, whose predicted bearing falls in the gate. None, or several on that
 * bearing: the illuminator's position is not known.
 */
function illuminatorTrack(tracks: readonly Track[], origin: Vec2, bearing: number, err: number, time: number): Track | undefined {
  const found = tracksOnBearing(tracks, origin, bearing, err, time, (track) => track.pos !== null && hasRecentSource(track, 'R', time));
  return found.length === 1 ? found[0] : undefined;
}

/**
 * Passive radar: each illuminator's frame lights every target once; we hear the echoes. All the
 * receiver measures is the echo's delay behind the illuminator's direct pulse, Δ = |I−T| + |T−R| −
 * |I−R|, and the echo's bearing u. A range needs the illuminator's position, and the receiver can
 * only use its own belief I′ of it: with a = I′ − R and K = Δ + |a|, the target lies at
 * r = (K² − |a|²) / 2(K − a·u) along u. An error in I′ moves every target that illuminator lights;
 * nothing tells the receiver the truth. So an echo is placed only for an illuminator whose position
 * we know independently of passive radar itself: charted (a NAV transmitter), or seen now by our own
 * radar, the one ranged track on the bearing its direct pulse comes from. Two illuminators known
 * only through each other's echoes would be circular reasoning; one heard only as a bearing gives
 * no ranges at all (§4.1).
 */
export function stepPassiveRadar(own: Signature, others: readonly Signature[], effectiveness: number, dt: number,
  random: () => number, tracks: readonly Track[], time: number): RadarPlot[] {
  const t = SENSOR_TUNING.radar;
  const threshold = thresholdFor(t.pfa);
  const plots: RadarPlot[] = [];
  for (const illuminator of others) {
    if (!illuminator.radar || illuminator.radar.power <= 0) continue;
    const charted = illuminator.broadcastRole === 'NAV';
    let held: Track | undefined;
    if (!charted) {
      // The direct pulse, as our receiver hears it: a bearing with the ESM's error.
      const direct = sub(illuminator.pos, own.pos);
      const snr = esmSnr(length(direct), illuminator.radar.power) * effectiveness;
      if (snr < 1) continue;
      const esm = SENSOR_TUNING.esm;
      const err = Math.hypot(esm.bearingFloor_deg, esm.bearingSigma_deg / Math.sqrt(snr)) * DEG;
      held = illuminatorTrack(tracks, own.pos, wrapAngle(angleOf(direct) + err * gaussian(random)), err, time);
      if (!held) continue;
    }
    const chance = dt / Math.max(illuminator.radar.frame_s, SENSOR_TUNING.passive.integration_s);
    let belief: { offset: Vec2; distance: number; err: number } | undefined;
    for (const target of others) {
      // Each illuminator lights every target once per its search frame; the receiver needs its
      // integration time to place an echo, so a fast-scanning illuminator does not flood it.
      if (target === illuminator || random() >= chance) continue;
      const toTarget = length(sub(target.pos, illuminator.pos));
      const offset = sub(target.pos, own.pos);
      const range = length(offset);
      if (toTarget === 0 || range === 0) continue;
      const perRcs = bistaticSnr(toTarget, range, illuminator.radar.power * effectiveness, 1);
      const snr = perRcs * crossSection(target, illuminator.pos);
      if (random() >= detectionProbability(snr, threshold)) continue;
      // The detector's excess over the threshold: exponential with the echo's mean power (Swerling I).
      const amplitude = threshold - (1 + snr) * Math.log(Math.max(random(), Number.MIN_VALUE));
      const pcl = SENSOR_TUNING.passive;
      // What is measured: the delay (as a path difference, with its noise) and the bearing.
      const delayErr = Math.hypot(pcl.accuracy_km, pcl.rangeResolution_km / Math.sqrt(2 * snr));
      const errBearing = Math.hypot(pcl.bearingAccuracy_deg * DEG, pcl.beamWidth_deg * DEG / (1.6 * Math.sqrt(2 * snr)));
      // An echo less than one resolution cell behind the direct pulse is lost in it: near the
      // baseline (forward scatter) the receiver cannot tell the two apart.
      const pathDifference = toTarget + range - length(sub(illuminator.pos, own.pos));
      if (pathDifference < pcl.rangeResolution_km) continue;
      const delay = pathDifference + delayErr * gaussian(random);
      const bearing = wrapAngle(angleOf(offset) + errBearing * gaussian(random));
      // Solved with our belief of where the illuminator is, not where it is.
      const u = fromAngle(bearing, 1);
      if (!belief) {
        const offset = sub(held ? trackPosition(held, time)! : illuminator.pos, own.pos);
        belief = { offset, distance: length(offset), err: held ? trackUncertainty(held, time) : 0 };
      }
      const a = belief.offset;
      const k = delay + belief.distance;
      const denominator = 2 * (k - (a.x * u.x + a.y * u.y));
      if (denominator <= 0) continue;
      const measured = (k * k - (a.x * a.x + a.y * a.y)) / denominator;
      if (!(measured > 0)) continue;
      // Linearised error propagation through the bistatic solution R = (k² − a²) / 2(k − a·u):
      // the delay, the bearing and our belief of the illuminator. Near the baseline k − a·u is
      // small and the range is ill-conditioned: the plot says so instead of claiming a firm range.
      const slack = k - (a.x * u.x + a.y * u.y);
      const across = { x: -u.y, y: u.x };
      const aHat = { x: a.x / Math.max(belief.distance, 1e-9), y: a.y / Math.max(belief.distance, 1e-9) };
      const gradA = {
        x: ((k - measured) * aHat.x - a.x + measured * u.x) / slack,
        y: ((k - measured) * aHat.y - a.y + measured * u.y) / slack,
      };
      const errAlong = Math.hypot(
        delayErr * (k - measured) / slack,
        errBearing * measured * (a.x * across.x + a.y * across.y) / slack,
        belief.err * length(gradA),
      );
      const errRadial = pcl.velocityResolution_kms / Math.sqrt(2 * snr);
      const pos = fromAngle(bearing, measured);
      plots.push({
        kind: 'passive', objectId: target.id, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y },
        radial: radialVelocity(own, target) + errRadial * gaussian(random), errRadial,
        bearing, range: measured, errAlong, errCross: measured * errBearing, snr, amplitude, perRcs,
        accuracy_km: Math.hypot(pcl.accuracy_km, range * pcl.bearingAccuracy_deg * DEG), refinement: pcl.refinement,
      });
    }
  }
  return plots;
}

/**
 * ESM: an intercept of every transmission heard above SNR 1, outside our baffles (§4): its bearing,
 * a rough radial speed from the carrier Doppler, and its parameters as measured (§5.2.1). A
 * transmitting ship gives one intercept per emitter: its radar, its LOCK on us, its jammer, an
 * IFF burst.
 */
export function stepEsm(own: Signature, others: readonly Signature[], effectiveness: number,
  random: () => number): BearingPlot[] {
  const plots: BearingPlot[] = [];
  const esm = SENSOR_TUNING.esm;
  for (const emitter of others) {
    const transmissions = emitter.transmissions;
    if (!transmissions || transmissions.length === 0) continue;
    const offset = sub(emitter.pos, own.pos);
    const range = length(offset);
    const bearing = angleOf(offset);
    if (inBaffles(own, bearing)) continue;
    for (const transmission of transmissions) {
      if (transmission.receiverId !== undefined && transmission.receiverId !== own.id) continue;
      const snr = esmSnr(range, transmission.power) * effectiveness;
      if (snr < 1) continue;
      const err = Math.hypot(esm.bearingFloor_deg, esm.bearingSigma_deg / Math.sqrt(snr)) * DEG;
      plots.push({
        kind: 'esm', objectId: emitter.id, broadcastRole: emitter.broadcastRole, bearing: wrapAngle(bearing + err * gaussian(random)), err,
        radial: radialVelocity(own, emitter) + esm.radialSigma_kms * gaussian(random), origin: { ...own.pos }, emitter: transmission.kind,
        snr, params: measureParams(transmission.params, snr, random),
      });
    }
  }
  return plots;
}

/** The spectral classes IRST tells apart; a misread falls on one of the others. */
const SPECTRA: readonly SpectralClass[] = ['ntr', 'chemical', 'flare', 'radiator'];

/** Wide-field IR: plumes and flares, Pd = 1 − exp(−SNR), SNR = I·(R_ir/R)², a fixed coarse bearing (§5). */
export function stepInfrared(own: Signature, others: readonly Signature[], effectiveness: number,
  random: () => number): BearingPlot[] {
  const plots: BearingPlot[] = [];
  const err = SENSOR_TUNING.ir.bearingSigma_deg * DEG;
  for (const source of others) {
    if (source.ir <= 0) continue;
    const offset = sub(source.pos, own.pos);
    const ratio = SENSOR_TUNING.ir.rangeRef_km / length(offset);
    const snr = source.ir * ratio * ratio * effectiveness;
    const bearing = angleOf(offset);
    if (inBaffles(own, bearing) || random() >= 1 - Math.exp(-snr)) continue;
    const ir = SENSOR_TUNING.ir;
    // The intensity as received, with its noise; the spectrum read right more often the brighter it is.
    const intensity = Math.max(0, snr * (1 + ir.intensitySigma / Math.sqrt(snr) * gaussian(random)));
    const truth = source.irClass ?? 'radiator';
    const spectral = random() < 1 - Math.exp(-snr / ir.spectralSnr) ? truth : SPECTRA[Math.floor(random() * SPECTRA.length)];
    plots.push({
      kind: 'ir', objectId: source.id, bearing: wrapAngle(bearing + err * gaussian(random)), err, radial: 0,
      origin: { ...own.pos }, emitter: 'plume', snr, intensity, spectral,
    });
  }
  return plots;
}
