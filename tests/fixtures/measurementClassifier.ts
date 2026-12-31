import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { Transponder } from '../../src/sim/comms/Transponder';
import type { ContactRecord } from '../../src/sim/sensors/picture/ContactRecord';
import { IdentityFeatures } from '../../src/sim/sensors/identity/IdentityFeatures';
import { equipmentEmissions } from '../../src/sim/ship/electromagneticSignature';
import { ChannelPlan, type IDesignSpectrum } from '../../src/sim/sensors/ChannelPlan';
import { SpectrumMatch, type IHeardSpectrum } from '../../src/sim/sensors/SpectrumMatch';
import { TORPEDOES, TORPEDO_TYPES } from '../../src/sim/weapons/catalog/TorpedoCatalogue';
import { Emission, type IEmission, type IEmitterEstimate } from '../../src/sim/sensors/signals/Emission';
import { RadarBlueprints } from '../../src/sim/sensors/catalog/RadarBlueprints';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { Detection } from '../../src/sim/sensors/signals/Detection';
import type { Vec2 } from '../../src/sim/vec';
import { type eShipRank, eSide } from '../../src/sim/ship/enums';
import { eStandardIdentity, eEmitterKind, eSpectralClass, eSpectralGroup, eTrackMode, eTrackStatus, eTrackSource, eCategory } from '../../src/sim/sensors/enums';
import { IdentityCatalogue } from '../../src/sim/sensors/identity/IdentityCatalogue';
import { IdentityProfiles, type IHypothesis } from '../../src/sim/sensors/identity/IdentityProfiles';
import { EmitterCatalogue } from '../../src/sim/sensors/identity/EmitterCatalogue';
import type { IClassifierContext, IHullFile } from '../../src/sim/sensors/identity/ContactIdentity';
import { InfraredAbsence } from './InfraredAbsence';

/** The independent measurement model for comparison runs. Live contacts accumulate feature precision. */
export interface MeasurementContext extends IClassifierContext {
  /** Where the observer is, and how well its IRST and ESM work (0: not at all): for what they should have caught. */
  origin: Vec2;
  irst: number;
  esm: number;
}

const ln = Math.log;

/** Outlier mixtures used only by this independent comparison model. */
const OUTLIERS = {
  flatIr: { lo: 1e-6, hi: 10 },
  rcs: 0.02, accel: 0.02, iff: 0.01, secureIff: 1e-4,
} as const;

/** No leakage at all: every heard line is unexplained. */
const SILENT_DESIGN: IDesignSpectrum = ChannelPlan.Spectrum([]);

/** ESM hears a line at SNR 1 (passive.ts, stepEsm). */
const ESM_THRESHOLD = 1;

/** The track's heard spectrum, updated from its equipment lines' latest SNR; null while none is heard. */
function heardSpectrum(track: ContactRecord): IHeardSpectrum | null {
  for (const estimate of track.emitters ?? []) {
    if (estimate.kind !== eEmitterKind.Equipment || estimate.snr === undefined) continue;
    SpectrumMatch.Hear(track.heardSpectrum ??= SpectrumMatch.Create(), estimate.carrier_GHz, estimate.snr);
  }
  return track.heardSpectrum && !SpectrumMatch.Empty(track.heardSpectrum) ? track.heardSpectrum : null;
}

/** The catalogue's distinct models of each kind, for the flat (outlier) density of its parameters. */
let catalogueSpan: { carrier: number; prf: number; pulse: number } | undefined;
function paramSpan(): { carrier: number; prf: number; pulse: number } {
  if (catalogueSpan) return catalogueSpan;
  const pulsed: IEmission[] = [
    ...Object.values(RadarBlueprints.Search).map((radar) => radar.emission), ...Object.values(RadarBlueprints.FireControl).map((fc) => fc.emission),
    ...Object.values(SensorTuning.iff.interrogator), SensorTuning.iff.transponder,
    ...TORPEDO_TYPES.flatMap((type) => TORPEDOES[type].seeker.active ? [TORPEDOES[type].seeker.active.emission] : []),
  ].filter((emission) => emission.prf_kHz > 0);
  const span = (values: number[]) => Math.max(1, ln(Math.max(...values) / Math.min(...values)));
  const carriers = [...pulsed.map(e => e.band_GHz), ...IdentityProfiles.KnownDesigns().flatMap(({ bp }) => equipmentEmissions(bp).map(e => e.band_GHz))];
  return (catalogueSpan = { carrier: span(carriers), prf: span(pulsed.map((e) => e.prf_kHz)), pulse: span(pulsed.map((e) => e.pulse_us)) });
}

