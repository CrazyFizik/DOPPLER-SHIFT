import { designAcceleration, exclusiveOperator, massBudget, SHIPS, type ShipBlueprint } from '../../blueprints';
import { RCS_CHANNEL_SHARE } from '../../flight/vernier/dynamics';
import { SHIP_TYPES, rankOf } from '../../ship/registry';
import { driveIntensity } from '../../ship/thermalSignature';
import { radiatorIntensityRange } from '../../ship/electricalBudget';
import { designLines, equipmentEmissions } from '../../ship/electromagneticSignature';
import { ChannelPlan, type IDesignSpectrum } from '../ChannelPlan';
import { RadarEquation } from '../radar/RadarEquation';
import { BandPlan } from '../../comms/BandPlan';
import type { TorpedoBlueprint } from '../../weapons/catalog/TorpedoBlueprint';
import { TORPEDOES, TORPEDO_TYPES } from '../../weapons/catalog/TorpedoCatalogue';
import { WEAPON_TUNING } from '../../weapons/tuning';
import type { IEmission } from '../signals/Emission';
import { SensorTuning } from '../SensorTuning';
import { LargeBodies } from '../../LargeBodies';
import type { eShipType, eShipRank, eSide } from '../../ship/enums';
import { eEmitterKind, eSpectralGroup, eCategory } from '../enums';
import { Signature } from '../signals/Signature';

/** An emitter model a hypothesis may carry, and whether it has parameters to match (a noise jammer has none). */
type Models = Partial<Record<eEmitterKind, readonly IEmission[]>>;

export interface IHypothesis
{
    category: eCategory | null;
    /** The class rung's label: a fleet class's name, a torpedo's code, Rock, Debris, Chaff, Flare. */
    label: string;
    ShipType?: eShipType;
    rank?: eShipRank;
    /** An exclusive operator only. A public design carries no nationality. */
    side?: eSide;
    blueprintId?: string;
    ShipClass?: string;
    /** Nominal drive light in the fitted receiver band, on the same scale as a reported intensity. */
    jet?: number;
    /** Cross-section on a log scale: a normal (mean, spread) or an even spread [lo, hi]; null: no echo. */
    rcs: { mean: number; spread: number } | { lo: number; hi: number } | null;
    /** Rated main drive at full mass for ships, motor limit for ordnance, km/s². */
    maxAccel: number;
    /** Extra translation available to a light ship, km/s². */
    translationAccel?: number;
    /** What IRST reads of it when it shows any IR. */
    spectrum: eSpectralGroup | null;
    /** Radiator heat (relative to the fixed IR power reference, log scale), ships only: hotel load through every emitter on. */
    radiators?: { lo: number; hi: number };
    /** Its IR radiant intensity when not under power, if it shows any (log scale): a ship's radiators, a flare, a motor. */
    heat?: { lo: number; hi: number };
    emitters: Models;
    /** A ship design's leakage spectrum on the channel plan, coasting and at full thrust. */
    design?: { coast: IDesignSpectrum; burn: IDesignSpectrum };
    lnPrior: number;
}

/** Derive the hypotheses used to build one shared comparison table. */
export class IdentityProfiles
{
    private constructor() {}

    /** The aspect factor's mean and spread on a log scale, for an even spread of aspects (from SensorTuning.rcs). */
    private static AspectSpread(): { mean: number; spread: number }
    {
        const { nose, beam } = SensorTuning.rcs;
        // Midpoint quadrature over the symmetric quarter-circle in one-degree cells.
        const n = 90;
        let sum = 0;
        let sum2 = 0;
        for (let i = 0; i < n; i++)
        {
            const off = Math.sin(((i + 0.5) / n) * (Math.PI / 2));
            const x = Math.log((nose + (beam - nose) * off) / beam);
            sum += x;
            sum2 += x * x;
        }
        const mean = sum / n;
        return { mean, spread: Math.sqrt(Math.max(0, sum2 / n - mean * mean)) };
    }

    /** Only the fitted equipment belongs to the project. A terminal can change networks. */
    private static DesignSpectra(bp: ShipBlueprint): { coast: IDesignSpectrum; burn: IDesignSpectrum }
    {
        const lines = designLines(bp);
        const at = (thrust: number): IDesignSpectrum => ChannelPlan.Spectrum(lines.map(line => ({
            band_GHz: line.band_GHz,
            power: RadarEquation.EsmPowerOfEirp(line.eirp_W + thrust * line.thrustEirp_W, line.band_GHz),
        })));
        return { coast: at(0), burn: at(1) };
    }

    private static ShipHypothesis(bp: ShipBlueprint, side: eSide | undefined, lnPrior: number, aspect: { mean: number; spread: number }): IHypothesis
    {
        const mass = massBudget(bp);
        const suite = bp.ew;
        const engine = bp.thruster.engine;
        const [cold, hot] = radiatorIntensityRange(bp);
        const emitters: Models = {
            [eEmitterKind.Radar]: [bp.radar.emission],
            [eEmitterKind.Iff]: side ? [SensorTuning.iff.interrogator[side]] : Object.values(SensorTuning.iff.interrogator),
            [eEmitterKind.Transponder]: [SensorTuning.iff.transponder],
            [eEmitterKind.Equipment]: [...equipmentEmissions(bp), ...BandPlan.LeakEmissions()],
            [eEmitterKind.Datalink]: BandPlan.BurstEmissions(),
        };
        if (bp.radar.fireControl.emission.prf_kHz > 0) emitters[eEmitterKind.FireControl] = [bp.radar.fireControl.emission];
        if (suite.jammer.power_kW > 0) emitters[eEmitterKind.Jammer] = [suite.emission];
        const intensityFloor = 1e-9; // Positive floor for log intensity on an unpowered hull.
        const hypothesis: IHypothesis = {
            category: eCategory.Vessel, label: SHIP_TYPES[bp.shipType].name, ShipType: bp.shipType, rank: rankOf(mass.wet), side,
            blueprintId: bp.id, ShipClass: bp.name,
            jet: driveIntensity(engine),
            rcs: { mean: Math.log(Signature.HullRcs(bp)) + aspect.mean, spread: Math.hypot(aspect.spread, SensorTuning.classifier.rcsSpread) },
            maxAccel: designAcceleration(bp),
            translationAccel: RCS_CHANNEL_SHARE * bp.thruster.rcs.translationThrust_kN / (1_000 * mass.dry),
            spectrum: eSpectralGroup.Ship,
            radiators: { lo: Math.log(Math.max(intensityFloor, cold)), hi: Math.log(Math.max(intensityFloor, hot)) },
            emitters, design: IdentityProfiles.DesignSpectra(bp), lnPrior,
        };
        return { ...hypothesis, heat: hypothesis.radiators };
    }

