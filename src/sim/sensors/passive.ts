import type { ContactRecord } from './picture/ContactRecord';
import { ContactQueries, type BearingCandidate } from './picture/ContactQueries';
// Passive receivers need no deliberate transmission; equipment leakage is modeled
// separately by the ship snapshot, and receiver effectiveness determines their availability.
//   Passive radar — other radars' echoes, ranged only when the illuminator is independently known.
//                   Bistatic SNR from the illuminator's search energy per steradian (radarEquation.ts).
//   ESM           — the emitters themselves: radars and jammers, a bearing and the emitter type.
//   Wide-field IR — plumes and flares: a staring array integrated over seconds, a bearing every second.
import { add, angleOf, dot, fromAngle, length, normalize, scale, sub, wrapAngle, type Vec2 } from '../vec';
import type { RadarPlot } from './radar';
import { crossSection, DEG, detectionProbability, gaussian, inBaffles, irCorrelation, irFalseAlarm, normalCdf, radialVelocity, thresholdFor, type Signature } from './signature';
import { beamWidth_deg, bearingSigma_rad, jammingTowards } from './radarEquation';
import { LinkMargin } from './LinkMargin';
import { interceptParams } from './emission';
import type { BearingPlot, VelocityProjection } from './observation';
import { SENSOR_TUNING } from './tuning';
import type { LookLog, SensorCell } from './Look';
import { shadowed, type SpaceObject } from '../environment';
import { directionFinderOf, REFERENCE_ESM, SENSOR_UNITS, type DirectionFinder, type PclDirectReceiver } from './sensorSuite';
import { eSpectralClass, eBroadcastRole, eBearingSensor, eEmitterKind, eObjectKind, eRangeSensor, eObservationChannel, eTrackSource } from './enums';
import { ChannelPlan } from './ChannelPlan';
import { InfraredBand, type InfraredPassBand } from './InfraredBand';
import { BearingGhostGate, type FalseLaw } from './GhostSource';

export { type BearingPlot } from './observation';

/**
 * Which of our tracks transmits the direct pulse heard on `bearing`: the one ranged track,
 * seen by our own radar now, whose predicted bearing falls in the gate. None, or several on that
 * bearing: the illuminator's position is not known.
 */