/** ln((1 − ε)·e^model + ε·e^flat): a feature's likelihood with its outlier share. */
function mixture(lnModel: number, lnFlat: number, epsilon: number): number {
  const a = ln(1 - epsilon) + lnModel;
  const b = ln(epsilon) + lnFlat;
  const top = Math.max(a, b);
  return top === -Infinity ? -Infinity : top + ln(Math.exp(a - top) + Math.exp(b - top));
}

const phi = Detection.NormalCdf;

/** ln of a log-scale density: a normal (mean, spread) or an even spread [lo, hi], blurred by the measurement's σ. */
function lnDensity(x: number, sigma: number, model: { mean: number; spread: number } | { lo: number; hi: number }): number {
  if ('mean' in model) {
    const variance = model.spread ** 2 + sigma ** 2;
    return -0.5 * (x - model.mean) ** 2 / variance - 0.5 * ln(2 * Math.PI * variance);
  }
  const s = Math.max(sigma, 1e-6);
  const mass = phi((model.hi - x) / s) - phi((model.lo - x) / s);
  return ln(Math.max(mass, 1e-300) / Math.max(model.hi - model.lo, 1e-9));
}

/** The feature log-likelihoods of one track, one entry per hypothesis, with a line of evidence for each feature that spoke. */
function likelihoods(track: ContactRecord, context: MeasurementContext, emitters: readonly EmitterEvidence[]): { ll: number[]; lines: string[]; singleModel: boolean } {
  const c = SensorTuning.classifier;
  const list = IdentityCatalogue.Shared.Entries;
  const ll = list.map((h) => h.lnPrior);
  const lines: string[] = [];
  let observedProfile = false;
  const add = (each: (h: IHypothesis) => number) => {
    for (let i = 0; i < list.length; i++) ll[i] += each(list[i]);
  };
  const ranged = track.pos !== null && track.mode !== eTrackMode.Acquiring;

  // Mean cross-section over its looks (TRK only: it needs a range). Each Swerling I look has a
  // relative spread (1 + s̄)/s̄; the running mean keeps about 3/snrSmoothing looks.
  if (ranged && (track.rcsLooks ?? 0) > 0 && track.rcs !== undefined && track.rcs > 0) {
    observedProfile = true;
    const s = Math.max(track.snr ?? 1, 0.1);
    const looks = Math.min(track.rcsLooks!, 3 / CmsTuning.EchoSmoothing);
    const sigma = (1 + s) / s / Math.sqrt(looks);
    const x = ln(Math.max(track.rcs, c.flatRcs.lo));
    const flat = -ln(ln(c.flatRcs.hi / c.flatRcs.lo));
    add((h) => mixture(h.rcs ? lnDensity(x, sigma, h.rcs) : -Infinity, flat, OUTLIERS.rcs));
    lines.push(`RCS ${track.rcs.toFixed(2)} / ${track.rcsLooks} looks`);
  }

  // The highest acceleration it has shown: more than a design can give rules it out.
  if (ranged && (track.accel ?? 0) > 0) {
    observedProfile = true;
    const shown = track.accel!;
    add((h) => mixture(shown <= h.maxAccel + (h.translationAccel ?? 0) ? 0 : -Infinity, 0, OUTLIERS.accel));
    lines.push(`ACCEL ≥ ${(shown * 1_000).toFixed(1)} m/s²`);
  }

  // Infrared. The spectrum its bright IR looks agree on, if they do.
  const ir = SensorTuning.ir;
  const burning = track.plumeAt !== undefined && context.time - track.plumeAt <= ir.smoothing_s;
  const spectrum = firmSpectrum(track);
  if (spectrum) {
    add((h) => mixture(h.spectrum === spectrum ? 0 : -Infinity, -ln(3), c.epsilon.ir));
    lines.push(`IR ${spectrum === eSpectralGroup.Ship ? (burning ? 'drive' : 'ship') : spectrum === eSpectralGroup.Motor ? 'chemical motor' : 'flare'}`);
  }
  const irSeen = track.sourceSeen[eTrackSource.Infrared] !== undefined && context.time - track.sourceSeen[eTrackSource.Infrared] <= ir.smoothing_s;
  if (irSeen) {
    // Something warm: a rock, a wreck's fragment or chaff is cold.
    if (!spectrum) {
      add((h) => mixture(h.heat ? 0 : -Infinity, 0, c.epsilon.ir));
      lines.push('IR faint');
    }
    // How warm, with no drive burning (no plume read, no manoeuvre): a ship's radiators carry its
    // power, so its size and what it runs; a flare or a burning motor is far brighter.
    if (ranged && !burning && track.irRadiant !== undefined && track.irRadiant > 0) {
      const x = ln(track.irRadiant);
      const flat = -ln(ln(OUTLIERS.flatIr.hi / OUTLIERS.flatIr.lo));
      add((h) => mixture(h.heat ? lnDensity(x, c.irSigma, h.heat) : -Infinity, flat, c.epsilon.ir));
      lines.push(`HEAT ${(track.irRadiant * 1e4).toFixed(1)}e-4`);
    }
  } else if (ranged && context.irst > 0) {
    // A look misses a source of intensity I when its averaged signal stays under the threshold:
    // P(miss) = Φ(T − I·x), x the look's SNR per unit intensity. The IRST's moving average
    // makes successive looks alike: N looks weigh as N·(1 − ρ)/(1 + ρ) independent ones. Only
    // actual, clear receiver opportunities count, at the range estimated then. Repairing IRST or
    // moving closer cannot manufacture earlier looks.
    const looks = InfraredAbsence.Misses(track).filter((look) => context.time - look.time < ir.smoothing_s);
    const rho = Math.exp(-ir.update_s / ir.integration_s);
    const independent = (1 - rho) / (1 + rho);
    let telling = false;
    add((h) => {
      if (!h.radiators) return 0;
      const intensity = Math.exp(h.radiators.lo);
      const lnMiss = independent * looks.reduce((sum, look) => sum + Detection.LogNormalCdf(ir.detectionSnr - intensity * look.exposure), 0);
      telling ||= lnMiss <= -1;
      return mixture(lnMiss, 0, c.epsilon.ir);
    });
    if (telling) {
      lines.push('IR none');
    }
  }

  // Module tones are one spectrum, matched by its shape on the channel plan; each
  // deliberate emitter is independent evidence.
  // Channel peaks can come from different points in the contact's history.
  // Current IR cannot tell us which state produced those earlier observations.
  const heard = heardSpectrum(track);
  if (heard) {
    add((h) => {
      if (!h.design) return SpectrumMatch.Likelihood(SILENT_DESIGN, heard, ESM_THRESHOLD);
      const coast = SpectrumMatch.Likelihood(h.design.coast, heard, ESM_THRESHOLD);
      const burn = SpectrumMatch.Likelihood(h.design.burn, heard, ESM_THRESHOLD);
      const top = Math.max(coast, burn);
      return top + ln((Math.exp(coast - top) + Math.exp(burn - top)) / 2);
    });
  }
  // Matching one catalogue model cannot identify the owner. Multiple samples of that
  // model still describe one feature. A missing reply is not a second positive fact.
  const singleModel = !observedProfile && !heard && !spectrum && !irSeen && emitters.length > 0
    && emitters.every(e => e.estimate.kind === emitters[0].estimate.kind);
  for (const evidence of emitters) {
    if (evidence.estimate.kind !== eEmitterKind.Equipment) add((h) => emitterLikelihood(h, evidence));
    lines.push(EmitterCatalogue.Describe(evidence.estimate));
  }

  // A current open claim supplies evidence but never has the weight of an authenticated reply.
  const open = !track.iff && track.claim && Transponder.IsCurrent(track.claim.time, context.time)
    ? track.claim.reply : undefined;
  const reply = track.iff ?? open ?? track.lastIff;
  if (reply) {
    const publicOnly = !!open || (track.iff ?? track.lastIff)?.publicOnly;
    const epsilon = !publicOnly && reply.side === context.side ? OUTLIERS.secureIff : OUTLIERS.iff;
    add((h) => mixture((!h.side || h.side === reply.side) && h.ShipType === reply.shipType ? 0 : -Infinity, -ln(list.length), epsilon));
    lines.push(`${publicOnly ? 'XPDR' : 'IFF'} ${reply.pennant} ${reply.side.toUpperCase()}${track.iff || open ? '' : ' (last)'}`);
  }
  if (track.iff === null) lines.push('IFF no reply');

  return { ll, lines, singleModel: singleModel && !reply };
}

