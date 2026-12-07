// The evidence classifier (contact-picture study §5.6): what a track is, from what the CMS has
// measured of it, never from what it is. Each track's posterior over a fixed set of hypotheses
// (noise, a rock, debris, chaff, a flare, each torpedo type, each ship design of each navy) is the
// prior plus one log-likelihood per feature. New observations and the periodic refresh recompute
// the features from the track's own statistics (its mean cross-section, demonstrated acceleration,
// IR spectrum and radiant heat, emitters, IFF and a launch declaration), so nothing is counted
// twice and a track that has swapped echoes drifts to its new contact as its statistics do.
//
// The likelihood tables are derived from the blueprints and the equipment catalogue at load: a
// design's cross-section from its mass, its acceleration from its thrust, its emitters from its
// radar set, fire control, EW suite and its navy's IFF mode. Every feature is a mixture with a
// small outlier share ε (a misassociated look, a spoofed reply), so no single feature excludes a
// hypothesis outright: errors are possible, bounded, and further evidence corrects them.
//
// The ladder shown to the player: category → rank → class (and navy) → hull. Each rung shows once
// its posterior passes `show`, marked "?" until `firm`. The hull comes from the emitter
// fingerprints matched against the hull library, together with the radar's evidence of the class.
import { massBudget, TRADER_BLUEPRINT, type ShipBlueprint } from '../blueprints';
import { FLEET_PROJECTS } from '../fleetBlueprints';
import { FLEET_CLASSES, rankOf, type IffReply } from '../ship/registry';
import { radiatorIntensityRange } from '../ship/electricalBudget';
import { equipmentEmissions } from '../ship/electromagneticSignature';

import { TORPEDOES, TORPEDO_TYPES } from '../weapons/torpedoBlueprints';
import { WEAPON_TUNING } from '../weapons/tuning';
import { carrierVariance, modelDistance, pulseModelDistance, unitDistance, type Emission, type EmitterEstimate, type EmitterParams } from './emission';
import { FIRE_CONTROL, RADARS } from './radarBlueprints';
import { SENSOR_TUNING } from './tuning';
import { irCorrelation, lnNormalCdf, normalCdf } from './signature';
import { firmSpectrum, type Track } from './tracker';
import type { Vec2 } from '../vec';
import { eNavy, eStandardIdentity, eFleetClass, type eRank, eSide } from '../ship/enums';
import { eEmitterKind, eSpectralGroup, eTrackStatus, eTrackSource, eCategory } from './enums';

/** One entry of the hull library: a hull's identity and its emitters as intelligence recorded them. */
export interface HullFile {
  reply: IffReply;
  blueprintId: string;
  emitters: readonly { kind: eEmitterKind; params: EmitterParams }[];
}

/** What the classifier needs besides the track: whose CMS this is, and its hull library. */
export interface ClassifierContext {
  side: eSide;
  library: readonly HullFile[];
  time: number;
  /** Where the observer is, and how well its IRST and ESM work (0: not at all): for what they should have caught. */
  origin: Vec2;
  irst: number;
  esm: number;
}

/** An emitter model a hypothesis may carry, and whether it has parameters to match (a noise jammer has none). */
type Models = Partial<Record<eEmitterKind, readonly Emission[]>>;

interface Hypothesis {
  category: eCategory | null;
  /** The class rung's label: a fleet class's name, a torpedo's code, Rock, Debris, Chaff, Flare. */
  label: string;
  fleetClass?: eFleetClass;
  rank?: eRank;
  side?: eSide;
  blueprintId?: string;
  /** Cross-section on a log scale: a normal (mean, spread) or an even spread [lo, hi]; null: no echo. */
  rcs: { mean: number; spread: number } | { lo: number; hi: number } | null;
  /** The highest acceleration it can show, km/s². */
  maxAccel: number;
  /** What IRST reads of it when it shows any IR. */
  spectrum: eSpectralGroup | null;
  /** Radiator heat (relative to the fixed IR power reference, log scale), ships only: hotel load through every emitter on. */
  radiators?: { lo: number; hi: number };
  /** Its IR radiant intensity when not under power, if it shows any (log scale): a ship's radiators, a flare, a motor. */
  heat?: { lo: number; hi: number };
  emitters: Models;
  lnPrior: number;
}

const ln = Math.log;

/** The aspect factor's mean and spread on a log scale, for an even spread of aspects (from SENSOR_TUNING.rcs). */
function aspectSpread(): { mean: number; spread: number } {
  const { nose, beam } = SENSOR_TUNING.rcs;
  const n = 90;
  let sum = 0;
  let sum2 = 0;
  for (let i = 0; i < n; i++) {
    const off = Math.sin(((i + 0.5) / n) * (Math.PI / 2));
    const x = ln((nose + (beam - nose) * off) / beam);
    sum += x;
    sum2 += x * x;
  }
  const mean = sum / n;
  return { mean, spread: Math.sqrt(Math.max(0, sum2 / n - mean * mean)) };
}