function illuminatorTrack(candidates: readonly BearingCandidate[], bearing: number, err: number): ContactRecord | undefined {
  const found = ContactQueries.OnBearing(candidates, bearing, err);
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
 * no ranges at all.
 */
export function stepPassiveRadar(own: Signature, others: readonly Signature[], effectiveness: number, dt: number,
  random: () => number, tracks: readonly ContactRecord[], time: number,
  directReceiver: PclDirectReceiver = SENSOR_UNITS.pcl77.directReceiver!, log?: LookLog, bodies: readonly SpaceObject[] = []): RadarPlot[] {
  if (effectiveness <= 0) return [];
  const t = SENSOR_TUNING.radar;
  const threshold = thresholdFor(t.pfa);
  const plots: RadarPlot[] = [];
  const jammers = others.filter((other) => other.jammer > 0);
  // The tracks a direct pulse may come from: ranged, seen by our own radar. Nothing here changes them.
  let lit: BearingCandidate[] | undefined;
  for (const [look, illuminator] of others.entries()) {
    if (!illuminator.radar || illuminator.radar.power <= 0) continue;
    // A shadowed illuminator's direct pulse is not heard: no reference, no echoes placed.
    if (shadowed(bodies, illuminator.pos, own.pos, illuminator.id)) continue;
    const charted = illuminator.broadcastRole === eBroadcastRole.Nav;
    let held: ContactRecord | undefined;
    if (!charted) {
      // PCL's own direct-pulse channel supplies the reference bearing independently of ESM.
      const direct = sub(illuminator.pos, own.pos);
      const snr = LinkMargin.Direct(length(direct), illuminator.radar.power, directReceiver, effectiveness);
      if (random() >= LinkMargin.Heard(snr)) continue;
      const err = dfError_rad(directReceiver.dfAntennas, directReceiver.bearingFloor_deg, snr);
      lit ??= ContactQueries.Candidates(tracks, own.pos, time, (track) => track.pos !== null && ContactQueries.HasRecentSource(track, eTrackSource.Radar, time));
      held = illuminatorTrack(lit, wrapAngle(angleOf(direct) + err * gaussian(random)), err);
      if (!held) continue;
    }
    // Each illuminator's echoes come through the receiver's beam at that illuminator's carrier.
    log?.Configure(eObservationChannel.Passive, pclCell(illuminator.radar.band_GHz));
    const chance = dt / Math.max(illuminator.radar.frame_s, SENSOR_TUNING.passive.integration_s);
    let belief: { offset: Vec2; distance: number; err: number; velocity: Vec2; velocityVariance: number } | undefined;
    for (const target of others) {
      // Each illuminator lights every target once per its search frame; the receiver needs its
      // integration time to place an echo, so a fast-scanning illuminator does not flood it.
      // A charted aid supplies the reference pulse and already has a fixed chart symbol.
      if (target === illuminator || target.broadcastRole === eBroadcastRole.Nav || random() >= chance) continue;
      // Both legs must be clear: the illuminator lights the target, the target's echo reaches us.
      if (shadowed(bodies, illuminator.pos, target.pos, target.id) || shadowed(bodies, target.pos, own.pos, target.id)) continue;
      const toTarget = length(sub(target.pos, illuminator.pos));
      const offset = sub(target.pos, own.pos);
      const range = length(offset);
      if (toTarget === 0 || range === 0) continue;
      // The receiver's beam on this echo collects the noise jammers in it, as a search radar's does.
      const jamToNoise = jammingTowards(SENSOR_TUNING.passive, own.pos, jammers, angleOf(offset), pclBeam_rad(illuminator.radar.band_GHz) / 2);
      const perRcs = LinkMargin.Bistatic(illuminator.radar, toTarget, range, effectiveness, jamToNoise);
      const snr = perRcs * crossSection(target, illuminator.pos);
      if (random() >= detectionProbability(snr, threshold)) {
        log?.Miss(eObservationChannel.Passive, target.id, snr, angleOf(offset));
        continue;
      }
      // The detector's excess over the threshold: exponential with the echo's mean power (Swerling I).
      const amplitude = threshold - (1 + snr) * Math.log(Math.max(random(), Number.MIN_VALUE));
      const pcl = SENSOR_TUNING.passive;
      // What is measured: the delay (as a path difference, with its noise) and the bearing.
      const delayErr = Math.hypot(pcl.accuracy_km, pcl.rangeResolution_km / Math.sqrt(2 * snr));
      const errBearing = bearingSigma_rad(pclBeam_rad(illuminator.radar.band_GHz), pcl.bearingAccuracy_deg * DEG, snr);
      // An echo less than one resolution cell behind the direct pulse is lost in it: near the
      // baseline (forward scatter) the receiver cannot tell the two apart.
      const pathDifference = toTarget + range - length(sub(illuminator.pos, own.pos));
      if (pathDifference < pcl.rangeResolution_km) continue;
      const delay = pathDifference + delayErr * gaussian(random);
      const bearing = wrapAngle(angleOf(offset) + errBearing * gaussian(random));
      // Solved with our belief of where the illuminator is, not where it is.
      const u = fromAngle(bearing, 1);
      if (!belief) {
        const offset = sub(held ? ContactQueries.Position(held, time)! : illuminator.pos, own.pos);
        belief = { offset, distance: length(offset), err: held ? ContactQueries.ErrorAt(held, time, held.uncertainty) : 0,
          velocity: held ? held.vel : illuminator.vel,
          velocityVariance: held ? held.velocityVariance : 0 };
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
        lit ??= ContactQueries.Candidates(tracks, own.pos, time, (track) => track.pos !== null && ContactQueries.HasRecentSource(track, eTrackSource.Radar, time));
        const independent = ContactQueries.OnBearing(lit, bearing, errBearing).filter((candidate) => {
          const at = ContactQueries.Position(candidate, time)!;
          const sigma = Math.hypot(ContactQueries.ErrorAt(candidate, time, candidate.uncertainty), positionError);
          return length(sub(at, measuredPosition)) <= Math.sqrt(SENSOR_TUNING.tracker.gatePosition) * sigma;
        });
        const heldMotion = independent.length === 1 ? independent[0] : undefined;
        const speed = Math.max(SENSOR_TUNING.tracker.unobservedSpeedSigma_kms, Math.abs(value),
          heldMotion ? length(heldMotion.vel) + 3 * Math.sqrt(2 * heldMotion.velocityVariance) : 0);
        const geometryError = angularError * (speed + length(belief.velocity) + length(own.vel));
        velocityProjection = {
          axis: scale(projectionAxis, 1 / gain),
          value,
          error: Math.hypot(rateError, Math.sqrt(belief.velocityVariance) * length(illuminatorAxis), geometryError) / gain,
        };
      }
      const plot: RadarPlot = {
        kind: eRangeSensor.Passive, look, objectId: target.id, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y },
        velocityProjection,
        bearing, range: measured, errAlong, errCross: measured * errBearing, snr, amplitude,
        perRcs: LinkMargin.Bistatic(illuminator.radar, Math.max(1, pathEstimate), measured, effectiveness, jamToNoise),
        accuracy_km: Math.hypot(pcl.accuracy_km, measured * pcl.bearingAccuracy_deg * DEG), refinement: pcl.refinement,
      };
      plots.push(plot);
      log?.Hit(plot);
    }
  }
  return plots;
}