/**
 * Shared calculations for one estimate during one classifier pass. Catalogue models are shared
 * by many design hypotheses; the estimate itself remains mutable, so nothing survives the pass.
 */
interface EmitterEvidence {
  estimate: IEmitterEstimate;
  flat: number;
  norm: number;
  absent: number;
  fingerprintPrf: number;
  fingerprintPulse: number;
  distances: Map<IEmission, number>;
  pulseDistances: Map<IEmission, number>;
  singleLikelihoods: Map<IEmission, number>;
  score: (model: IEmission) => number;
}

function emitterEvidence(estimate: IEmitterEstimate): EmitterEvidence {
  const c = SensorTuning.classifier;
  const pulsed = estimate.prf_kHz > 0 && estimate.pulse_us > 0;
  const span = paramSpan();
  const flat = -ln(span.carrier * (pulsed ? span.prf * span.pulse : 1));
  const tol = SensorTuning.esm.fingerprint;
  const own = 1 / estimate.weight;
  const norm = -0.5 * ln(2 * Math.PI * (Emission.CarrierVariance(estimate) + tol.carrier ** 2))
    + (pulsed ? -ln(2 * Math.PI) - 0.5 * ln((own + tol.prf ** 2) * (own + tol.pulse ** 2)) : 0);
  const evidence: EmitterEvidence = { estimate, flat, norm, absent: mixture(-Infinity, flat, c.epsilon.esm),
    fingerprintPrf: 0.5 * ln((own + tol.prf ** 2) / own), fingerprintPulse: 0.5 * ln((own + tol.pulse ** 2) / own),
    distances: new Map(), pulseDistances: new Map(), singleLikelihoods: new Map(),
    score: model => norm - 0.5 * emitterDistance(evidence, model) };
  return evidence;
}

