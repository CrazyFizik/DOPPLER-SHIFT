// The evidence classifier (contact-picture study §5.6): what a track is, from what the CMS has
// measured of it, never from what it is. Each track's posterior over a fixed set of hypotheses
// (noise, a rock, debris, chaff, a flare, each torpedo type, each ship design of each navy) is the
// prior plus one log-likelihood per feature. The features are recomputed from the track's own
// statistics on every pass (its mean cross-section, its demonstrated acceleration, its IR spectrum
// and radiant heat, the emitters heard on it, IFF and a launch declaration), so nothing is counted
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
import { massBudget, RAIDER_BLUEPRINT, TRADER_BLUEPRINT, KESTREL_BLUEPRINT, type ShipBlueprint } from '../blueprints';
import { FLEET_PROJECTS } from '../fleetBlueprints';
import { FLEET_CLASSES, rankOf, StandardIdentity, type FleetClass, type IffReply, type Rank, type Side } from '../ship/registry';

export { StandardIdentity };
import { TORPEDOES, TORPEDO_TYPES } from '../weapons/torpedoBlueprints';
import { WEAPON_TUNING } from '../weapons/tuning';
import { modelDistance, unitDistance, type Emission, type EmitterEstimate, type EmitterKind, type EmitterParams } from './emission';
import { FIRE_CONTROL, RADARS } from './radarBlueprints';
import { SENSOR_TUNING } from './tuning';
import { firmSpectrum, trackPosition, type SpectralGroup, type Track } from './tracker';
import type { Vec2 } from '../vec';

/** The first rung of the ladder. Serialized values are the display codes. */
export enum Category {
  Vessel = 'VESSEL',
  Ordnance = 'ORDNANCE',
  Decoy = 'DECOY',
  Rock = 'ROCK',
  Debris = 'DEBRIS',
}

/** One entry of the hull library: a hull's identity and its emitters as intelligence recorded them. */
export interface HullFile {
  reply: IffReply;
  blueprintId: string;
  emitters: readonly { kind: EmitterKind; params: EmitterParams }[];
}

/** What the classifier needs besides the track: whose CMS this is, and its hull library. */
export interface ClassifierContext {
  side: Side;
  library: readonly HullFile[];
  time: number;
  /** Where the observer is, and how well its IRST and ESM work (0: not at all): for what they should have caught. */
  origin: Vec2;
  irst: number;
  esm: number;
}

/** An emitter model a hypothesis may carry, and whether it has parameters to match (a noise jammer has none). */
type Models = Partial<Record<EmitterKind, readonly Emission[]>>;