/** A noise emitter the ESM receiver hears: where its band lies and the J/N it puts into a channel inside it. */
interface EsmNoiseSource { id: number; carrier_GHz: number; halfBand_GHz: number; jamToNoise: number }

/** The noise jammers within the receiver's view, with the J/N each puts into a channel of its band. */
function esmNoiseSources(own: Signature, others: readonly Signature[], effectiveness: number, bodies: readonly SpaceObject[]): EsmNoiseSource[] {
  const sources: EsmNoiseSource[] = [];
  // Our own jammer reaches our ESM through the installation's isolation, from every bearing.
  for (const transmission of own.transmissions ?? []) {
    const bandwidth = transmission.bandwidth_MHz ?? 0;
    if (!(bandwidth > 0)) continue;
    const carrier = transmission.params.carrier_GHz;
    sources.push({ id: own.id, carrier_GHz: carrier, halfBand_GHz: bandwidth / 2000,
      jamToNoise: LinkMargin.EsmSelfJamToNoise(transmission.power, bandwidth, carrier, effectiveness) });
  }
  for (const other of others) {
    for (const transmission of other.transmissions ?? []) {
      const bandwidth = transmission.bandwidth_MHz ?? 0;
      if (!(bandwidth > 0) || transmission.receiverId !== undefined) continue;
      const offset = sub(other.pos, own.pos);
      const range = length(offset);
      if (range === 0 || inBaffles(own, angleOf(offset)) || shadowed(bodies, other.pos, own.pos, other.id)) continue;
      sources.push({ id: other.id, carrier_GHz: transmission.params.carrier_GHz, halfBand_GHz: bandwidth / 2000,
        jamToNoise: LinkMargin.EsmJamToNoise(range, transmission.power, bandwidth, effectiveness) });
    }
  }
  return sources;
}

/** The jamming in the channel of a signal at `carrier_GHz`, from every noise source but the signal's own emitter. */
function esmJamToNoise(sources: readonly EsmNoiseSource[], emitterId: number, carrier_GHz: number): number {
  let total = 0;
  for (const source of sources) {
    if (source.id !== emitterId && Math.abs(carrier_GHz - source.carrier_GHz) <= source.halfBand_GHz) total += source.jamToNoise;
  }
  return total;
}

/**
 * Sample each visible transmission at its received margin. A hit supplies a bearing, approximate
 * radial speed and measured emitter parameters. The receiver scale includes its fitted gain.
 * A charted aid can be heard without creating a contact.
 */