function emitterDistance(evidence: EmitterEvidence, model: IEmission): number {
  const known = evidence.distances.get(model);
  if (known !== undefined) return known;
  const distance = Emission.ModelDistance(evidence.estimate, model);
  evidence.distances.set(model, distance);
  return distance;
}

/**
 * An emitter's likelihood under a hypothesis: the density of its carrier and any pulse timing
 * under the best of the hypothesis's models of that kind (the units' tolerance and the estimate's
 * own error), against an even spread over the catalogue's span for an outlier. A hypothesis with
 * no emitter of that kind takes only the outlier share. Continuous tones and noise carry only
 * a frequency; a radar's carrier uses its latest sample error, independently of the pulse dwell.
 */
function emitterLikelihood(h: IHypothesis, evidence: EmitterEvidence): number {
  const models = h.emitters[evidence.estimate.kind];
  if (!models) return evidence.absent;
  if (models.length === 1) {
    const known = evidence.singleLikelihoods.get(models[0]);
    if (known !== undefined) return known;
  }
  let best = -Infinity;
  for (const model of models) best = Math.max(best, evidence.norm - 0.5 * emitterDistance(evidence, model));
  const result = mixture(best, evidence.flat, SensorTuning.classifier.epsilon.esm);
  if (models.length === 1) evidence.singleLikelihoods.set(models[0], result);
  return result;
}

/** A track's posterior, normalised (log-sum-exp). */
function posterior(ll: readonly number[]): number[] {
  const top = Math.max(...ll);
  const p = ll.map((x) => Math.exp(x - top));
  const total = p.reduce((sum, x) => sum + x, 0);
  return p.map((x) => x / total);
}

interface PosteriorGroup<T> { value: T; indices: number[] }

/** Catalogue groups retain first-key order and hypothesis order within each sum. */
function groupHypotheses<T>(list: readonly IHypothesis[], keyOf: (h: IHypothesis) => T | undefined): PosteriorGroup<T>[] {
  const groups = new Map<T, number[]>();
  for (let i = 0; i < list.length; i++) {
    const key = keyOf(list[i]);
    if (key === undefined) continue;
    let indices = groups.get(key);
    if (!indices) { indices = []; groups.set(key, indices); }
    indices.push(i);
  }
  return [...groups].map(([value, indices]) => ({ value, indices }));
}

let ladderGroups: { category: PosteriorGroup<eCategory>[]; rank: PosteriorGroup<eShipRank>[];
  side: PosteriorGroup<eSide>[]; projects: PosteriorGroup<string>[]; classes: Map<eCategory, PosteriorGroup<string>[]> } | undefined;