/** Hulls built to commercial standards: no radar-absorbent skin. */
const BARE_HULLS: ReadonlySet<eFleetClass> = new Set([eFleetClass.Merchant, eFleetClass.Auxiliary]);

/**
 * A hull's radar cross-section in profile, m²: its silhouette (length × diameter × shape factor)
 * times its skin's reflectivity, radar-absorbent on warships, bare on merchants and auxiliaries.
 */
export function hullRcs(bp: ShipBlueprint): number {
  const { shapeFactor, coating, bare } = SENSOR_TUNING.rcs;
  const geometry = bp.massGeometry;
  return geometry.dryLength_m * 2 * geometry.tankRadius_m * shapeFactor * (BARE_HULLS.has(bp.fleetClass) ? bare : coating);
}

function shipHypothesis(bp: ShipBlueprint, side: eSide, lnPrior: number, aspect: { mean: number; spread: number }): Hypothesis {
  const mass = massBudget(bp);
  const suite = bp.ew;
  const [cold, hot] = radiatorIntensityRange(bp);
  const emitters: Models = {
    [eEmitterKind.Radar]: [bp.radar.emission],
    [eEmitterKind.Iff]: [SENSOR_TUNING.iff.interrogator[side]],
    [eEmitterKind.Transponder]: [SENSOR_TUNING.iff.transponder],
    [eEmitterKind.Equipment]: equipmentEmissions(bp),
  };
  if (bp.radar.fireControl.emission.prf_kHz > 0) emitters[eEmitterKind.FireControl] = [bp.radar.fireControl.emission];
  if (suite.jammer.power_kW > 0) emitters[eEmitterKind.Jammer] = [suite.emission];
  const hypothesis: Hypothesis = {
    category: eCategory.Vessel, label: FLEET_CLASSES[bp.fleetClass].name, fleetClass: bp.fleetClass, rank: rankOf(mass.wet), side,
    blueprintId: bp.id,
    rcs: { mean: ln(hullRcs(bp)) + aspect.mean, spread: Math.hypot(aspect.spread, SENSOR_TUNING.classifier.rcsSpread) },
    // Its drive at full thrust with empty tanks: the most it can show.
    maxAccel: bp.thruster.engine.thrust_kN / mass.dry / 1_000,
    spectrum: eSpectralGroup.Ship,
    radiators: { lo: ln(Math.max(1e-9, cold)), hi: ln(Math.max(1e-9, hot)) },
    emitters, lnPrior,
  };
  return { ...hypothesis, heat: hypothesis.radiators };
}

/** The ship designs the CMS knows of, by navy: both fleet registers, and the other hulls in service. */
function knownDesigns(): { bp: ShipBlueprint; side: eSide }[] {
  const designs: { bp: ShipBlueprint; side: eSide }[] = [];
  const seen = new Set<string>();
  const add = (bp: ShipBlueprint, side: eSide) => {
    if (seen.has(`${side}:${bp.id}`)) return;
    seen.add(`${side}:${bp.id}`);
    designs.push({ bp, side });
  };
  for (const projects of Object.values(FLEET_PROJECTS[eNavy.Imperial])) for (const bp of projects) add(bp, eSide.Blue);
  for (const projects of Object.values(FLEET_PROJECTS[eNavy.Royal])) for (const bp of projects) add(bp, eSide.Red);
  add(TRADER_BLUEPRINT, eSide.Neutral);
  return designs;
}