export function stepEsm(own: Signature, others: readonly Signature[], effectiveness: number,
  random: () => number, log?: LookLog, bodies: readonly SpaceObject[] = [],
  df: DirectionFinder = directionFinderOf(REFERENCE_ESM)): BearingPlot[] {
  if (effectiveness <= 0) return [];
  const plots: BearingPlot[] = [];
  const esm = SENSOR_TUNING.esm;
  const noise = esmNoiseSources(own, others, effectiveness, bodies);
  for (const emitter of others) {
    const transmissions = emitter.transmissions;
    if (!transmissions || transmissions.length === 0) continue;
    const offset = sub(emitter.pos, own.pos);
    const range = length(offset);
    if (range === 0) continue;
    const bearing = angleOf(offset);
    if (inBaffles(own, bearing) || shadowed(bodies, emitter.pos, own.pos, emitter.id)) continue;
    // A charted navigation aid is known by place and frequency: its intercept is the chart's, not a
    // contact. The receiver hears it (the plot is returned), the contact picture is not told.
    const charted = emitter.broadcastRole === eBroadcastRole.Nav;
    // Keep each eligible draw and miss in capture order, including beyond the existing limit.
    const distant = range > esm.maxRange_km;
    for (const transmission of transmissions) {
      if (transmission.receiverId !== undefined && transmission.receiverId !== own.id) continue;
      const power = transmission.boresight?.receiverId === own.id ? transmission.boresight.power : transmission.power;
      const snr = distant ? 0 : LinkMargin.Esm(range, power, effectiveness, esmJamToNoise(noise, emitter.id, transmission.params.carrier_GHz));
      if (random() >= LinkMargin.Heard(snr)) {
        if (!charted) log?.Miss(eObservationChannel.Esm, emitter.id, snr, bearing);
        continue;
      }
      const err = dfError_rad(df.dfAntennas, df.bearingFloor_deg, snr);
      const plot: BearingPlot = {
        kind: eBearingSensor.Esm, objectId: emitter.id, broadcastRole: emitter.broadcastRole, bearing: wrapAngle(bearing + err * gaussian(random)), err,
        radial: radialVelocity(own, emitter) + esm.radialSigma_kms * gaussian(random), origin: { ...own.pos }, emitter: transmission.kind,
        snr, params: interceptParams(transmission.params, transmission.kind, snr, random),
      };
      plots.push(plot);
      if (!charted) log?.HitBearing(plot, snr);
    }
  }
  return plots;
}

/** The spectral classes IRST tells apart; a misread falls on one of the others. */
const SPECTRA: readonly eSpectralClass[] = [eSpectralClass.Ntr, eSpectralClass.Fusion, eSpectralClass.Chemical, eSpectralClass.Flare, eSpectralClass.Radiator,
  eSpectralClass.Body];

/**
 * The IRST's integration, kept between looks: for each spot it sees, the moving average of its
 * frames (`signal`, in SNR units, noise σ 1) and of its centroid's error (`bearing`, in units of
 * that look's σ). Keyed by the spot's brightest source; a spot not seen on a look is dropped.
 */
interface IntegratedSpot { signal: number; mean: number; bearing: number }
export interface IrstMemory { spots: Map<number, IntegratedSpot> }

export function createIrstMemory(): IrstMemory {
  return { spots: new Map() };
}

/**
 * Wide-field IR: a staring array whose noise is the star field. Each spot's signal is
 * averaged over `integration_s` (an exponential moving average, so frame noise and the centroid's
 * error wander over seconds instead of jumping every look). The look reports a spot whose averaged
 * signal clears `detectionSnr` (5σ): Pd = Φ(SNR − 5), and nothing fainter ever makes a plot.
 * SNR = I·(R_ir/R)², bearing σ = hypot(floor, blurred spot / SNR): its centroid (irBearingSigma_rad).
 * Sources in one resolution cell are one spot (`resolution_deg`): a cold hull beside a burning one
 * adds its little heat to that spot and gives no plot of its own. The spot's centroid is no better
 * than the intensity-weighted spread of its sources (two equal ones 0.8° apart: 0.4°). Without `memory` every look
 * starts from the stationary average, as a sensor that has stared at the sky all along.
 */