function groupedHypotheses(): NonNullable<typeof ladderGroups> {
  if (ladderGroups) return ladderGroups;
  const list = IdentityCatalogue.Shared.Entries;
  const category = groupHypotheses(list, h => h.category ?? undefined);
  return (ladderGroups = { category, rank: groupHypotheses(list, h => h.rank), side: groupHypotheses(list, h => h.side),
    projects: groupHypotheses(list, h => h.ShipClass),
    classes: new Map(category.map(({ value }) => [value, groupHypotheses(list, h => h.category === value ? h.label : undefined)])) });
}

/** Same additions and strict winner comparison as the original Map aggregation, without rebuilding it. */
function best<T>(p: readonly number[], groups: readonly PosteriorGroup<T>[]): { value: T; p: number } | undefined {
  let out: { value: T; p: number } | undefined;
  for (const { value, indices } of groups) {
    let sum = 0;
    for (const index of indices) sum += p[index];
    if (!out || sum > out.p) out = { value, p: sum };
  }
  return out;
}

/** The library's files by design, built once per library. */
const filesByDesign = new WeakMap<readonly IHullFile[], Map<string, IHullFile[]>>();
function filesOf(library: readonly IHullFile[], h: IHypothesis): readonly IHullFile[] {
  let index = filesByDesign.get(library);
  if (!index) {
    index = new Map();
    for (const file of library) {
      const key = file.blueprintId;
      const list = index.get(key);
      if (list) list.push(file);
      else index.set(key, [file]);
    }
    filesByDesign.set(library, index);
  }
  return h.blueprintId ? index.get(h.blueprintId) ?? [] : [];
}

/**
 * ln of how well one hull's units explain what ESM measured, against any unit of the design's
 * models (its likelihood ratio): the unit's density (its exact parameters, only the estimate's
 * error) over the model's (the units' tolerance as well), per axis, for every emitter the file
 * records and ESM has heard. Undefined when no such emitter has been heard.
 */
function fingerprintRatio(h: IHypothesis, file: IHullFile, emitters: readonly EmitterEvidence[]): { lr: number; heard: number } | undefined {
  let lr = 0;
  let heard = -Infinity;
  for (const evidence of emitters) {
    const estimate = evidence.estimate;
    if (estimate.prf_kHz === 0) continue;
    const unit = file.emitters.find((emitter) => emitter.kind === estimate.kind);
    const model = h.emitters[estimate.kind]?.[0];
    if (!unit || !model) continue;
    let distance = evidence.pulseDistances.get(model);
    if (distance === undefined) {
      distance = Emission.PulseDistance(estimate, model);
      evidence.pulseDistances.set(model, distance);
    }
    heard = Math.max(heard, estimate.heard);
    lr += evidence.fingerprintPrf + evidence.fingerprintPulse
      - 0.5 * (Emission.UnitDistance(estimate, unit.params) - distance);
  }
  return Number.isFinite(heard) ? { lr, heard } : undefined;
}

interface HullShare {
  index: number;
  file: IHullFile;
  share: number;
  heard: number;
}

/**
 * The hull, jointly with the design: each design's likelihood gains the factor
 * F = q + Σ (1 − q)/n · LR over the n hulls of that design in the library (q: a hull the library
 * lacks), so a fingerprint that matches a known hull favours its design too. Returns ln F per
 * hypothesis, and each hull's share of its design's posterior, LR·(1 − q)/n / F.
 */
function hullFactors(emitters: readonly EmitterEvidence[], library: readonly IHullFile[]): { lnF: number[]; shares: HullShare[] } {
  const q = SensorTuning.classifier.hullUnlisted;
  const list = IdentityCatalogue.Shared.Entries;
  const lnF = list.map(() => 0);
  const shares: HullShare[] = [];
  if (emitters.length === 0) return { lnF, shares };
  for (let i = 0; i < list.length; i++) {
    const h = list[i];
    if (!h.blueprintId) continue;
    const files = filesOf(library, h);
    const ratios = files.map((file) => fingerprintRatio(h, file, emitters));
    if (!ratios.some((lr) => lr !== undefined)) continue;
    const prior = (1 - q) / files.length;
    const top = Math.max(0, ...ratios.map((ratio) => ratio?.lr ?? 0));
    const total = q * Math.exp(-top) + ratios.reduce((sum, ratio) => sum + prior * Math.exp((ratio?.lr ?? 0) - top), 0);
    lnF[i] = top + ln(total);
    for (const [k, file] of files.entries()) {
      // Unmeasured files keep their prior in the denominator, but cannot name an individual.
      const ratio = ratios[k];
      if (ratio) shares.push({ index: i, file, share: prior * Math.exp(ratio.lr - top) / total, heard: ratio.heard });
    }
  }
  return { lnF, shares };
}