interface Hypothesis {
  category: Category | null;
  /** The class rung's label: a fleet class's name, a torpedo's code, Rock, Debris, Chaff, Flare. */
  label: string;
  fleetClass?: FleetClass;
  rank?: Rank;
  side?: Side;
  blueprintId?: string;
  /** Cross-section on a log scale: a normal (mean, spread) or an even spread [lo, hi]; null: no echo. */
  rcs: { mean: number; spread: number } | { lo: number; hi: number } | null;
  /** The highest acceleration it can show, km/s². */
  maxAccel: number;
  /** What IRST reads of it when it shows any IR. */
  spectrum: SpectralGroup | null;
  /** Radiator heat (relative to a full Kestrel plume, log scale), ships only: its hotel load, and with every emitter on. */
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

/** A hull's radar cross-section in profile, relative to Kestrel's: it scales with its area, (mass ratio)^(2/3). */
export function hullRcs(bp: ShipBlueprint): number {
  return (massBudget(bp).wet / massBudget(KESTREL_BLUEPRINT).wet) ** (2 / 3);
}

function shipHypothesis(bp: ShipBlueprint, side: Side, lnPrior: number, aspect: { mean: number; spread: number }): Hypothesis {
  const mass = massBudget(bp);
  const suite = bp.ew;
  const ir = SENSOR_TUNING.ir;
  const hotel = ir.hotelShare * bp.powerPlant.electric_MW;
  const draws = bp.radar.emission.draw_MW + bp.radar.fireControl.emission.draw_MW + (suite.jammerPower > 0 ? suite.emission.draw_MW : 0);
  const emitters: Models = {
    radar: [bp.radar.emission],
    iff: [SENSOR_TUNING.iff.interrogator[side]],
    xpdr: [SENSOR_TUNING.iff.transponder],
  };
  if (bp.radar.fireControl.emission.prf_kHz > 0) emitters.fc = [bp.radar.fireControl.emission];
  if (suite.jammerPower > 0) emitters.jammer = [suite.emission];
  const hypothesis: Hypothesis = {
    category: Category.Vessel, label: FLEET_CLASSES[bp.fleetClass].name, fleetClass: bp.fleetClass, rank: rankOf(mass.wet), side,
    blueprintId: bp.id,
    rcs: { mean: ln(hullRcs(bp)) + aspect.mean, spread: Math.hypot(aspect.spread, SENSOR_TUNING.classifier.rcsSpread) },
    // Its drive at full thrust with empty tanks: the most it can show.
    maxAccel: bp.thruster.engine.thrust_kN / mass.dry / 1_000,
    spectrum: 'ship',
    radiators: { lo: ln(Math.max(1e-9, hotel * ir.radiator_perMW)), hi: ln(Math.max(1e-9, (hotel + draws) * ir.radiator_perMW)) },
    emitters, lnPrior,
  };
  return { ...hypothesis, heat: hypothesis.radiators };
}

/** The ship designs the CMS knows of, by navy: both fleet registers, and the other hulls in service. */
function knownDesigns(): { bp: ShipBlueprint; side: Side }[] {
  const designs: { bp: ShipBlueprint; side: Side }[] = [];
  const seen = new Set<string>();
  const add = (bp: ShipBlueprint, side: Side) => {
    if (seen.has(`${side}:${bp.id}`)) return;
    seen.add(`${side}:${bp.id}`);
    designs.push({ bp, side });
  };
  for (const projects of Object.values(FLEET_PROJECTS.imperial)) for (const bp of projects) add(bp, 'blue');
  for (const projects of Object.values(FLEET_PROJECTS.royal)) for (const bp of projects) add(bp, 'red');
  add(RAIDER_BLUEPRINT, 'red');
  add(TRADER_BLUEPRINT, 'neutral');
  return designs;
}

function buildHypotheses(): Hypothesis[] {
  const c = SENSOR_TUNING.classifier;
  const prior = c.prior;
  const aspect = aspectSpread();
  const out: Hypothesis[] = [];
  const designs = knownDesigns();
  const sides: Side[] = ['blue', 'red', 'neutral'];
  for (const side of sides) {
    const ofSide = designs.filter((design) => design.side === side);
    for (const { bp } of ofSide) out.push(shipHypothesis(bp, side, ln(prior.vessel / sides.length / ofSide.length), aspect));
  }
  for (const type of TORPEDO_TYPES) {
    const spec = TORPEDOES[type];
    out.push({
      category: Category.Ordnance, label: spec.code, rcs: { mean: ln(spec.rcs), spread: c.rcsSpread }, maxAccel: spec.motor.accel_kms2,
      spectrum: 'motor', heat: { lo: ln(spec.ir * c.faded), hi: ln(spec.ir) }, emitters: spec.seeker.emission.prf_kHz > 0 ? { seeker: [spec.seeker.emission] } : {},
      lnPrior: ln(prior.ordnance / TORPEDO_TYPES.length),
    });
  }
  const chaff = SENSOR_TUNING.chaff;
  // Chaff fades from its load's cross-section, a flare from its heat, toward nothing over their lives.
  out.push({ category: Category.Decoy, label: 'Chaff', rcs: { lo: ln(chaff.rcsMin * c.faded), hi: ln(chaff.rcsMax) }, maxAccel: 0, spectrum: null, emitters: {}, lnPrior: ln(prior.chaff) });
  const flare = SENSOR_TUNING.flare;
  out.push({ category: Category.Decoy, label: 'Flare', rcs: null, maxAccel: 0, spectrum: 'flare', heat: { lo: ln(flare.ir * c.faded), hi: ln(flare.ir) }, emitters: {}, lnPrior: ln(prior.flare) });
  out.push({ category: Category.Rock, label: 'Rock', rcs: { lo: ln(c.rock.rcsMin), hi: ln(c.rock.rcsMax) }, maxAccel: 0, spectrum: null, emitters: {}, lnPrior: ln(prior.rock) });
  // A wreck's fragments: a share of a hull's cross-section, from the smallest design to the largest.
  const hulls = designs.map(({ bp }) => hullRcs(bp) * WEAPON_TUNING.debris.rcsShare);
  out.push({ category: Category.Debris, label: 'Debris', rcs: { lo: ln(Math.min(...hulls) * SENSOR_TUNING.rcs.nose / SENSOR_TUNING.rcs.beam), hi: ln(Math.max(...hulls)) }, maxAccel: 0, spectrum: null, emitters: {}, lnPrior: ln(prior.debris) });
  // Noise: whatever fits nothing else. It is never shown; it only keeps the rungs honest.
  out.push({ category: null, label: 'Noise', rcs: { lo: ln(c.flatRcs.lo), hi: ln(c.flatRcs.hi) }, maxAccel: Infinity, spectrum: null, emitters: {}, lnPrior: ln(prior.noise) });
  return out;
}

let hypotheses: Hypothesis[] | undefined;
function allHypotheses(): Hypothesis[] {
  return (hypotheses ??= buildHypotheses());
}

/** The catalogue's distinct models of each kind, for the flat (outlier) density of its parameters. */
let catalogueSpan: { prf: number; pulse: number } | undefined;
function paramSpan(): { prf: number; pulse: number } {
  if (catalogueSpan) return catalogueSpan;
  const pulsed: Emission[] = [
    ...Object.values(RADARS).map((radar) => radar.emission), ...Object.values(FIRE_CONTROL).map((fc) => fc.emission),
    ...Object.values(SENSOR_TUNING.iff.interrogator), SENSOR_TUNING.iff.transponder,
    ...TORPEDO_TYPES.map((type) => TORPEDOES[type].seeker.emission),
  ].filter((emission) => emission.prf_kHz > 0);
  const span = (values: number[]) => Math.max(1, ln(Math.max(...values) / Math.min(...values)));
  return (catalogueSpan = { prf: span(pulsed.map((e) => e.prf_kHz)), pulse: span(pulsed.map((e) => e.pulse_us)) });
}

/** ln((1 − ε)·e^model + ε·e^flat): a feature's likelihood with its outlier share. */
function mixture(lnModel: number, lnFlat: number, epsilon: number): number {
  const a = ln(1 - epsilon) + lnModel;
  const b = ln(epsilon) + lnFlat;
  const top = Math.max(a, b);
  return top === -Infinity ? -Infinity : top + ln(Math.exp(a - top) + Math.exp(b - top));
}

/** The error function (Abramowitz and Stegun 7.1.26, |error| < 1.5e-7). */
function erf(x: number): number {
  const s = Math.sign(x);
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
const phi = (x: number) => 0.5 * (1 + erf(x / Math.SQRT2));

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
function likelihoods(track: Track, context: ClassifierContext): { ll: number[]; lines: string[] } {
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
    lines.push(`IR ${spectrum === 'ship' ? (track.plumeAt !== undefined ? 'drive' : 'radiators') : spectrum === 'motor' ? 'chemical motor' : 'flare'}`);
  }
  const irSeen = track.sourceSeen.I !== undefined && context.time - track.sourceSeen.I <= ir.smoothing_s;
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
    // Absence: IRST looks at the whole sky every update. If over its smoothing time it never saw
    // this contact, a ship whose coolest radiators would have shown at this range is unlikely.
    // P(no look in n) = exp(−n·SNR) for IR detection, with the outlier share for a baffle or a fluke.
    const at = trackPosition(track, context.time)!;
    const range = Math.max(1, Math.hypot(at.x - context.origin.x, at.y - context.origin.y));
    const exposure = (ir.smoothing_s / ir.update_s) * (ir.rangeRef_km / range) ** 2 * context.irst;
    let telling = false;
    add((h) => {
      if (!h.radiators) return 0;
      const expected = exposure * Math.exp(h.radiators.lo);
      telling ||= expected >= 1;
      return mixture(-expected, 0, c.epsilon.ir);
    });
    if (telling) lines.push('IR none');
  }