function buildHypotheses(): Hypothesis[] {
  const c = SENSOR_TUNING.classifier;
  const prior = c.prior;
  const aspect = aspectSpread();
  const out: Hypothesis[] = [];
  const designs = knownDesigns();
  const sides: eSide[] = [eSide.Blue, eSide.Red, eSide.Neutral];
  for (const side of sides) {
    const ofSide = designs.filter((design) => design.side === side);
    for (const { bp } of ofSide) out.push(shipHypothesis(bp, side, ln(prior.vessel / sides.length / ofSide.length), aspect));
  }
  for (const type of TORPEDO_TYPES) {
    const spec = TORPEDOES[type];
    out.push({
      category: eCategory.Ordnance, label: spec.code, rcs: { mean: ln(spec.rcs), spread: c.rcsSpread }, maxAccel: spec.motor.accel_kms2,
      spectrum: eSpectralGroup.Motor, heat: { lo: ln(spec.ir * c.faded), hi: ln(spec.ir) }, emitters: spec.seeker.active ? { [eEmitterKind.Seeker]: [spec.seeker.active.emission] } : {},
      lnPrior: ln(prior.ordnance / TORPEDO_TYPES.length),
    });
  }
  const chaff = SENSOR_TUNING.chaff;
  // Chaff fades from its load's cross-section, a flare from its heat, toward nothing over their lives.
  out.push({ category: eCategory.Decoy, label: 'Chaff', rcs: { lo: ln(chaff.rcsMin * c.faded), hi: ln(chaff.rcsMax) }, maxAccel: 0, spectrum: null, emitters: {}, lnPrior: ln(prior.chaff) });
  const flare = SENSOR_TUNING.flare;
  out.push({ category: eCategory.Decoy, label: 'Flare', rcs: null, maxAccel: 0, spectrum: eSpectralGroup.Flare, heat: { lo: ln(flare.ir * c.faded), hi: ln(flare.ir) }, emitters: {}, lnPrior: ln(prior.flare) });
  out.push({ category: eCategory.Rock, label: 'Rock', rcs: { lo: ln(c.rock.rcsMin), hi: ln(c.rock.rcsMax) }, maxAccel: 0, spectrum: null, emitters: {}, lnPrior: ln(prior.rock) });
  // A wreck's pieces: from a drive blast's small fragment of the smallest design to the stern piece
  // a broken hull of the largest leaves.
  const hulls = designs.map(({ bp }) => hullRcs(bp));
  const lo = Math.min(...hulls) * WEAPON_TUNING.fragments.rcsShare * SENSOR_TUNING.rcs.nose / SENSOR_TUNING.rcs.beam;
  const hi = Math.max(...hulls) * WEAPON_TUNING.sternPiece.rcsShare;
  out.push({ category: eCategory.Debris, label: 'Debris', rcs: { lo: ln(lo), hi: ln(hi) }, maxAccel: 0, spectrum: null, emitters: {}, lnPrior: ln(prior.debris) });
  // Noise: whatever fits nothing else. It is never shown; it only keeps the rungs honest.
  out.push({ category: null, label: 'Noise', rcs: { lo: ln(c.flatRcs.lo), hi: ln(c.flatRcs.hi) }, maxAccel: Infinity, spectrum: null, emitters: {}, lnPrior: ln(prior.noise) });
  return out;
}

let hypotheses: Hypothesis[] | undefined;
function allHypotheses(): Hypothesis[] {
  return (hypotheses ??= buildHypotheses());
}

/** The catalogue's distinct models of each kind, for the flat (outlier) density of its parameters. */
let catalogueSpan: { carrier: number; prf: number; pulse: number } | undefined;
function paramSpan(): { carrier: number; prf: number; pulse: number } {
  if (catalogueSpan) return catalogueSpan;
  const pulsed: Emission[] = [
    ...Object.values(RADARS).map((radar) => radar.emission), ...Object.values(FIRE_CONTROL).map((fc) => fc.emission),
    ...Object.values(SENSOR_TUNING.iff.interrogator), SENSOR_TUNING.iff.transponder,
    ...TORPEDO_TYPES.flatMap((type) => TORPEDOES[type].seeker.active ? [TORPEDOES[type].seeker.active.emission] : []),
  ].filter((emission) => emission.prf_kHz > 0);
  const span = (values: number[]) => Math.max(1, ln(Math.max(...values) / Math.min(...values)));
  const carriers = [...pulsed.map(e => e.band_GHz), ...knownDesigns().flatMap(({ bp }) => equipmentEmissions(bp).map(e => e.band_GHz))];
  return (catalogueSpan = { carrier: span(carriers), prf: span(pulsed.map((e) => e.prf_kHz)), pulse: span(pulsed.map((e) => e.pulse_us)) });
}

/** ln((1 − ε)·e^model + ε·e^flat): a feature's likelihood with its outlier share. */
function mixture(lnModel: number, lnFlat: number, epsilon: number): number {
  const a = ln(1 - epsilon) + lnModel;
  const b = ln(epsilon) + lnFlat;
  const top = Math.max(a, b);
  return top === -Infinity ? -Infinity : top + ln(Math.exp(a - top) + Math.exp(b - top));
}