function rung<T>(leader: { value: T; p: number } | undefined): { value: T; sure: boolean } | undefined {
  const { show, firm } = SensorTuning.classifier;
  if (!leader || leader.p < show) return;
  return { value: leader.value, sure: leader.p >= firm };
}

/** The categories whose objects never transmit: an ESM intercept on their bearing is of something else. */
const SILENT: readonly (eCategory | null)[] = [eCategory.Rock, eCategory.Debris, eCategory.Decoy, null];

/**
 * Offline reference for tests of the measured features. The live CMS uses ContactIdentity.
 * Return the newest observation used by the proposed individual match, if any.
 */
export function classifyTrack(track: ContactRecord, context: MeasurementContext): number | undefined {
  const c = SensorTuning.classifier;
  if (track.status === eTrackStatus.Lost) return;
  // A track still to be proven is PENDING. ACQ and BRG take range-free evidence only.
  if (track.status === eTrackStatus.Tentative) {
    track.identity = eStandardIdentity.Pending;
    track.posterior = undefined;
    return;
  }
  const emitters = (track.emitters ?? []).map(emitterEvidence);
  const { ll, lines, singleModel } = likelihoods(track, context, emitters);
  const hulls = hullFactors(emitters, context.library);
  for (let i = 0; i < ll.length; i++) ll[i] += hulls.lnF[i];
  const current = posterior(ll);
  const list = IdentityCatalogue.Shared.Entries;
  // The evidence alone, without the priors: what the observed features say of each hypothesis.
  const evidence = ll.map((value, i) => value - list[i].lnPrior);
  const firm = c.firm;

  const groups = groupedHypotheses();
  const category = best(current, groups.category);
  const shown = rung(category);
  track.category = shown?.value;
  track.categorySure = shown?.sure ?? false;
  const vessel = shown?.value === eCategory.Vessel;
  const candidate = category?.value === eCategory.Vessel;
  const rank = candidate ? best(current, groups.rank) : undefined;
  const cls = candidate ? best(current, groups.classes.get(eCategory.Vessel)!)
    : shown ? best(current, groups.classes.get(shown.value)!) : undefined;
  const side = candidate ? best(current, groups.side) : undefined;
  const design = candidate ? best(current, groups.projects) : undefined;

  const incomplete = vessel && singleModel;
  const rankLabel = !vessel || incomplete ? undefined : rung(rank);
  track.rankGuess = rankLabel?.value;
  track.rankSure = rankLabel?.sure ?? false;
  // Keep only a prefix of the ladder that exists in the catalogue.
  const compatibleType = !vessel || rankLabel && cls && list.some(h =>
    h.category === eCategory.Vessel && h.rank === rankLabel.value && h.label === cls.value);
  const classLabel = shown && compatibleType ? rung(cls) : undefined;
  track.classGuess = classLabel?.value;
  track.classSure = !!classLabel?.sure && (!vessel || !!rankLabel?.sure);
  const sideLabel = !vessel || incomplete ? undefined : rung(side);
  const compatibleProject = rankLabel && classLabel && design && list.some(h =>
    h.ShipClass === design.value && h.label === classLabel.value && h.rank === rankLabel.value);
  const project = compatibleProject ? rung(design) : undefined;
  track.designGuess = project?.value;
  track.designSure = !!project?.sure && track.classSure;
  // An individual match needs a supported class and a measured fingerprint.
  // Position and echo history are separate information rungs.
  let hull: { heard: number; file: IHullFile; p: number } | undefined;
  if (vessel && project) {
    for (const { index, file, share, heard } of hulls.shares) {
      if (list[index].ShipClass !== project.value) continue;
      const ph = current[index] * share;
      if (!hull || ph > hull.p) hull = { heard, file, p: ph };
    }
  }
  track.hull = hull && hull.p >= c.show ? hull.file.reply : undefined;
  track.hullSure = !!hull && track.designSure && hull.p >= firm;
  track.idSide = track.iff?.side ?? track.lastIff?.side ?? track.hull?.side ?? sideLabel?.value
    ?? (vessel && !incomplete ? EmitterCatalogue.RadioHint(track.emitters) : undefined);
  track.sideSure = !!(track.iff ?? track.lastIff) || track.hullSure || !!sideLabel?.sure;
  track.posterior = {
    category: category?.p ?? 0, rank: rank?.p ?? 0, shipType: cls?.p ?? 0,
    side: side?.p ?? 0, design: design?.p ?? 0, hull: hull?.p ?? 0,
  };
  // Nothing that transmits: an ESM intercept on its bearing is of something else.
  let silent = 0;
  for (let i = 0; i < list.length; i++) if (SILENT.includes(list[i].category)) silent += current[i];
  track.inert = silent >= firm;
  // A directed radar line is a warning, independent of the side estimate.
  const lockedUs = track.emitters?.some((estimate) => estimate.kind === eEmitterKind.FireControl
    && context.time - estimate.heard <= 2 * SensorTuning.esm.update_s) ?? false;
  if (lockedUs) lines.push('LOCK ON US');
  track.identity = incomplete ? eStandardIdentity.Unknown : standardIdentity(track, context, current, evidence);
  track.clues = lines;
  return track.hull ? hull?.heard : undefined;
}