  // Each emitter heard: its parameters against the models each hypothesis carries.
  for (const estimate of track.emitters ?? []) {
    add((h) => emitterLikelihood(h, estimate));
    lines.push(emitterLine(estimate));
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
    for (const type of TORPEDO_TYPES) modelNames.set(TORPEDOES[type].seeker.emission, `${TORPEDOES[type].code} seeker`);
  }
  return modelNames.get(emission);
}

const KIND_MODELS = (): Record<EmitterKind, Emission[]> => ({
  radar: Object.values(RADARS).map((radar) => radar.emission),
  fc: Object.values(FIRE_CONTROL).map((fc) => fc.emission).filter((e) => e.prf_kHz > 0),
  jammer: [],
  iff: Object.values(SENSOR_TUNING.iff.interrogator),
  xpdr: [SENSOR_TUNING.iff.transponder],
  seeker: TORPEDO_TYPES.map((type) => TORPEDOES[type].seeker.emission).filter((e) => e.prf_kHz > 0),
});
let kindModels: Record<EmitterKind, Emission[]> | undefined;

/** "RADAR 1.20 kHz · 20.0 µs → patrol set": what ESM measured, and the model it fits, if one does. */
function emitterLine(estimate: EmitterEstimate): string {
  const kind = estimate.kind.toUpperCase();
  if (estimate.prf_kHz === 0) return `${kind} noise`;
  const models = (kindModels ??= KIND_MODELS())[estimate.kind];
  let best: Emission | undefined;
  let bestD: number = SENSOR_TUNING.esm.paramGate;
  for (const model of models) {
    const d = modelDistance(estimate, model);
    if (d <= bestD) {
      best = model;
      bestD = d;
    }
  }
  const name = best && nameOf(best);
  return `${kind} ${estimate.prf_kHz.toFixed(2)} kHz · ${estimate.pulse_us.toFixed(1)} µs${name ? ` → ${name}` : ''}`;
}