export function stepInfrared(own: Signature, others: readonly Signature[], effectiveness: number,
  random: () => number, memory: IrstMemory = createIrstMemory(), log?: LookLog, bodies: readonly SpaceObject[] = [],
  band: InfraredPassBand = SENSOR_TUNING.ir.referenceBand_um): BearingPlot[] {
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
    if (range === 0 || range > ir.maxRange_km) return;
    const bearing = angleOf(offset);
    if (inBaffles(own, bearing) || shadowed(bodies, source.pos, own.pos, source.id)) return;
    // The signature is calibrated in the reference band; this receiver's band sees it by its colour.
    const temperature = ir.colorTemperature_K[source.irClass ?? eSpectralClass.Radiator];
    const response = InfraredBand.Response(temperature, band, ir.referenceBand_um);
    seen.push({ index, source, bearing, snr: LinkMargin.Infrared(source.ir * response, range, effectiveness) });
  });
  // Each spot grows from its brightest source; a dimmer one inside its cell joins it.
  const spots: { index: number; source: Signature; bearing: number; snr: number; memberSnr: number; weighted: number; moment: number;
    merged: { id: number; snr: number }[] }[] = [];
  for (const item of seen.sort((a, b) => b.snr - a.snr || a.source.id - b.source.id)) {
    const spot = spots.find((candidate) => Math.abs(wrapAngle(item.bearing - candidate.bearing)) < ir.resolution_deg * DEG);
    if (spot) {
      const offset = wrapAngle(item.bearing - spot.bearing);
      spot.weighted += item.snr * offset;
      spot.moment += item.snr * offset * offset;
      spot.snr += item.snr;
      spot.merged.push({ id: item.source.id, snr: item.snr });
    } else {
      const { index, source, bearing, snr } = item;
      spots.push({ index, source, bearing, snr, memberSnr: snr, weighted: 0, moment: 0, merged: [] });
    }
  }
  // One look's weight in the average is 1 − ρ; a frame's noise is scaled so the average's is 1.
  const rho = irCorrelation();
  const frameNoise = Math.sqrt((1 + rho) / (1 - rho));
  const kept = new Map<number, IntegratedSpot>();
  // In the order the sources come, so a sky without merged spots draws the same random numbers.
  for (const spot of spots.sort((a, b) => a.index - b.index)) {
    const snr = spot.snr;
    const before = memory.spots.get(spot.source.id);
    const state = before
      ? { signal: rho * before.signal + (1 - rho) * (snr + frameNoise * gaussian(random)),
        mean: rho * before.mean + (1 - rho) * snr,
        bearing: rho * before.bearing + Math.sqrt(1 - rho * rho) * gaussian(random) }
      : { signal: snr + gaussian(random), mean: snr, bearing: gaussian(random) };
    kept.set(spot.source.id, state);
    const measured = state.signal;
    if (measured < ir.detectionSnr) {
      log?.Miss(eObservationChannel.Infrared, spot.source.id, snr, spot.bearing);
      for (const member of spot.merged) log?.Miss(eObservationChannel.Infrared, member.id, member.snr, spot.bearing);
      continue;
    }
    const centre = spot.weighted / snr;
    const bearing = wrapAngle(spot.bearing + centre);
    // An unresolved spot is no better than the spread of its sources about their centre.
    const spread = Math.sqrt(Math.max(0, spot.moment / snr - centre * centre));
    // The intensity as received is the averaged signal; the spectrum read right more often the brighter it is.
    const truth = spot.source.irClass ?? eSpectralClass.Radiator;
    const spectral = spot.source.kind === eObjectKind.Ejecta ? undefined
      : random() < 1 - Math.exp(-measured / ir.spectralSnr) ? truth : SPECTRA[Math.floor(random() * SPECTRA.length)];
    const err = Math.hypot(irBearingSigma_rad(measured), spread);
    const plot: BearingPlot = {
      kind: eBearingSensor.Ir, objectId: spot.source.id, bearing: wrapAngle(bearing + err * state.bearing), err, radial: 0,
      origin: { ...own.pos }, emitter: 'plume', snr: measured, intensity: measured, spectral, correlation_s: ir.integration_s,
    };
    plots.push(plot);
    log?.HitBearing(plot, snr, spot.memberSnr);
    // Reuse the spot's noise draw. A cold neighbour contributes to the one visible spot
    // without acquiring the brighter source's heat or its earlier integration history.
    const noise = measured - state.mean;
    for (const member of spot.merged) {
      if (member.snr + noise >= ir.detectionSnr) log?.Absorbed(plot, member.id, member.snr);
      else log?.Miss(eObservationChannel.Infrared, member.id, member.snr, spot.bearing);
    }
  }
  memory.spots = kept;
  return plots;
}

/** The PCL receiver's beam on an echo at the illuminator's carrier, 0.886 λ/D, rad. */
export function pclBeam_rad(band_GHz: number): number {
  return beamWidth_deg(SENSOR_TUNING.passive.arrayWidth_m, band_GHz) * DEG;
}

/** The passive radar's look on one illuminator: its integration and its bistatic range, beam and Doppler cell. */
export function pclCell(band_GHz: number): SensorCell {
  const p = SENSOR_TUNING.passive;
  return { Revisit_s: p.integration_s, Range_km: p.rangeResolution_km, Bearing_rad: pclBeam_rad(band_GHz), Radial_kms: p.velocityResolution_kms };
}

/** One spiral antenna's beam in an amplitude-comparison direction finder of `antennas`, 360°/N, rad. */
export function dfBeam_rad(antennas: number): number {
  return 2 * Math.PI / antennas;
}

