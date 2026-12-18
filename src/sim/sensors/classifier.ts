// Shared design catalogue, identification contracts and emitter descriptions.
import { exclusiveOperator, massBudget, SHIPS, type ShipBlueprint } from '../blueprints';
import { SHIP_TYPES, rankOf, type IffReply } from '../ship/registry';
import { jetIntensity } from '../ship/thermalSignature';
import { radiatorIntensityRange } from '../ship/electricalBudget';
import { designLines, equipmentEmissions } from '../ship/electromagneticSignature';
import { ChannelPlan, type DesignSpectrum } from './ChannelPlan';
import { esmPowerOfEirp } from './radarEquation';
import { BandPlan } from '../comms/BandPlan';
import { TORPEDOES, TORPEDO_TYPES } from '../weapons/torpedoBlueprints';
import { WEAPON_TUNING } from '../weapons/tuning';
import { modelDistance, type Emission, type EmitterEstimate, type EmitterParams } from './emission';
import { FIRE_CONTROL, RADARS } from './radarBlueprints';
import { SENSOR_TUNING } from './tuning';
import { LargeBodies } from '../LargeBodies';
import type { Signature } from './signature';
import type { RadarBlueprint } from './radarBlueprints';
import { eShipType, type eShipRank, eSide } from '../ship/enums';
import { eEmitterKind, eSpectralGroup, eCategory } from './enums';

/** One entry of the hull library: a hull's identity and its emitters as intelligence recorded them. */
export interface HullFile {
  /** Private match input for observed profiles. */
  source?: number;
  reply: IffReply;
  blueprintId: string;
  emitters: readonly { kind: eEmitterKind; params: EmitterParams }[];
}

/** What the classifier needs besides the track: whose CMS this is, and its hull library. */
export interface ClassifierContext {
  side: eSide;
  library: readonly HullFile[];
  time: number;
  /** Observer processing capacity for new measurements only. */
  creditRate?: number;
  seed?: number;
  receiver?: RadarBlueprint;
  samples?: ReadonlyMap<number, Pick<Signature, 'kind' | 'blueprintId' | 'wreck'>>;
}

/** An emitter model a hypothesis may carry, and whether it has parameters to match (a noise jammer has none). */
type Models = Partial<Record<eEmitterKind, readonly Emission[]>>;

export interface IdentityPosterior {
  readonly category: number;
  readonly rank: number;
  readonly shipType: number;
  readonly side: number;
  readonly design: number;
  readonly hull: number;
}