/**
 * The standard identity. HOSTILE requires evidence only the enemy
 * explains: features that some enemy design shows and no friendly or neutral design does, by a
 * likelihood margin the priors cannot supply. Unknown ordnance carries no operator evidence.
 */
function standardIdentity(track: ContactRecord, context: MeasurementContext, p: readonly number[], evidence: readonly number[]): eStandardIdentity {
  const c = SensorTuning.classifier;
  const reply = track.iff ?? track.lastIff;
  if (reply?.side === eSide.Neutral) return eStandardIdentity.Neutral;
  if (reply && reply.side === context.side) return reply.publicOnly ? eStandardIdentity.AssumedFriend : eStandardIdentity.Friend;
  const list = IdentityCatalogue.Shared.Entries;
  const of = (side: eSide) => list.reduce((sum, h, i) => sum + (h.side === side ? p[i] : 0), 0);
  const enemies = [eSide.Blue, eSide.Red].filter((side) => side !== context.side && context.side !== eSide.Neutral);
  const hostile = enemies.reduce((sum, side) => sum + of(side), 0);
  if (context.side !== eSide.Neutral) {
    if (hostile >= c.firm && enemyOnly(list, evidence, enemies) >= c.enemyOnly) return eStandardIdentity.Hostile;
    if (track.idSide === context.side) return eStandardIdentity.AssumedFriend;
    if (track.idSide && enemies.includes(track.idSide)) return eStandardIdentity.Suspect;
    if (hostile >= c.show) return eStandardIdentity.Suspect;
    if (of(context.side) >= c.show) return eStandardIdentity.AssumedFriend;
  }
  if (of(eSide.Neutral) >= c.firm) return eStandardIdentity.Neutral;
  return eStandardIdentity.Unknown;
}

/**
 * How much better the best enemy design explains the evidence than the best design of any other
 * navy, ln: large only when some feature fits enemy designs and no one else's.
 */
function enemyOnly(list: readonly IHypothesis[], evidence: readonly number[], enemies: readonly eSide[]): number {
  let enemy = -Infinity;
  let other = -Infinity;
  for (let i = 0; i < list.length; i++) {
    const side = list[i].side;
    if (side !== undefined && enemies.includes(side)) enemy = Math.max(enemy, evidence[i]);
    else other = Math.max(other, evidence[i]);
  }
  return enemy - other;
}

function firmSpectrum(record: ContactRecord): eSpectralGroup | undefined
{
    if (!record.spectra) return undefined;
    const groups: Record<eSpectralGroup, number> = { ship: 0, motor: 0, flare: 0, body: 0 };
    let total = 0;
    for (const [spectral, count] of Object.entries(record.spectra))
    {
        groups[IdentityFeatures.SpectrumGroup(spectral as eSpectralClass)] += count;
        total += count;
    }
    if (total < 3) return undefined;
    const best = Object.values(eSpectralGroup).reduce((x, y) => (groups[y] > groups[x] ? y : x));
    return groups[best] >= 0.7 * total ? best : undefined;
}