/**
 * The bearing error of amplitude-comparison direction finding at `snr`: the antenna beam over
 * 1.6·√(2 SNR), as a monopulse, never better than the calibration floor, rad.
 */
export function dfError_rad(antennas: number, floor_deg: number, snr: number): number {
  return bearingSigma_rad(dfBeam_rad(antennas), floor_deg * DEG, snr);
}

/** ESM's look: its sample period and its direction finder's bearing cell, the noise term at SNR 1; no range, no Doppler cell. */
export function esmCell(df: DirectionFinder = directionFinderOf(REFERENCE_ESM)): SensorCell {
  const e = SENSOR_TUNING.esm;
  return { Revisit_s: e.update_s, Range_km: Infinity, Bearing_rad: dfBeam_rad(df.dfAntennas) / (1.6 * Math.SQRT2), Radial_kms: Infinity };
}

/** The IRST's look: its sample period and its detector's resolution cell. */
export function irCell(): SensorCell {
  const ir = SENSOR_TUNING.ir;
  return { Revisit_s: ir.update_s, Range_km: Infinity, Bearing_rad: ir.resolution_deg * DEG, Radial_kms: Infinity };
}

/** The object id of a bearing plot with no object behind it (a false alarm). */
const NO_OBJECT = -1;

/**
 * The IRST's false-alarm law on one look: every detector cell crosses the
 * threshold with Φ(−detectionSnr), so `2π / resolution · Pfa` spots of noise a look, each a bearing
 * at the threshold's error, anywhere on the sky. The averaged noise persists over looks
 * (`irPersistence`). For the contact layer's drawn ghosts; no false plot is logged.
 */
/**
 * The wide-field IRST's bearing error at `snr`, rad: the centroid of a spot blurred over
 * `blurPixels`, σ = hypot(floor, spot / SNR), the floor a fraction of a pixel. A saturating
 * source (SNR → ∞) is good to the floor.
 */
export function irBearingSigma_rad(snr: number): number {
  const ir = SENSOR_TUNING.ir;
  const pixel = ir.resolution_deg * DEG;
  return Math.hypot(ir.subpixelFloor * pixel, ir.blurPixels * pixel / snr);
}

export function irFalseLaw(own: Signature): FalseLaw {
  const ir = SENSOR_TUNING.ir;
  const cell = ir.resolution_deg * DEG;
  const pfa = irFalseAlarm(ir.detectionSnr);
  const err = irBearingSigma_rad(ir.detectionSnr);
  const plotAt = (bearing: number): BearingPlot => ({ kind: eBearingSensor.Ir, objectId: NO_OBJECT, bearing, err, radial: 0,
    origin: { ...own.pos }, emitter: 'plume', snr: ir.detectionSnr, intensity: ir.detectionSnr });
  return {
    Plots: 2 * Math.PI / cell * pfa, Typical: plotAt(0), Gate: BearingGhostGate(pfa / cell, err, irPersistence()),
    Draw: (random) => ({ Plot: plotAt(wrapAngle(2 * Math.PI * random())), Vel: { ...own.vel } }),
  };
}

/**
 * Reflected intercepts: an emitter near a large body is also heard off the body,
 * a second bearing toward it. Its power against the direct path is `σ_b R_t² / (4π d² R_b²)`, the
 * body's cross-section over the spreading between them; it is heard while that clears the
 * receiver's threshold, and dies with the geometry. For the contact picture only.
 */
