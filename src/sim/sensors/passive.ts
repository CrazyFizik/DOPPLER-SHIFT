// Passive receivers need no deliberate transmission (§4, §5); equipment leakage is modeled
// separately by the ship snapshot, and receiver effectiveness determines their availability.
//   Passive radar — other radars' echoes, ranged only when the illuminator is independently known.
//                   Bistatic SNR from the illuminator's search energy per steradian (radarEquation.ts).
//   ESM           — the emitters themselves: radars and jammers, a bearing and the emitter type.
//   Wide-field IR — plumes and flares: a staring array integrated over seconds, a bearing every second.
import { add, angleOf, dot, fromAngle, length, normalize, scale, sub, wrapAngle, type Vec2 } from '../vec';
import type { RadarPlot } from './radar';
import { crossSection, DEG, detectionProbability, esmSnr, gaussian, inBaffles, irCorrelation, radialVelocity, thresholdFor, type Signature } from './signature';
import { bistaticSnrPerM2, rfReceiverMargin } from './radarEquation';
import { measureParams } from './emission';
import { bearingCandidates, hasRecentSource, onBearing, trackPosition, trackUncertainty, trackVelocity, trackVelocityVariance, type BearingCandidate, type Track } from './tracker';
import type { BearingPlot, VelocityProjection } from './observation';
import { SENSOR_TUNING } from './tuning';
import { SENSOR_UNITS, type PclDirectReceiver } from './sensorSuite';
import { eSpectralClass, eBroadcastRole, eBearingSensor, eRangeSensor, eTrackSource } from './enums';

export { type BearingPlot } from './observation';

/**
 * Which of our tracks transmits the direct pulse heard on `bearing` (§5.3): the one ranged track,
 * seen by our own radar now, whose predicted bearing falls in the gate. None, or several on that
 * bearing: the illuminator's position is not known.
 */
function illuminatorTrack(candidates: readonly BearingCandidate[], bearing: number, err: number): Track | undefined {
  const found = onBearing(candidates, bearing, err);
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
  random: () => number, tracks: readonly Track[], time: number,
  directReceiver: PclDirectReceiver = SENSOR_UNITS.pcl77.directReceiver!): RadarPlot[] {
  if (effectiveness <= 0) return [];
  const t = SENSOR_TUNING.radar;
  const threshold = thresholdFor(t.pfa);
  const plots: RadarPlot[] = [];
  // The tracks a direct pulse may come from: ranged, seen by our own radar. Nothing here changes them.
  let lit: BearingCandidate[] | undefined;
  for (const [look, illuminator] of others.entries()) {
    if (!illuminator.radar || illuminator.radar.power <= 0) continue;
    const charted = illuminator.broadcastRole === eBroadcastRole.Nav;
    let held: Track | undefined;
    if (!charted) {
      // PCL's own direct-pulse channel supplies the reference bearing independently of ESM.
      const direct = sub(illuminator.pos, own.pos);
      const snr = rfReceiverMargin(length(direct), illuminator.radar.power, directReceiver) * effectiveness;
      if (snr < 1) continue;
      const err = Math.hypot(directReceiver.bearingFloor_deg, directReceiver.bearingSigma_deg / Math.sqrt(snr)) * DEG;
      lit ??= bearingCandidates(tracks, own.pos, time, (track) => track.pos !== null && hasRecentSource(track, eTrackSource.Radar, time));
      held = illuminatorTrack(lit, wrapAngle(angleOf(direct) + err * gaussian(random)), err);
      if (!held) continue;
    }
    const chance = dt / Math.max(illuminator.radar.frame_s, SENSOR_TUNING.passive.integration_s);
    let belief: { offset: Vec2; distance: number; err: number; velocity: Vec2; velocityVariance: number } | undefined;
    for (const target of others) {
      // Each illuminator lights every target once per its search frame; the receiver needs its
      // integration time to place an echo, so a fast-scanning illuminator does not flood it.
      if (target === illuminator || random() >= chance) continue;
      const toTarget = length(sub(target.pos, illuminator.pos));
      const offset = sub(target.pos, own.pos);
      const range = length(offset);
      if (toTarget === 0 || range === 0) continue;
      const perRcs = bistaticSnrPerM2(illuminator.radar, toTarget, range, effectiveness);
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
        belief = { offset, distance: length(offset), err: held ? trackUncertainty(held, time) : 0,
          velocity: held ? trackVelocity(held) : illuminator.vel,
          velocityVariance: held ? trackVelocityVariance(held, time) : 0 };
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
      const pos = fromAngle(bearing, measured);
      // Coherent PCL measures the echo's path-rate relative to the direct signal, not receiver RV:
      // Δdot = (n_IT+n_RT)·v_T − (n_IT+n_RI)·v_I − (n_RT−n_RI)·v_R.
      const nIt = normalize(sub(target.pos, illuminator.pos));
      const nRt = normalize(offset);
      const nRi = normalize(sub(illuminator.pos, own.pos));
      const rateError = pcl.velocityResolution_kms / Math.sqrt(2 * snr);
      const pathRate = dot(add(nIt, nRt), target.vel) - dot(add(nIt, nRi), illuminator.vel)
        - dot(sub(nRt, nRi), own.vel) + rateError * gaussian(random);
      // Correct using only the held illuminator estimate (or a charted transmitter's ephemeris).
      const toTargetEstimate = sub(pos, belief.offset);
      const pathEstimate = length(toTargetEstimate);
      const it = normalize(toTargetEstimate);
      const ri = normalize(belief.offset);
      const projectionAxis = add(it, u);
      const gain = length(projectionAxis);
      let velocityProjection: VelocityProjection | undefined;
      if (gain > 1e-6 && pathEstimate > 1 && belief.distance > 1) {
        const illuminatorAxis = add(it, ri);
        const receiverAxis = sub(u, ri);
        const positionError = Math.hypot(errAlong, measured * errBearing);
        const angularError = positionError / pathEstimate + positionError / measured
          + belief.err / pathEstimate + belief.err / belief.distance;
        const value = (pathRate + dot(illuminatorAxis, belief.velocity) + dot(receiverAxis, own.vel)) / gain;
        // A unique independent radar track may supply motion uncertainty, never a truth tag. If
        // unknown, use the nominal speed spread expanded by the measured component, not a speed cap.
        const measuredPosition = add(own.pos, pos);
        lit ??= bearingCandidates(tracks, own.pos, time, (track) => track.pos !== null && hasRecentSource(track, eTrackSource.Radar, time));
        const independent = onBearing(lit, bearing, errBearing).filter((candidate) => {
          const at = trackPosition(candidate, time)!;
          const sigma = Math.hypot(trackUncertainty(candidate, time), positionError);
          return length(sub(at, measuredPosition)) <= Math.sqrt(SENSOR_TUNING.tracker.gatePosition) * sigma;
        });
        const heldMotion = independent.length === 1 ? independent[0] : undefined;
        const speed = Math.max(SENSOR_TUNING.tracker.unobservedSpeedSigma_kms, Math.abs(value),
          heldMotion ? length(trackVelocity(heldMotion)) + 3 * Math.sqrt(2 * trackVelocityVariance(heldMotion, time)) : 0);
        const geometryError = angularError * (speed + length(belief.velocity) + length(own.vel));
        velocityProjection = {
          axis: scale(projectionAxis, 1 / gain),
          value,
          error: Math.hypot(rateError, Math.sqrt(belief.velocityVariance) * length(illuminatorAxis), geometryError) / gain,
        };
      }
      plots.push({
        kind: eRangeSensor.Passive, look, objectId: target.id, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y },
        velocityProjection,
        bearing, range: measured, errAlong, errCross: measured * errBearing, snr, amplitude,
        perRcs: bistaticSnrPerM2(illuminator.radar, Math.max(1, pathEstimate), measured, effectiveness),
        accuracy_km: Math.hypot(pcl.accuracy_km, measured * pcl.bearingAccuracy_deg * DEG), refinement: pcl.refinement,
      });
    }
  }
  return plots;
}

