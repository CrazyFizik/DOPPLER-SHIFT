import { shadowed, type SpaceObject } from '../../environment';
import { type Vec2, angleOf, length, sub, wrapAngle } from '../../vec';
import { eStreamPurpose } from '../../enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { DetectionChances } from '../DetectionChances';
import { eObservationChannel, eSpectralClass, eBearingSensor, eObjectKind, eTrackSource } from '../enums';
import { SensorSuite, type ISensorUnitSpec } from '../catalog/SensorSuite';
import type { ObservationBuffer } from '../ObservationBuffer';
import type { ISensor } from './ISensor';
import type { ISenseContext } from './ISenseContext';
import { Signature, RadiansPerDegree, type ISignature } from '../signals/Signature';
import { LinkMargin } from '../LinkMargin';
import type { IBearingPlot, ISensorCell } from '../Observation';
import { SensorTuning } from '../SensorTuning';
import { InfraredBand, type IInfraredPassBand } from '../InfraredBand';

/** The infrared search and track set. */
export class Irst extends SubSystem<UnitSpec & { set: ISensorUnitSpec }> implements ISensor
{
    /** This tick's looks, on the IRST sample interval only. */
    public Observe(context: ISenseContext, _time: number, _dt: number, log: ObservationBuffer): void
    {
        if (!context.SampleIr)
        {
            return;
        }
        log.Configure(eObservationChannel.Infrared, Irst.Cell());
        const sources = context.DistantHeat.length === 0 ? context.Others : [...context.Others, ...context.DistantHeat];
        Irst.Receive(context.Own, sources, context.IrstEffectiveness, context.Random(eStreamPurpose.Ir), log, context.Bodies,
            SensorSuite.InfraredBand(this.spec.set));
    }

    /** A brief bright flash supplies direction only. It does not start or refresh a track. */
    public FlashBearing(own: Vec2, position: Vec2, bodies: readonly SpaceObject[]): number | null
    {
        const dx = position.x - own.x;
        const dy = position.y - own.y;
        if (this.effectiveness() <= 0 || (dx === 0 && dy === 0) || shadowed(bodies, own, position)) return null;
        return Math.atan2(dy, dx);
    }

    public override copy(): Irst
    {
        return this.copyStateTo(new Irst(this.spec));
    }

    /** The spectral classes IRST tells apart; a misread falls on one of the others. */
    private static readonly Spectra: readonly eSpectralClass[] = [
        eSpectralClass.Ntr, eSpectralClass.Fusion, eSpectralClass.Chemical,
        eSpectralClass.Flare, eSpectralClass.Radiator, eSpectralClass.Body,
    ];

    /**
     * Wide-field IR: a staring array whose noise is the star field. Each spot's signal is averaged over
     * `integration_s`, and a look sees it with the chance that the average clears `detectionSnr` (5σ): Pd = Φ(SNR − 5).
     * SNR = I·(R_ir/R)², bearing σ = hypot(floor, blurred spot / SNR): its centroid (BearingSigma_rad).
     * The brightest source of a resolution cell (`resolution_deg`) hides the rest: a cold hull beside a burning
     * one gives no plot of its own. Only the colour is drawn, right the more often the brighter the spot.
     */
    public static Receive(own: ISignature, others: readonly ISignature[], effectiveness: number, random: () => number, log?: ObservationBuffer,
        bodies: readonly SpaceObject[] = [], band: IInfraredPassBand = SensorTuning.ir.referenceBand_um): IBearingPlot[]
    {
        if (effectiveness <= 0) return [];
        const plots: IBearingPlot[] = [];
        const ir = SensorTuning.ir;
        const responseByClass: Partial<Record<eSpectralClass, number>> = {};
        const seen: { index: number; source: ISignature; bearing: number; snr: number }[] = [];
        others.forEach((source, index) =>
        {
            if (source.ir <= 0) return;
            const offset = sub(source.pos, own.pos);
            const range = length(offset);
            if (range === 0) return;
            const bearing = angleOf(offset);
            if (Signature.InBaffles(own, bearing) || shadowed(bodies, source.pos, own.pos, source.id)) return;
            // The signature is calibrated in the reference band; this receiver's band sees it by its colour.
            const colour = source.irClass ?? eSpectralClass.Radiator;
            const response = responseByClass[colour] ??= InfraredBand.Response(ir.colorTemperature_K[colour], band, ir.referenceBand_um);
            seen.push({ index, source, bearing, snr: LinkMargin.Infrared(source.ir * response, range, effectiveness) });
        });
        // Exact resolution is a split. Allow one turn's roundoff when wrapping at ±π.
        const pixel = ir.resolution_deg * RadiansPerDegree;
        const width = pixel - 2 * Math.PI * Number.EPSILON;
        // The brightest source of a cell is the spot. It outshines the dimmer ones.
        const spots: typeof seen = [];
        seen.sort((a, b) => Math.fround(b.snr) - Math.fround(a.snr) || a.source.id - b.source.id);
        for (const item of seen) if (!spots.some(spot => Math.abs(wrapAngle(item.bearing - spot.bearing)) < width)) spots.push(item);
        for (const { source, bearing, snr } of spots.sort((a, b) => a.index - b.index))
        {
            const chance = DetectionChances.Of(eTrackSource.Infrared, snr);
            if (!DetectionChances.Worth(chance))
            {
                log?.Miss(eObservationChannel.Infrared, source.id, snr, bearing, chance);
                continue;
            }
            const truth = source.irClass ?? eSpectralClass.Radiator;
            const spectral = source.kind === eObjectKind.Ejecta ? undefined
                : random() < 1 - Math.exp(-snr / ir.spectralSnr) ? truth : Irst.Spectra[Math.floor(random() * Irst.Spectra.length)];
            const plot: IBearingPlot = {
                kind: eBearingSensor.Ir, chance, objectId: source.id, bearing, radial: 0, err: Irst.BearingSigma_rad(snr),
                origin: { ...own.pos }, emitter: 'plume', snr, intensity: snr / effectiveness, spectral, correlation_s: ir.integration_s,
            };
            plots.push(plot);
            log?.HitBearing(plot, snr);
        }
        return plots;
    }

    /** The IRST's look: its sample period and its detector's resolution cell. */
    public static Cell(): ISensorCell
    {
        const ir = SensorTuning.ir;
        const pixel = ir.resolution_deg * RadiansPerDegree;
        return { Revisit_s: ir.update_s, Range_km: Infinity, Bearing_rad: pixel, Radial_kms: Infinity,
            BearingFloor_rad: ir.subpixelFloor * pixel, BearingLimit_rad: pixel,
            BearingField_km: ir.rangeRef_km / Math.sqrt(ir.detectionSnr) };
    }

    /**
     * The wide-field IRST's bearing error at `snr`, rad: the centroid of a spot blurred over
     * `blurPixels`, σ = hypot(floor, spot / SNR), the floor a fraction of a pixel. A saturating
     * source (SNR → ∞) is good to the floor.
     */
    public static BearingSigma_rad(snr: number): number
    {
        const ir = SensorTuning.ir;
        const pixel = ir.resolution_deg * RadiansPerDegree;
        return Math.hypot(ir.subpixelFloor * pixel, ir.blurPixels * pixel / snr);
    }
}