export function esmReflections(own: Signature, others: readonly Signature[], effectiveness: number, random: () => number, log: LookLog,
  bodies: readonly SpaceObject[], df: DirectionFinder = directionFinderOf(REFERENCE_ESM)): void {
  if (effectiveness <= 0 || bodies.length === 0) return;
  const esm = SENSOR_TUNING.esm;
  const noise = esmNoiseSources(own, others, effectiveness, bodies);
  for (const emitter of others) {
    const transmissions = emitter.transmissions;
    // A charted aid's echo off a body is told by its known frequency and charted place: no contact.
    if (!transmissions || transmissions.length === 0 || emitter.broadcastRole === eBroadcastRole.Nav) continue;
    const range = length(sub(emitter.pos, own.pos));
    if (range === 0) continue;
    const distant = range > esm.maxRange_km;
    for (const body of bodies) {
      if (body.id === emitter.id) continue;
      const toBody = sub(body.pos, own.pos);
      const bodyRange = length(toBody);
      const d = length(sub(emitter.pos, body.pos));
      if (bodyRange === 0 || d <= (body.radius_km ?? 0)) continue;
      const bearing = angleOf(toBody);
      if (inBaffles(own, bearing)) continue;
      const gain = body.rcs * range * range / (4 * Math.PI * (d * 1_000) ** 2 * bodyRange * bodyRange);
      for (const transmission of transmissions) {
        if (transmission.receiverId !== undefined && transmission.receiverId !== own.id) continue;
        const snr = distant ? 0 : LinkMargin.Esm(range, transmission.power, effectiveness, esmJamToNoise(noise, emitter.id, transmission.params.carrier_GHz)) * gain;
        if (random() >= LinkMargin.Heard(snr)) continue;
        const err = dfError_rad(df.dfAntennas, df.bearingFloor_deg, snr);
        const plot: BearingPlot = {
          kind: eBearingSensor.Esm, objectId: NO_OBJECT, bearing: wrapAngle(bearing + err * gaussian(random)), err,
          radial: radialVelocity(own, emitter) + esm.radialSigma_kms * gaussian(random), origin: { ...own.pos }, emitter: transmission.kind,
          snr, params: interceptParams(transmission.params, transmission.kind, snr, random), ghost: 'path:' + emitter.id + ':' + body.id + ':' + transmission.kind,
        };
        log.Follow(plot, null, snr);
      }
    }
  }
}

/**
 * ESM's false-alarm law on one look: noise in each channel of the receiver's channel plan
 * and in each bearing cell crosses the receiver's threshold, its detection margin above the noise,
 * with Pfa = exp(−10^(margin/10)) (a Rayleigh envelope). Each is a weak single-line emitter: a tone
 * in the channel where it fired, at the threshold. For the contact layer's drawn ghosts.
 */
export function esmFalseLaw(own: Signature, df: DirectionFinder = directionFinderOf(REFERENCE_ESM)): FalseLaw {
  const esm = SENSOR_TUNING.esm;
  const cell = esmCell(df).Bearing_rad;
  const pfa = LinkMargin.InterceptFalseAlarm;
  const err = dfError_rad(df.dfAntennas, df.bearingFloor_deg, 1);
  const sigma = Math.hypot(esm.paramFloor, esm.paramSigma);
  const plotAt = (bearing: number, channel: number): BearingPlot => ({
    kind: eBearingSensor.Esm, objectId: NO_OBJECT, bearing, err, radial: 0, origin: { ...own.pos },
    emitter: eEmitterKind.Equipment, snr: 1, params: { carrier_GHz: ChannelPlan.Centre_GHz(channel), prf_kHz: 0, pulse_us: 0, sigma },
  });
  return {
    Plots: ChannelPlan.Channels * 2 * Math.PI / cell * pfa, Typical: plotAt(0, 0), Gate: BearingGhostGate(pfa / cell, err),
    Draw: (random) => ({ Plot: plotAt(wrapAngle(2 * Math.PI * random()), Math.floor(random() * ChannelPlan.Channels)), Vel: { ...own.vel } }),
  };
}

/**
 * The chance a noise spot over the IRST's threshold is still over it on the next look.
 * The IRST averages each spot's frames (`integration_s`), so its noise is an AR(1) process,
 * X' = ρX + √(1 − ρ²)Z with ρ = irCorrelation(): a false alarm is a wandering excursion, not a
 * one-look spike.
 */
export function irPersistence(): number {
  return excursionPersistence(SENSOR_TUNING.ir.detectionSnr, irCorrelation());
}

/**
 * P(X' > T | X > T) for a unit Gaussian AR(1) process of one-step correlation ρ:
 * ∫_T^∞ φ(x) Φ((ρx − T)/√(1 − ρ²)) dx / Φ(−T), by Simpson's rule over eight sigmas of the tail.
 */
export function excursionPersistence(t: number, rho: number): number {
  const steps = 400;
  const h = 8 / steps;
  const k = Math.sqrt(1 - rho * rho);
  const f = (x: number): number => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) * normalCdf((rho * x - t) / k);
  let sum = f(t) + f(t + 8);
  for (let i = 1; i < steps; i++) sum += (i % 2 === 1 ? 4 : 2) * f(t + i * h);
  return sum * h / 3 / normalCdf(-t);
}