/**
 * ESM: an intercept of every transmission heard above SNR 1, outside our baffles (§4): its bearing,
 * a rough radial speed from the carrier Doppler, and its parameters as measured (§5.2.1). A
 * transmitting ship gives one intercept per emitter: its radar, its LOCK on us, its jammer, an
 * IFF burst. `effectiveness` includes the receiver's fitted threshold gain; 1 is the isolated
 * healthy reference receiver. The same scale accompanies the reports into amplitude association.
 */
export function stepEsm(own: Signature, others: readonly Signature[], effectiveness: number,
  random: () => number): BearingPlot[] {
  if (effectiveness <= 0) return [];
  const plots: BearingPlot[] = [];
  const esm = SENSOR_TUNING.esm;
  for (const emitter of others) {
    const transmissions = emitter.transmissions;
    if (!transmissions || transmissions.length === 0) continue;
    const offset = sub(emitter.pos, own.pos);
    const range = length(offset);
    if (range === 0) continue;
    const bearing = angleOf(offset);
    if (inBaffles(own, bearing)) continue;
    for (const transmission of transmissions) {
      if (transmission.receiverId !== undefined && transmission.receiverId !== own.id) continue;
      const power = transmission.boresight?.receiverId === own.id ? transmission.boresight.power : transmission.power;
      const snr = esmSnr(range, power) * effectiveness;
      if (snr < 1) continue;
      const err = Math.hypot(esm.bearingFloor_deg, esm.bearingSigma_deg / Math.sqrt(snr)) * DEG;
      plots.push({
        kind: eBearingSensor.Esm, objectId: emitter.id, broadcastRole: emitter.broadcastRole, bearing: wrapAngle(bearing + err * gaussian(random)), err,
        radial: radialVelocity(own, emitter) + esm.radialSigma_kms * gaussian(random), origin: { ...own.pos }, emitter: transmission.kind,
        snr, params: measureParams(transmission.params, snr, random),
      });
    }
  }
  return plots;
}