    /** One physical hypothesis per project. Listing it in another fleet adds no evidence. */
    public static KnownDesigns(): { bp: ShipBlueprint; side?: eSide }[]
    {
        return Object.values(SHIPS).map(bp => ({ bp, side: exclusiveOperator(bp) }));
    }

    public static Build(): readonly IHypothesis[]
    {
        const c = SensorTuning.classifier;
        const prior = c.prior;
        const aspect = IdentityProfiles.AspectSpread();
        const out: IHypothesis[] = [];
        const designs = IdentityProfiles.KnownDesigns();
        const lnPrior = Math.log(prior.vessel / designs.length);
        for (const { bp, side } of designs) out.push(IdentityProfiles.ShipHypothesis(bp, side, lnPrior, aspect));
        // A second guidance fit on the same observable body adds a possible
        // emission. It must not add prior mass or a new random profile rival.
        const bodiesBySignature: TorpedoBlueprint[][] = [];
        for (const type of TORPEDO_TYPES)
        {
            const spec = TORPEDOES[type];
            const body = bodiesBySignature.find(([other]) => other.rcs === spec.rcs && other.ir === spec.ir
                && other.motor.accel_kms2 === spec.motor.accel_kms2);
            if (body) body.push(spec);
            else bodiesBySignature.push([spec]);
        }
        for (const fits of bodiesBySignature)
        {
            const spec = fits[0];
            const emissions = fits.flatMap(fit => fit.seeker.active ? [fit.seeker.active.emission] : []);
            out.push({
                category: eCategory.Ordnance, label: fits.map(fit => fit.code).join('/'), rcs: { mean: Math.log(spec.rcs), spread: c.rcsSpread }, maxAccel: spec.motor.accel_kms2,
                spectrum: eSpectralGroup.Motor, heat: { lo: Math.log(spec.ir * c.faded), hi: Math.log(spec.ir) },
                emitters: emissions.length ? { [eEmitterKind.Seeker]: emissions } : {},
                lnPrior: Math.log(prior.ordnance / bodiesBySignature.length),
            });
        }
        // One chaff hypothesis spans all fitted dispensers. The observer does not know who released a kit.
        const kits = designs.map(({ bp }) => bp.cmee.rcs_m2);
        if (kits.length)
        {
            const rcs = { lo: Math.log(Math.min(...kits) * c.faded), hi: Math.log(Math.max(...kits)) };
            out.push({
                category: eCategory.Decoy, label: 'Chaff', rcs,
                maxAccel: 0, spectrum: null, emitters: {}, lnPrior: Math.log(prior.chaff),
            });
        }
        const flare = SensorTuning.flare;
        out.push({
            category: eCategory.Decoy, label: 'Flare', rcs: null,
            maxAccel: 0, spectrum: eSpectralGroup.Flare,
            heat: { lo: Math.log(flare.ir * c.faded), hi: Math.log(flare.ir) }, emitters: {}, lnPrior: Math.log(prior.flare),
        });
        // The large bodies in play, from the smallest of the smallest class to the largest of the largest.
        const bodies = LargeBodies.InPlay();
        const rock = { lo: Math.log(LargeBodies.CrossSection(bodies[0].from_km)), hi: Math.log(LargeBodies.CrossSection(bodies[bodies.length - 1].to_km)) };
        out.push({
            category: eCategory.Rock, label: 'Rock', rcs: rock,
            maxAccel: 0, spectrum: eSpectralGroup.Body, emitters: {}, lnPrior: Math.log(prior.rock),
        });
        // A wreck's pieces: from a drive blast's small fragment of the smallest design to the stern piece
        // a broken hull of the largest leaves.
        const hulls = designs.map(({ bp }) => Signature.HullRcs(bp));
        const lo = Math.min(...hulls) * WEAPON_TUNING.fragments.rcsShare * SensorTuning.rcs.nose / SensorTuning.rcs.beam;
        const hi = Math.max(...hulls) * WEAPON_TUNING.sternPiece.rcsShare;
        out.push({
            category: eCategory.Debris, label: 'Debris', rcs: { lo: Math.log(lo), hi: Math.log(hi) },
            maxAccel: 0, spectrum: null, emitters: {}, lnPrior: Math.log(prior.debris),
        });
        // Noise: whatever fits nothing else. It is never shown; it only keeps the rungs honest.
        out.push({
            category: null, label: 'Noise', rcs: { lo: Math.log(c.flatRcs.lo), hi: Math.log(c.flatRcs.hi) },
            maxAccel: Infinity, spectrum: null, emitters: {}, lnPrior: Math.log(prior.noise),
        });
        return out;
    }
}