const phi = normalCdf;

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
function likelihoods(track: Track, context: ClassifierContext, emitters: readonly EmitterEvidence[]): { ll: number[]; lines: string[] } {
  const c = SENSOR_TUNING.classifier;
  const list = allHypotheses();
  const ll = list.map((h) => h.lnPrior);
  const lines: string[] = [];
  const add = (each: (h: Hypothesis) => number) => {
    for (let i = 0; i < list.length; i++) ll[i] += each(list[i]);
  };
  const ranged = track.pos !== null && !track.acquiring;

  // Mean cross-section over its looks (TRK only: it needs a range). Each Swerling I look has a
  // relative spread (1 + s̄)/s̄; the running mean keeps about 3/snrSmoothing looks.
  if (ranged && (track.rcsLooks ?? 0) > 0 && track.rcs !== undefined) {
    const s = Math.max(track.snr ?? 1, 0.1);
    const looks = Math.min(track.rcsLooks!, 3 / SENSOR_TUNING.tracker.snrSmoothing);
    const sigma = (1 + s) / s / Math.sqrt(looks);
    const x = ln(Math.max(track.rcs, c.flatRcs.lo));
    const flat = -ln(ln(c.flatRcs.hi / c.flatRcs.lo));
    add((h) => mixture(h.rcs ? lnDensity(x, sigma, h.rcs) : -Infinity, flat, c.epsilon.rcs));
    lines.push(`RCS ${track.rcs.toFixed(2)} · ${track.rcsLooks} looks`);
  }

  // The highest acceleration it has shown: more than a design can give rules it out.
  if (ranged && (track.accel ?? 0) > 0) {
    const shown = track.accel!;
    add((h) => mixture(shown <= c.accelMargin * h.maxAccel ? 0 : -Infinity, 0, c.epsilon.accel));
    lines.push(`ACCEL ≥ ${(shown * 1_000).toFixed(1)} m/s²`);
  }

  // Infrared (§5.6). The spectrum its bright IR looks agree on, if they do.
  const ir = SENSOR_TUNING.ir;
  const spectrum = firmSpectrum(track);
  if (spectrum) {
    add((h) => mixture(h.spectrum === spectrum ? 0 : -Infinity, -ln(3), c.epsilon.ir));
    lines.push(`IR ${spectrum === eSpectralGroup.Ship ? (track.plumeAt !== undefined ? 'drive' : 'radiators') : spectrum === eSpectralGroup.Motor ? 'chemical motor' : 'flare'}`);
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
    const cold = !track.manoeuvring && (track.plumeAt === undefined || context.time - track.plumeAt > ir.smoothing_s);
    if (ranged && cold && track.irRadiant !== undefined && track.irRadiant > 0) {
      const x = ln(track.irRadiant);
      const flat = -ln(ln(c.flatIr.hi / c.flatIr.lo));
      add((h) => mixture(h.heat ? lnDensity(x, c.irSigma, h.heat) : -Infinity, flat, c.epsilon.ir));
      lines.push(`HEAT ${(track.irRadiant * 1e4).toFixed(1)}e-4`);
    }
  } else if (ranged && context.irst > 0) {
    // A look misses a source of intensity I when its averaged signal stays under the threshold:
    // P(miss) = Φ(T − I·x), x the look's SNR per unit intensity (§5.1). The IRST's moving average
    // makes successive looks alike: N looks weigh as N·(1 − ρ)/(1 + ρ) independent ones. Only
    // actual, clear receiver opportunities count, at the range estimated then. Repairing IRST or
    // moving closer cannot manufacture earlier looks.
    const looks = (track.irAbsence?.misses ?? []).filter((look) => context.time - look.time < ir.smoothing_s);
    const rho = irCorrelation();
    const independent = (1 - rho) / (1 + rho);
    let telling = false;
    add((h) => {
      if (!h.radiators) return 0;
      const intensity = Math.exp(h.radiators.lo);
      const lnMiss = independent * looks.reduce((sum, look) => sum + lnNormalCdf(ir.detectionSnr - intensity * look.exposure), 0);
      telling ||= lnMiss <= -1;
      return mixture(lnMiss, 0, c.epsilon.ir);
    });
    if (telling) lines.push('IR none');
  }

  // Each deliberate emitter is independent evidence. Module tones are a correlated spectrum:
  // average their log likelihoods so adding harmonics cannot multiply confidence without bound.
  const equipment = emitters.filter(evidence => evidence.estimate.kind === eEmitterKind.Equipment);
  if (equipment.length > 0) add(h => equipment.reduce((sum, evidence) => sum + emitterLikelihood(h, evidence), 0) / equipment.length);
  for (const evidence of emitters) {
    if (evidence.estimate.kind !== eEmitterKind.Equipment) add((h) => emitterLikelihood(h, evidence));
    lines.push(emitterLine(evidence));
  }

  // IFF: a reply names the hull it claims (a secure one from our navy cannot be faked); silence to
  // our interrogation says only that it is not one of ours, unless its transponder is off.
  const reply = track.iff ?? (track.iff === null ? undefined : track.lastIff);
  if (reply) {
    const epsilon = reply.side === context.side ? c.epsilon.secureIff : c.epsilon.iff;
    add((h) => mixture(h.side === reply.side && h.fleetClass === reply.fleetClass ? 0 : -Infinity, -ln(list.length), epsilon));
    lines.push(`IFF ${reply.pennant} ${reply.side.toUpperCase()}${track.iff ? '' : ' (last)'}`);
  } else if (track.iff === null) {
    add((h) => (h.side === context.side ? ln(c.friendSilent) : 0));
    lines.push('IFF no reply');
  }

  // A launch declaration names a navy.
  if (track.declaredSide) {
    const declared = track.declaredSide;
    add((h) => mixture(h.side === declared ? 0 : -Infinity, -ln(3), c.epsilon.iff));
    lines.push(`DECLARED ${declared.toUpperCase()}`);
  }
  return { ll, lines };
}