/** The spectral classes IRST tells apart; a misread falls on one of the others. */
const SPECTRA: readonly eSpectralClass[] = [eSpectralClass.Ntr, eSpectralClass.Fusion, eSpectralClass.Chemical, eSpectralClass.Flare, eSpectralClass.Radiator];

/**
 * The IRST's integration, kept between looks: for each spot it sees, the moving average of its
 * frames (`signal`, in SNR units, noise σ 1) and of its centroid's error (`bearing`, in units of
 * that look's σ). Keyed by the spot's brightest source; a spot not seen on a look is dropped.
 */
export interface IrstMemory { spots: Map<number, { signal: number; bearing: number }> }

export function createIrstMemory(): IrstMemory {
  return { spots: new Map() };
}

/**
 * Wide-field IR (§5.1): a staring array whose noise is the star field. Each spot's signal is
 * averaged over `integration_s` (an exponential moving average, so frame noise and the centroid's
 * error wander over seconds instead of jumping every look). The look reports a spot whose averaged
 * signal clears `detectionSnr` (5σ): Pd = Φ(SNR − 5), and nothing fainter ever makes a plot.
 * SNR = I·(R_ir/R)², bearing σ = 1°/SNR (the 1° cell, centroided), never better than the floor.
 * Sources in one resolution cell are one spot (`resolution_deg`): a cold hull beside a burning one
 * adds its little heat to that spot and gives no plot of its own. The spot's centroid is no better
 * than the intensity-weighted spread of its sources (two equal ones 0.8° apart: 0.4°). Without `memory` every look
 * starts from the stationary average, as a sensor that has stared at the sky all along.
 */
export function stepInfrared(own: Signature, others: readonly Signature[], effectiveness: number,
  random: () => number, memory: IrstMemory = createIrstMemory()): BearingPlot[] {
  if (effectiveness <= 0) {
    memory.spots.clear();
    return [];
  }
  const plots: BearingPlot[] = [];
  const ir = SENSOR_TUNING.ir;
  const seen: { index: number; source: Signature; bearing: number; snr: number }[] = [];
  others.forEach((source, index) => {
    if (source.ir <= 0) return;
    const offset = sub(source.pos, own.pos);
    const range = length(offset);
    if (range === 0) return;
    const ratio = ir.rangeRef_km / range;
    const bearing = angleOf(offset);
    if (inBaffles(own, bearing)) return;
    seen.push({ index, source, bearing, snr: source.ir * ratio * ratio * effectiveness });
  });
  // Each spot grows from its brightest source; a dimmer one inside its cell joins it.
  const spots: { index: number; source: Signature; bearing: number; snr: number; weighted: number; moment: number }[] = [];
  for (const item of [...seen].sort((a, b) => b.snr - a.snr || a.index - b.index)) {
    const spot = spots.find((candidate) => Math.abs(wrapAngle(item.bearing - candidate.bearing)) < ir.resolution_deg * DEG);
    if (spot) {
      const offset = wrapAngle(item.bearing - spot.bearing);
      spot.weighted += item.snr * offset;
      spot.moment += item.snr * offset * offset;
      spot.snr += item.snr;
    } else spots.push({ ...item, weighted: 0, moment: 0 });
  }
  // One look's weight in the average is 1 − ρ; a frame's noise is scaled so the average's is 1.
  const rho = irCorrelation();
  const frameNoise = Math.sqrt((1 + rho) / (1 - rho));
  const kept = new Map<number, { signal: number; bearing: number }>();
  // In the order the sources come, so a sky without merged spots draws the same random numbers.
  for (const spot of spots.sort((a, b) => a.index - b.index)) {
    const snr = spot.snr;
    const before = memory.spots.get(spot.source.id);
    const state = before
      ? { signal: rho * before.signal + (1 - rho) * (snr + frameNoise * gaussian(random)),
        bearing: rho * before.bearing + Math.sqrt(1 - rho * rho) * gaussian(random) }
      : { signal: snr + gaussian(random), bearing: gaussian(random) };
    kept.set(spot.source.id, state);
    const measured = state.signal;
    if (measured < ir.detectionSnr) continue;
    const centre = spot.weighted / snr;
    const bearing = wrapAngle(spot.bearing + centre);
    // An unresolved spot is no better than the spread of its sources about their centre.
    const spread = Math.sqrt(Math.max(0, spot.moment / snr - centre * centre));
    // The intensity as received is the averaged signal; the spectrum read right more often the brighter it is.
    const truth = spot.source.irClass ?? eSpectralClass.Radiator;
    const spectral = random() < 1 - Math.exp(-measured / ir.spectralSnr) ? truth : SPECTRA[Math.floor(random() * SPECTRA.length)];
    const err = Math.hypot(ir.bearingFloor_deg * DEG, ir.bearingSigma_deg * DEG / measured, spread);
    plots.push({
      kind: eBearingSensor.Ir, objectId: spot.source.id, bearing: wrapAngle(bearing + err * state.bearing), err, radial: 0,
      origin: { ...own.pos }, emitter: 'plume', snr: measured, intensity: measured, spectral, correlation_s: ir.integration_s,
    });
  }
  memory.spots = kept;
  return plots;
}