/**
 * An emitter's likelihood under a hypothesis: the density of its measured PRF and pulse width
 * under the best of the hypothesis's models of that kind (the units' tolerance and the estimate's
 * own error), against an even spread over the catalogue's span for an outlier. A hypothesis with
 * no emitter of that kind takes only the outlier share. A noise jammer has no parameters: its
 * presence is the evidence.
 */
function emitterLikelihood(h: Hypothesis, estimate: EmitterEstimate): number {
  const c = SENSOR_TUNING.classifier;
  const models = h.emitters[estimate.kind];
  if (estimate.prf_kHz === 0 || estimate.pulse_us === 0) return mixture(models ? 0 : -Infinity, 0, c.epsilon.esm);
  const span = paramSpan();
  const flat = -ln(span.prf * span.pulse);
  if (!models) return mixture(-Infinity, flat, c.epsilon.esm);
  const tol = SENSOR_TUNING.esm.fingerprint;
  const own = 1 / estimate.weight;
  const norm = -ln(2 * Math.PI) - 0.5 * ln((own + tol.prf ** 2) * (own + tol.pulse ** 2));
  let best = -Infinity;
  for (const model of models) best = Math.max(best, norm - 0.5 * modelDistance(estimate, model));
  return mixture(best, flat, c.epsilon.esm);
}

/** A track's posterior, normalised (log-sum-exp). */
function posterior(ll: readonly number[]): number[] {
  const top = Math.max(...ll);
  const p = ll.map((x) => Math.exp(x - top));
  const total = p.reduce((sum, x) => sum + x, 0);
  return p.map((x) => x / total);
}