export interface Hypothesis {
  category: eCategory | null;
  /** The class rung's label: a fleet class's name, a torpedo's code, Rock, Debris, Chaff, Flare. */
  label: string;
  ShipType?: eShipType;
  rank?: eShipRank;
  /** An exclusive operator only. A public design carries no nationality. */
  side?: eSide;
  blueprintId?: string;
  ShipClass?: string;
  /** Peak acceleration with the nominal full load, km/s². */
  fullAccel?: number;
  /** Nominal drive light in the fitted receiver band, on the same scale as a reported intensity. */
  jet?: number;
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
  /** A ship design's leakage spectrum on the channel plan, coasting and at full thrust. */
  design?: { coast: DesignSpectrum; burn: DesignSpectrum };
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
const BARE_HULLS: ReadonlySet<eShipType> = new Set([eShipType.Merchant, eShipType.Auxiliary]);

/**
 * A hull's radar cross-section in profile, m²: its silhouette (length × diameter × shape factor)
 * times its skin's reflectivity, radar-absorbent on warships, bare on merchants and auxiliaries.
 */
export function hullRcs(bp: ShipBlueprint): number {
  const { shapeFactor, coating, bare } = SENSOR_TUNING.rcs;
  const geometry = bp.massGeometry;
  return geometry.dryLength_m * 2 * geometry.tankRadius_m * shapeFactor * (BARE_HULLS.has(bp.shipType) ? bare : coating);
}

/** Per-kit peak cross-section range in m², fixed by design before launch. */
export function chaffPeakRcs(bp: ShipBlueprint): { lo: number; hi: number }
{
    const hull = hullRcs(bp);
    const { minRcsShare, maxRcsShare } = SENSOR_TUNING.chaff;
    return { lo: hull * minRcsShare, hi: hull * maxRcsShare };
}

/** Only the fitted equipment belongs to the project. A terminal can change networks. */
function designSpectra(bp: ShipBlueprint): { coast: DesignSpectrum; burn: DesignSpectrum } {
  const lines = designLines(bp);
  const at = (thrust: number) => ChannelPlan.Spectrum(lines.map((line) => ({ band_GHz: line.band_GHz, power: esmPowerOfEirp(line.eirp_W + thrust * line.thrustEirp_W, line.band_GHz) })));
  return { coast: at(0), burn: at(1) };
}

function shipHypothesis(bp: ShipBlueprint, side: eSide | undefined, lnPrior: number, aspect: { mean: number; spread: number }): Hypothesis {
  const mass = massBudget(bp);
  const suite = bp.ew;
  const engine = bp.thruster.engine;
  const [cold, hot] = radiatorIntensityRange(bp);
  const emitters: Models = {
    [eEmitterKind.Radar]: [bp.radar.emission],
    [eEmitterKind.Iff]: side ? [SENSOR_TUNING.iff.interrogator[side]] : Object.values(SENSOR_TUNING.iff.interrogator),
    [eEmitterKind.Transponder]: [SENSOR_TUNING.iff.transponder],
    [eEmitterKind.Equipment]: [...equipmentEmissions(bp), ...BandPlan.LeakEmissions()],
    [eEmitterKind.Datalink]: BandPlan.BurstEmissions(),
  };
  if (bp.radar.fireControl.emission.prf_kHz > 0) emitters[eEmitterKind.FireControl] = [bp.radar.fireControl.emission];
  if (suite.jammer.power_kW > 0) emitters[eEmitterKind.Jammer] = [suite.emission];
  const hypothesis: Hypothesis = {
    category: eCategory.Vessel, label: SHIP_TYPES[bp.shipType].name, ShipType: bp.shipType, rank: rankOf(mass.wet), side,
    blueprintId: bp.id, ShipClass: bp.name,
    fullAccel: engine.thrust_kN / mass.wet / 1_000,
    jet: jetIntensity(engine.thrust_kN, engine.exhaustVelocity_kms, engine.plumeResponse),
    rcs: { mean: ln(hullRcs(bp)) + aspect.mean, spread: Math.hypot(aspect.spread, SENSOR_TUNING.classifier.rcsSpread) },
    // Its drive at full thrust with empty tanks: the most it can show.
    maxAccel: bp.thruster.engine.thrust_kN / mass.dry / 1_000,
    spectrum: eSpectralGroup.Ship,
    radiators: { lo: ln(Math.max(1e-9, cold)), hi: ln(Math.max(1e-9, hot)) },
    emitters, design: designSpectra(bp), lnPrior,
  };
  return { ...hypothesis, heat: hypothesis.radiators };
}

/** One physical hypothesis per project. Listing it in another fleet adds no evidence. */
export function knownDesigns(): { bp: ShipBlueprint; side?: eSide }[] {
  return Object.values(SHIPS).map(bp => ({ bp, side: exclusiveOperator(bp) }));
}

function buildHypotheses(): Hypothesis[] {
  const c = SENSOR_TUNING.classifier;
  const prior = c.prior;
  const aspect = aspectSpread();
  const out: Hypothesis[] = [];
  const designs = knownDesigns();
  const lnPrior = ln(prior.vessel / designs.length);
  for (const { bp, side } of designs) out.push(shipHypothesis(bp, side, lnPrior, aspect));
  for (const type of TORPEDO_TYPES) {
    const spec = TORPEDOES[type];
    out.push({
      category: eCategory.Ordnance, label: spec.code, rcs: { mean: ln(spec.rcs), spread: c.rcsSpread }, maxAccel: spec.motor.accel_kms2,
      spectrum: eSpectralGroup.Motor, heat: { lo: ln(spec.ir * c.faded), hi: ln(spec.ir) }, emitters: spec.seeker.active ? { [eEmitterKind.Seeker]: [spec.seeker.active.emission] } : {},
      lnPrior: ln(prior.ordnance / TORPEDO_TYPES.length),
    });
  }
  // One chaff hypothesis spans all fitted dispensers. The observer does not know who released a kit.
  const kits = designs.filter(({ bp }) => bp.ew.decoyKits > 0).map(({ bp }) => chaffPeakRcs(bp));
  if (kits.length)
  {
      const rcs = { lo: ln(Math.min(...kits.map(k => k.lo)) * c.faded), hi: ln(Math.max(...kits.map(k => k.hi))) };
      out.push({ category: eCategory.Decoy, label: 'Chaff', rcs, maxAccel: 0, spectrum: null, emitters: {}, lnPrior: ln(prior.chaff) });
  }
  const flare = SENSOR_TUNING.flare;
  out.push({ category: eCategory.Decoy, label: 'Flare', rcs: null, maxAccel: 0, spectrum: eSpectralGroup.Flare, heat: { lo: ln(flare.ir * c.faded), hi: ln(flare.ir) }, emitters: {}, lnPrior: ln(prior.flare) });
  // The large bodies in play, from the smallest of the smallest class to the largest of the largest.
  const bodies = LargeBodies.InPlay();
  const rock = { lo: ln(LargeBodies.CrossSection(bodies[0].from_km)), hi: ln(LargeBodies.CrossSection(bodies[bodies.length - 1].to_km)) };
  out.push({ category: eCategory.Rock, label: 'Rock', rcs: rock, maxAccel: 0, spectrum: eSpectralGroup.Body, emitters: {}, lnPrior: ln(prior.rock) });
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
export function allHypotheses(): Hypothesis[] {
  return (hypotheses ??= buildHypotheses());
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
  [eEmitterKind.Equipment]: [...knownDesigns().flatMap(({ bp }) => [...equipmentEmissions(bp)]), ...BandPlan.LeakEmissions()],
  [eEmitterKind.Datalink]: [...BandPlan.BurstEmissions(), BandPlan.DistressEmission()],
});
let kindModels: Record<eEmitterKind, Emission[]> | undefined;

/** A uniquely resolved fleet pattern can suggest an operator. Open traffic cannot. */
export function radioHint(lines: readonly EmitterEstimate[] | undefined): eSide | undefined {
  let hint: eSide | undefined;
  for (const line of lines ?? []) {
    if (line.kind !== eEmitterKind.Iff && line.kind !== eEmitterKind.Datalink) continue;
    const matches = Object.values(eSide).filter(side => {
      const mode = line.kind === eEmitterKind.Iff ? SENSOR_TUNING.iff.interrogator[side]
        : BandPlan.BurstEmission(BandPlan.NetOf(side));
      return modelDistance(line, mode) <= SENSOR_TUNING.esm.paramGate;
    });
    if (matches.length !== 1) continue;
    const [side] = matches;
    if (line.kind === eEmitterKind.Datalink && side === eSide.Neutral) continue;
    if (hint && hint !== side) return undefined;
    hint = side;
  }
  return hint;
}

/** "RADAR 1.20 kHz · 20.0 µs → patrol set": what ESM measured, and the model it fits, if one does. */
export function describeEmitter(estimate: EmitterEstimate): string {
  const kind = estimate.kind.toUpperCase();
  if (estimate.prf_kHz === 0) return `${kind} ${estimate.carrier_GHz.toFixed(3)} GHz${estimate.kind === eEmitterKind.Equipment ? ' tone' : ' noise'}`;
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
  return `${kind} ${estimate.prf_kHz.toFixed(2)} kHz / ${estimate.pulse_us.toFixed(1)} µs${name ? ` → ${name}` : ''}`;
}