/** The models of each kind the catalogue knows, by name, for the evidence line. */
let modelNames: Map<Emission, string> | undefined;
function nameOf(emission: Emission): string | undefined {
  if (!modelNames) {
    modelNames = new Map();
    for (const [id, radar] of Object.entries(RADARS)) modelNames.set(radar.emission, `${id} set`);
    for (const [id, fc] of Object.entries(FIRE_CONTROL)) modelNames.set(fc.emission, `fire control ${id}`);
    for (const [side, mode] of Object.entries(SENSOR_TUNING.iff.interrogator)) modelNames.set(mode, `${side} IFF mode`);
    modelNames.set(SENSOR_TUNING.iff.transponder, 'transponder');
    for (const type of TORPEDO_TYPES) {
      const active = TORPEDOES[type].seeker.active;
      if (active) modelNames.set(active.emission, `${TORPEDOES[type].code} seeker`);
    }
  }
  return modelNames.get(emission);
}

const KIND_MODELS = (): Record<eEmitterKind, Emission[]> => ({
  [eEmitterKind.Radar]: Object.values(RADARS).map((radar) => radar.emission),
  [eEmitterKind.FireControl]: Object.values(FIRE_CONTROL).map((fc) => fc.emission).filter((e) => e.prf_kHz > 0),
  [eEmitterKind.Jammer]: [],
  [eEmitterKind.Iff]: Object.values(SENSOR_TUNING.iff.interrogator),
  [eEmitterKind.Transponder]: [SENSOR_TUNING.iff.transponder],
  [eEmitterKind.Seeker]: TORPEDO_TYPES.flatMap((type) => TORPEDOES[type].seeker.active ? [TORPEDOES[type].seeker.active.emission] : []),
  [eEmitterKind.Equipment]: knownDesigns().flatMap(({ bp }) => [...equipmentEmissions(bp)]),
});
let kindModels: Record<eEmitterKind, Emission[]> | undefined;

/** "RADAR 1.20 kHz · 20.0 µs → patrol set": what ESM measured, and the model it fits, if one does. */
function emitterLine(evidence: EmitterEvidence): string {
  const estimate = evidence.estimate;
  const kind = estimate.kind.toUpperCase();
  if (estimate.prf_kHz === 0) return `${kind} ${estimate.carrier_GHz.toFixed(3)} GHz${estimate.kind === eEmitterKind.Equipment ? ' tone' : ' noise'}`;
  const models = (kindModels ??= KIND_MODELS())[estimate.kind];
  let best: Emission | undefined;
  let bestD: number = SENSOR_TUNING.esm.paramGate;
  for (const model of models) {
    const d = emitterDistance(evidence, model);
    if (d <= bestD) {
      best = model;
      bestD = d;
    }
  }
  const name = best && nameOf(best);
  return `${kind} ${estimate.prf_kHz.toFixed(2)} kHz · ${estimate.pulse_us.toFixed(1)} µs${name ? ` → ${name}` : ''}`;
}

/**
 * Shared calculations for one estimate during one classifier pass. Catalogue models are shared
 * by many design hypotheses; the estimate itself remains mutable, so nothing survives the pass.
 */
interface EmitterEvidence {
  estimate: EmitterEstimate;
  flat: number;
  norm: number;
  absent: number;
  fingerprintPrf: number;
  fingerprintPulse: number;
  distances: Map<Emission, number>;
  pulseDistances: Map<Emission, number>;
  singleLikelihoods: Map<Emission, number>;
  score: (model: Emission) => number;
}

function emitterEvidence(estimate: EmitterEstimate): EmitterEvidence {
  const c = SENSOR_TUNING.classifier;
  const pulsed = estimate.prf_kHz > 0 && estimate.pulse_us > 0;
  const span = paramSpan();
  const flat = -ln(span.carrier * (pulsed ? span.prf * span.pulse : 1));
  const tol = SENSOR_TUNING.esm.fingerprint;
  const own = 1 / estimate.weight;
  const norm = -0.5 * ln(2 * Math.PI * (carrierVariance(estimate) + tol.carrier ** 2))
    + (pulsed ? -ln(2 * Math.PI) - 0.5 * ln((own + tol.prf ** 2) * (own + tol.pulse ** 2)) : 0);
  const evidence: EmitterEvidence = { estimate, flat, norm, absent: mixture(-Infinity, flat, c.epsilon.esm),
    fingerprintPrf: 0.5 * ln((own + tol.prf ** 2) / own), fingerprintPulse: 0.5 * ln((own + tol.pulse ** 2) / own),
    distances: new Map(), pulseDistances: new Map(), singleLikelihoods: new Map(),
    score: model => norm - 0.5 * emitterDistance(evidence, model) };
  return evidence;
}