/** The value with the most probability, and its probability. */
function best<T>(p: readonly number[], keyOf: (h: Hypothesis) => T | undefined): { value: T; p: number } | undefined {
  const list = allHypotheses();
  const sums = new Map<T, number>();
  for (let i = 0; i < list.length; i++) {
    const key = keyOf(list[i]);
    if (key !== undefined) sums.set(key, (sums.get(key) ?? 0) + p[i]);
  }
  let out: { value: T; p: number } | undefined;
  for (const [value, sum] of sums) if (!out || sum > out.p) out = { value, p: sum };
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
function fingerprintRatio(h: Hypothesis, file: HullFile, emitters: readonly EmitterEstimate[]): number | undefined {
  const tol = SENSOR_TUNING.esm.fingerprint;
  let lr: number | undefined;
  for (const estimate of emitters) {
    if (estimate.prf_kHz === 0) continue;
    const unit = file.emitters.find((emitter) => emitter.kind === estimate.kind);
    const model = h.emitters[estimate.kind]?.[0];
    if (!unit || !model) continue;
    const own = 1 / estimate.weight;
    lr = (lr ?? 0) + 0.5 * ln((own + tol.prf ** 2) / own) + 0.5 * ln((own + tol.pulse ** 2) / own)
      - 0.5 * (unitDistance(estimate, unit.params) - modelDistance(estimate, model));
  }
  return lr;
}

/**
 * The hull (§5.6), jointly with the design: each design's likelihood gains the factor
 * F = q + Σ (1 − q)/n · LR over the n hulls of that design in the library (q: a hull the library
 * lacks), so a fingerprint that matches a known hull favours its design too. Returns ln F per
 * hypothesis, and each hull's share of its design's posterior, LR·(1 − q)/n / F.
 */
function hullFactors(track: Track, library: readonly HullFile[]): { lnF: number[]; shares: { index: number; file: HullFile; share: number }[] } {
  const q = SENSOR_TUNING.classifier.hullUnlisted;
  const list = allHypotheses();
  const lnF = list.map(() => 0);
  const shares: { index: number; file: HullFile; share: number }[] = [];
  const emitters = track.emitters ?? [];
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
const SILENT: readonly (Category | null)[] = [Category.Rock, Category.Debris, Category.Decoy, null];

/**
 * Classify one track: its posterior, the ladder's rungs it has reached, its standard identity, and
 * the evidence lines for its contact card. Identification starts once the CMS holds the track: TRK,
 * or BRG for a bearing-only one (range-free evidence only, §5.8).
 */
export function classifyTrack(track: Track, context: ClassifierContext): void {
  const c = SENSOR_TUNING.classifier;
  if (track.status === 'lost') return;
  // A track still to be proven is PENDING. ACQ and BRG take range-free evidence only (§5.8).
  if (track.status === 'tentative') {
    track.identity = StandardIdentity.Pending;
    return;
  }
  const { ll, lines } = likelihoods(track, context);
  const hulls = hullFactors(track, context.library);
  for (let i = 0; i < ll.length; i++) ll[i] += hulls.lnF[i];
  const p = posterior(ll);
  const list = allHypotheses();
  const show = c.show;
  const firm = c.firm;

  const category = best(p, (h) => h.category ?? undefined);
  const shown = category && category.p >= show ? category : undefined;
  track.category = shown?.value;
  track.categorySure = !!shown && shown.p >= firm;
  // Rank and navy belong to a vessel. The class rung follows the category; a class whose designs
  // span two ranks (a light and a heavy corvette) shows before its rank does.
  const vessel = shown?.value === Category.Vessel;
  const rank = vessel ? best(p, (h) => h.rank) : undefined;
  track.rankGuess = rank && rank.p >= show ? rank.value : undefined;
  track.rankSure = !!track.rankGuess && rank!.p >= firm;
  const cls = shown ? best(p, (h) => (h.category === shown.value ? h.label : undefined)) : undefined;
  track.classGuess = cls && cls.p >= show ? cls.value : undefined;
  track.classSure = !!track.classGuess && cls!.p >= firm;
  const side = vessel ? best(p, (h) => h.side) : undefined;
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
  const lockedUs = track.emitters?.some((estimate) => estimate.kind === 'fc') ?? false;
  if (lockedUs) lines.push('LOCK ON US');
  track.identity = standardIdentity(track, context, p, lockedUs);
  track.clues = lines;
}

function standardIdentity(track: Track, context: ClassifierContext, p: readonly number[], lockedUs: boolean): StandardIdentity {
  const c = SENSOR_TUNING.classifier;
  const reply = track.iff ?? (track.iff === null ? undefined : track.lastIff);
  if (reply && reply.side === context.side) return StandardIdentity.Friend;
  if (lockedUs) return StandardIdentity.Hostile;
  const list = allHypotheses();
  const of = (side: Side) => list.reduce((sum, h, i) => sum + (h.side === side ? p[i] : 0), 0);
  const enemies = (['blue', 'red'] as Side[]).filter((side) => side !== context.side && context.side !== 'neutral');
  const hostile = enemies.reduce((sum, side) => sum + of(side), 0);
  if (context.side !== 'neutral') {
    if (hostile >= c.firm) return StandardIdentity.Hostile;
    if (hostile >= c.show) return StandardIdentity.Suspect;
    if (of(context.side) >= c.show) return StandardIdentity.AssumedFriend;
  }
  if (of('neutral') >= c.firm) return StandardIdentity.Neutral;
  // A round of unknown origin coming our way is a suspect.
  if (track.category === Category.Ordnance) return StandardIdentity.Suspect;
  return StandardIdentity.Unknown;
}
