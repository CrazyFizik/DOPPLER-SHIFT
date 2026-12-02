// Passive sensors: they always work and give nothing away (docs/sensors/sensor-model.md §4, §5).
//   Passive radar — the echoes of other radars' pulses: a radar on anywhere lights every target
//                   for us too. Bistatic SNR = SNR_ref · R_ref⁴ / (R_it² · R_tr²) · P · σ · loss.
//   ESM           — the emitters themselves: radars and jammers, a bearing and the emitter type.
//   Wide-field IR — plumes and flares, deliberately half-blind: a coarse bearing every 10 s.
import { angleOf, fromAngle, length, sub, wrapAngle, type Vec2 } from '../vec';
import type { RadarPlot } from './radar';
import {
  crossSection, DEG, detectionProbability, esmSnr, gaussian, inBaffles, radialVelocity, SNR_REF, thresholdFor,
  type Signature,
} from './signature';
import { hasRecentSource, trackPosition, trackUncertainty, type Track } from './tracker';
import { SENSOR_TUNING } from './tuning';

export type EmitterKind = 'radar' | 'jammer';

export interface BearingPlot {
  broadcastRole?: Signature['broadcastRole'];
  kind: 'esm' | 'ir';
  objectId: number;
  bearing: number;
  /** Bearing error, radians. */
  err: number;
  /** ESM: the carrier Doppler, roughly; IR: none (0). km/s, positive opening. */
  radial: number;
  origin: Vec2;
  emitter: EmitterKind | 'plume';
}

/** Bistatic SNR of target T lit by illuminator I and heard at receiver R. */
export function bistaticSnr(illuminatorToTarget: number, targetToReceiver: number, power: number, sigmaRatio: number): number {
  const ref = SENSOR_TUNING.radar.rangeRef_km;
  return SNR_REF * ref ** 4 / (illuminatorToTarget ** 2 * targetToReceiver ** 2) * power * sigmaRatio
    * SENSOR_TUNING.passive.bistaticLoss;
}

/**
 * Passive radar: each illuminator's frame lights every target once; we hear the echoes. All the
 * receiver measures is the echo's delay behind the illuminator's direct pulse, Δ = |I−T| + |T−R| −
 * |I−R|, and the echo's bearing u. A range needs the illuminator's position, and the receiver can
 * only use its own belief I′ of it: with a = I′ − R and K = Δ + |a|, the target lies at
 * r = (K² − |a|²) / 2(K − a·u) along u. An error in I′ moves every target that illuminator lights;
 * nothing tells the receiver the truth. So an echo is placed only for an illuminator whose position
 * we know independently of passive radar itself: charted (a NAV transmitter), or seen now by our own
 * radar. Two illuminators known only through each other's echoes would be circular reasoning; one
 * heard only as a bearing gives no ranges at all (§4.1).
 */
export function stepPassiveRadar(own: Signature, others: readonly Signature[], effectiveness: number, dt: number,
  random: () => number, tracksByKey: ReadonlyMap<number, Track>, time: number): RadarPlot[] {
  const t = SENSOR_TUNING.radar;
  const threshold = thresholdFor(t.pfa);
  const plots: RadarPlot[] = [];
  for (const illuminator of others) {
    if (!illuminator.radar || illuminator.radar.power <= 0) continue;
    const charted = illuminator.broadcastRole === 'NAV';
    const held = charted ? undefined : tracksByKey.get(illuminator.id);
    if (!charted && (!held || held.pos === null || held.status === 'lost' || !hasRecentSource(held, 'R', time))) continue;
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
      const snr = bistaticSnr(toTarget, range, illuminator.radar.power * effectiveness, crossSection(target, illuminator.pos));
      if (random() >= detectionProbability(snr, threshold)) continue;
      const pcl = SENSOR_TUNING.passive;
      // What is measured: the delay (as a path difference, with its noise) and the bearing.
      const delayErr = Math.hypot(pcl.accuracy_km, pcl.rangeResolution_km / Math.sqrt(2 * snr));
      const errBearing = Math.hypot(pcl.bearingAccuracy_deg * DEG, pcl.beamWidth_deg * DEG / (1.6 * Math.sqrt(2 * snr)));
      const delay = toTarget + range - length(sub(illuminator.pos, own.pos)) + delayErr * gaussian(random);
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
      const errAlong = Math.hypot(delayErr, belief.err);
      const pos = fromAngle(bearing, measured);
      plots.push({
        kind: 'passive', objectId: target.id, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y },
        radial: radialVelocity(own, target) + pcl.velocityResolution_kms / Math.sqrt(2 * snr) * gaussian(random),
        bearing, range: measured, errAlong, errCross: measured * errBearing, snr,
        accuracy_km: Math.hypot(pcl.accuracy_km, range * pcl.bearingAccuracy_deg * DEG), refinement: pcl.refinement,
      });
    }
  }
  return plots;
}

/** ESM: a bearing to every radar and jammer heard above SNR 1, outside our baffles (§4). */
export function stepEsm(own: Signature, others: readonly Signature[], effectiveness: number,
  random: () => number): BearingPlot[] {
  const plots: BearingPlot[] = [];
  for (const emitter of others) {
    const directed = emitter.directedRadar;
    const radarPower = Math.max(emitter.radar?.power ?? 0, directed?.receiverId === own.id ? directed.power : 0);
    const power = Math.max(radarPower, emitter.jammer);
    if (power <= 0) continue;
    const offset = sub(emitter.pos, own.pos);
    const snr = esmSnr(length(offset), power) * effectiveness;
    const bearing = angleOf(offset);
    if (snr < 1 || inBaffles(own, bearing)) continue;
    const esm = SENSOR_TUNING.esm;
    const err = Math.hypot(esm.bearingFloor_deg, esm.bearingSigma_deg / Math.sqrt(snr)) * DEG;
    plots.push({
      kind: 'esm', objectId: emitter.id, broadcastRole: emitter.broadcastRole, bearing: wrapAngle(bearing + err * gaussian(random)), err,
      radial: radialVelocity(own, emitter) + esm.radialSigma_kms * gaussian(random), origin: { ...own.pos }, emitter: emitter.jammer >= radarPower ? 'jammer' : 'radar',
    });
  }
  return plots;
}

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
    plots.push({
      kind: 'ir', objectId: source.id, bearing: wrapAngle(bearing + err * gaussian(random)), err, radial: 0,
      origin: { ...own.pos }, emitter: 'plume',
    });
  }
  return plots;
}