function emitterDistance(evidence: EmitterEvidence, model: Emission): number {
  const known = evidence.distances.get(model);
  if (known !== undefined) return known;
  const distance = modelDistance(evidence.estimate, model);
  evidence.distances.set(model, distance);
  return distance;
}

const sortedEquipment = new WeakMap<readonly Emission[], readonly Emission[] | null>();

/**
 * Exact maximum for fixed equipment tones; exported for the full-scan equivalence regression.
 * `score` must use a common norm/variance and the model's carrier distance. For a positive
 * measured carrier, relative error is monotone on either side, so only its two neighbours can
 * win. Other input shapes take the original scan. Only immutable catalogue lists are indexed.
 */
export function bestEquipmentModelFit(models: readonly Emission[], carrier: number, score: (model: Emission) => number): number {
  let sorted = sortedEquipment.get(models);
  if (sorted === undefined) {
    sorted = Object.isFrozen(models) && models.every(model => Object.isFrozen(model)
      && Number.isFinite(model.band_GHz) && model.band_GHz > 0 && model.prf_kHz === 0 && model.pulse_us === 0)
      ? [...models].sort((a, b) => a.band_GHz - b.band_GHz) : null;
    // Mutable callers may change their model list between passes; do not retain their shape.
    if (Object.isFrozen(models) && models.every(model => Object.isFrozen(model))) sortedEquipment.set(models, sorted);
  }
  let best = -Infinity;
  if (sorted && carrier > 0 && Number.isFinite(carrier)) {
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid].band_GHz < carrier) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) best = Math.max(best, score(sorted[lo - 1]));
    if (lo < sorted.length) best = Math.max(best, score(sorted[lo]));
  } else {
    for (const model of models) best = Math.max(best, score(model));
  }
  return best;
}

/**
 * An emitter's likelihood under a hypothesis: the density of its carrier and any pulse timing
 * under the best of the hypothesis's models of that kind (the units' tolerance and the estimate's
 * own error), against an even spread over the catalogue's span for an outlier. A hypothesis with
 * no emitter of that kind takes only the outlier share. Continuous tones and noise carry only
 * a frequency; a radar's carrier uses its latest sample error, independently of the pulse dwell.
 */
function emitterLikelihood(h: Hypothesis, evidence: EmitterEvidence): number {
  const models = h.emitters[evidence.estimate.kind];
  if (!models) return evidence.absent;
  if (models.length === 1) {
    const known = evidence.singleLikelihoods.get(models[0]);
    if (known !== undefined) return known;
  }
  let best = -Infinity;
  if (evidence.estimate.kind === eEmitterKind.Equipment) {
    best = bestEquipmentModelFit(models, evidence.estimate.carrier_GHz, evidence.score);
  } else {
    for (const model of models) best = Math.max(best, evidence.norm - 0.5 * emitterDistance(evidence, model));
  }
  const result = mixture(best, evidence.flat, SENSOR_TUNING.classifier.epsilon.esm);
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
function groupHypotheses<T>(list: readonly Hypothesis[], keyOf: (h: Hypothesis) => T | undefined): PosteriorGroup<T>[] {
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

let ladderGroups: { category: PosteriorGroup<eCategory>[]; rank: PosteriorGroup<eRank>[];
  side: PosteriorGroup<eSide>[]; classes: Map<eCategory, PosteriorGroup<string>[]> } | undefined;
function groupedHypotheses(): NonNullable<typeof ladderGroups> {
  if (ladderGroups) return ladderGroups;
  const list = allHypotheses();
  const category = groupHypotheses(list, h => h.category ?? undefined);
  return (ladderGroups = { category, rank: groupHypotheses(list, h => h.rank), side: groupHypotheses(list, h => h.side),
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

/** The library's files by design and navy, built once per library. */
const filesByDesign = new WeakMap<readonly HullFile[], Map<string, HullFile[]>>();
function filesOf(library: readonly HullFile[], h: Hypothesis): readonly HullFile[] {
  let index = filesByDesign.get(library);
  if (!index) {
    index = new Map();
    for (const file of library) {
      const key = `${file.reply.side}:${file.blueprintId}`;
      const list = index.get(key);
      if (list) list.push(file);
      else index.set(key, [file]);
    }
    filesByDesign.set(library, index);
  }
  return index.get(`${h.side}:${h.blueprintId}`) ?? [];
}

/**
 * ln of how well one hull's units explain what ESM measured, against any unit of the design's
 * models (its likelihood ratio): the unit's density (its exact parameters, only the estimate's
 * error) over the model's (the units' tolerance as well), per axis, for every emitter the file
 * records and ESM has heard. Undefined when no such emitter has been heard.
 */
function fingerprintRatio(h: Hypothesis, file: HullFile, emitters: readonly EmitterEvidence[]): number | undefined {
  let lr: number | undefined;
  for (const evidence of emitters) {
    const estimate = evidence.estimate;
    if (estimate.prf_kHz === 0) continue;
    const unit = file.emitters.find((emitter) => emitter.kind === estimate.kind);
    const model = h.emitters[estimate.kind]?.[0];
    if (!unit || !model) continue;
    let distance = evidence.pulseDistances.get(model);
    if (distance === undefined) {
      distance = pulseModelDistance(estimate, model);
      evidence.pulseDistances.set(model, distance);
    }
    lr = (lr ?? 0) + evidence.fingerprintPrf + evidence.fingerprintPulse
      - 0.5 * (unitDistance(estimate, unit.params) - distance);
  }
  return lr;
}

/**
 * The hull (§5.6), jointly with the design: each design's likelihood gains the factor
 * F = q + Σ (1 − q)/n · LR over the n hulls of that design in the library (q: a hull the library
 * lacks), so a fingerprint that matches a known hull favours its design too. Returns ln F per
 * hypothesis, and each hull's share of its design's posterior, LR·(1 − q)/n / F.
 */
function hullFactors(emitters: readonly EmitterEvidence[], library: readonly HullFile[]): { lnF: number[]; shares: { index: number; file: HullFile; share: number }[] } {
  const q = SENSOR_TUNING.classifier.hullUnlisted;
  const list = allHypotheses();
  const lnF = list.map(() => 0);
  const shares: { index: number; file: HullFile; share: number }[] = [];
  if (emitters.length === 0) return { lnF, shares };
  for (let i = 0; i < list.length; i++) {
    const h = list[i];
    if (!h.blueprintId) continue;
    const files = filesOf(library, h);
    const ratios = files.map((file) => fingerprintRatio(h, file, emitters));
    if (!ratios.some((lr) => lr !== undefined)) continue;
    const prior = (1 - q) / files.length;
    const top = Math.max(0, ...ratios.map((lr) => lr ?? 0));
    const total = q * Math.exp(-top) + ratios.reduce((sum: number, lr) => sum + prior * Math.exp((lr ?? 0) - top), 0);
    lnF[i] = top + ln(total);
    for (const [k, file] of files.entries()) shares.push({ index: i, file, share: prior * Math.exp((ratios[k] ?? 0) - top) / total });
  }
  return { lnF, shares };
}

/** The categories whose objects never transmit: an ESM intercept on their bearing is of something else. */
const SILENT: readonly (eCategory | null)[] = [eCategory.Rock, eCategory.Debris, eCategory.Decoy, null];

function sameReply(a: IffReply | null | undefined, b: IffReply | null | undefined): boolean {
  return a === b || (!!a && !!b && a.side === b.side && a.pennant === b.pennant
    && a.fleetClass === b.fleetClass && a.prefix === b.prefix && a.rank === b.rank && a.name === b.name);
}

/**
 * Classify one track: its posterior, the ladder's rungs it has reached, its standard identity, and
 * the evidence lines for its contact card. Identification starts once the CMS holds the track: TRK,
 * or BRG for a bearing-only one (range-free evidence only, §5.8).
 */
export function classifyTrack(track: Track, context: ClassifierContext): void {
  const c = SENSOR_TUNING.classifier;
  if (track.status === eTrackStatus.Lost) return;
  // A track still to be proven is PENDING. ACQ and BRG take range-free evidence only (§5.8).
  if (track.status === eTrackStatus.Tentative) {
    track.identity = eStandardIdentity.Pending;
    track.classified = undefined;
    return;
  }
  // The posterior moves only with evidence: it is recomputed when the track took a plot or its
  // IFF answer, declaration, library or receiver effectiveness changed. Observer movement and
  // time alone (an absence or a silence) refresh within `refresh_s`, not on every moving tick.
  const stamp = track.classified;
  if (stamp && (stamp.time >= track.lastUpdate || (track.classSure && track.sideSure))
    && sameReply(stamp.iff, track.iff) && stamp.declared === track.declaredSide
    && stamp.hostileAct === track.hostileAct
    && stamp.library === context.library && stamp.irst === context.irst && stamp.esm === context.esm
    && context.time - stamp.time < c.refresh_s) return;
  track.classified = { time: context.time, iff: track.iff, declared: track.declaredSide, hostileAct: track.hostileAct,
    library: context.library, irst: context.irst, esm: context.esm };
  const emitters = (track.emitters ?? []).map(emitterEvidence);
  const { ll, lines } = likelihoods(track, context, emitters);
  const hulls = hullFactors(emitters, context.library);
  for (let i = 0; i < ll.length; i++) ll[i] += hulls.lnF[i];
  const p = posterior(ll);
  const list = allHypotheses();
  // The evidence alone, without the priors: what the observed features say of each hypothesis.
  const evidence = ll.map((value, i) => value - list[i].lnPrior);
  const show = c.show;
  const firm = c.firm;

  const groups = groupedHypotheses();
  const category = best(p, groups.category);
  const shown = category && category.p >= show ? category : undefined;
  track.category = shown?.value;
  track.categorySure = !!shown && shown.p >= firm;
  // eRank and navy belong to a vessel. The class rung follows the category; a class whose designs
  // span two ranks (a light and a heavy corvette) shows before its rank does.
  const vessel = shown?.value === eCategory.Vessel;
  const rank = vessel ? best(p, groups.rank) : undefined;
  track.rankGuess = rank && rank.p >= show ? rank.value : undefined;
  track.rankSure = !!track.rankGuess && rank!.p >= firm;
  const cls = shown ? best(p, groups.classes.get(shown.value)!) : undefined;
  track.classGuess = cls && cls.p >= show ? cls.value : undefined;
  track.classSure = !!track.classGuess && cls!.p >= firm;
  const side = vessel ? best(p, groups.side) : undefined;
  track.idSide = side && side.p >= show ? side.value : undefined;
  track.sideSure = !!track.idSide && side!.p >= firm;
  // The hull: its fingerprint, together with the radar's evidence of the hull (TRK and its echo).
  let hull: { file: HullFile; p: number } | undefined;
  if (track.classGuess && track.pos !== null && !track.acquiring && (track.rcsLooks ?? 0) > 0) {
    for (const { index, file, share } of hulls.shares) {
      const ph = p[index] * share;
      if (!hull || ph > hull.p) hull = { file, p: ph };
    }
  }
  track.hull = hull && hull.p >= show ? hull.file.reply : undefined;
  track.hullSure = !!track.hull && hull!.p >= firm;
  if (track.hull) lines.push(`FINGERPRINT ${track.hull.pennant} ${track.hull.name}`);
  // Nothing that transmits: an ESM intercept on its bearing is of something else.
  let silent = 0;
  for (let i = 0; i < list.length; i++) if (SILENT.includes(list[i].category)) silent += p[i];
  track.silent = silent >= firm;
  // Its LOCK on us is hostile behaviour, whatever its navy.
  const lockedUs = track.emitters?.some((estimate) => estimate.kind === eEmitterKind.FireControl
    && context.time - estimate.heard <= 2 * SENSOR_TUNING.esm.update_s) ?? false;
  if (lockedUs) lines.push('LOCK ON US');
  track.identity = standardIdentity(track, context, p, evidence, lockedUs);
  track.clues = lines;
}

/**
 * The standard identity. HOSTILE needs a hostile act (it attacked us) or evidence only the enemy
 * explains: features that some enemy design shows and no friendly or neutral design does, by a
 * likelihood margin the priors cannot supply. A probable enemy, or a LOCK on us, is SUSPECT.
 */
function standardIdentity(track: Track, context: ClassifierContext, p: readonly number[], evidence: readonly number[], lockedUs: boolean): eStandardIdentity {
  const c = SENSOR_TUNING.classifier;
  const reply = track.iff ?? (track.iff === null ? undefined : track.lastIff);
  if (reply && reply.side === context.side) return eStandardIdentity.Friend;
  if (track.hostileAct !== undefined) return eStandardIdentity.Hostile;
  const list = allHypotheses();
  const of = (side: eSide) => list.reduce((sum, h, i) => sum + (h.side === side ? p[i] : 0), 0);
  const enemies = [eSide.Blue, eSide.Red].filter((side) => side !== context.side && context.side !== eSide.Neutral);
  const hostile = enemies.reduce((sum, side) => sum + of(side), 0);
  if (context.side !== eSide.Neutral) {
    if (hostile >= c.firm && enemyOnly(list, evidence, enemies) >= c.enemyOnly) return eStandardIdentity.Hostile;
    if (hostile >= c.show || lockedUs) return eStandardIdentity.Suspect;
    if (of(context.side) >= c.show) return eStandardIdentity.AssumedFriend;
  }
  if (of(eSide.Neutral) >= c.firm) return eStandardIdentity.Neutral;
  // A round of unknown origin coming our way is a suspect.
  if (track.category === eCategory.Ordnance) return eStandardIdentity.Suspect;
  return eStandardIdentity.Unknown;
}

/**
 * How much better the best enemy design explains the evidence than the best design of any other
 * navy, ln: large only when some feature fits enemy designs and no one else's.
 */
function enemyOnly(list: readonly Hypothesis[], evidence: readonly number[], enemies: readonly eSide[]): number {
  let enemy = -Infinity;
  let other = -Infinity;
  for (let i = 0; i < list.length; i++) {
    const side = list[i].side;
    if (side === undefined) continue;
    if (enemies.includes(side)) enemy = Math.max(enemy, evidence[i]);
    else other = Math.max(other, evidence[i]);
  }
  return enemy - other;
}
