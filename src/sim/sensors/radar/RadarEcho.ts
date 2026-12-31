import { add, angleOf, dot, fromAngle, length, scale, sub, wrapAngle, type Vec2 } from '../../vec';
import { MarkerMotion } from '../MarkerMotion';
import type { IKinematics } from '../picture/IContactPicture';
import { type IDrfmGhost, type ISignature, Signature, RadiansPerDegree } from '../signals/Signature';
import type { IRadarBlueprint } from '../catalog/RadarBlueprints';
import { fieldAt, type Environment } from '../../environment';
import { Detection } from '../signals/Detection';
import { RadarEquation } from './RadarEquation';
import { SensorTuning } from '../SensorTuning';
import { Waveform } from '../Waveform';
import { eRadarProcessing, eRangeDoppler, eRangeSensor } from '../enums';
import type { IPrecision, ISensorCell, IVelocityProjection } from '../Observation';
import type { IRadarState, ILockAim } from '../units/RadarControls';

export interface IRadarPlot
{
    kind: eRangeSensor;
    /** Receiver-local report index for one PCL illuminator in this update, not a target identity. */
    look?: number;
    /** PCL inverse solution derivatives. A delay error scales range and bearing noise moves both coordinates. */
    delayGain?: number;
    rangeBearing_km?: number;
    /** A LOCK dwell's plot: a measurement of its own, apart from the search frame's. */
    lock?: true;
    /** The beam already holds this echo, whatever contact answered before. */
    confirmed?: boolean;
    /** Chance that this look detects the echo. Absent for a certain one. */
    chance?: number;
    /** The hidden object (or DRFM false target) behind the plot, or null for noise and clutter. */
    objectId: number | null;
    /**
     * A ghost echo's stable name: `drfm` for a DRFM false target (objectId is its key), or
     * a folded or reflected echo of a real source (objectId null). Absent for real echoes and noise.
     */
    ghost?: string;
    /** Private origin of a repeated image before the observer assigns its own history. */
    fold?: { readonly source: number; readonly trip: number };
    /** A transient paint mark that cannot feed a contact. */
    paintOnly?: true;
    pos: Vec2;
    /** Receiver radial velocity, km/s, positive opening, and one-sigma error; absent for bistatic plots. */
    radial?: number;
    errRadial?: number;
    /** A corrected chirp has range error equal to timing error minus k times RV error. */
    rangeRateCoupling_s?: number;
    /** Passive Doppler constrains a different world-velocity axis and is kept separate from receiver RV. */
    velocityProjection?: IVelocityProjection;
    bearing: number;
    range: number;
    /** One-sigma errors along and across the line of sight, km. */
    errAlong: number;
    errCross: number;
    /** The SNR the plot was measured at (its errors follow from it). */
    snr: number;
    /**
     * The received power over the noise, as the detector measured it: above the threshold T, and
     * for a Swerling I echo of mean SNR s̄ it exceeds T by an exponential of mean 1 + s̄ (noise: of
     * mean 1). The CMS reads the echo's strength, and so its size, from this alone.
     */
    amplitude: number;
    /**
     * Our own radar equation at the plot's range: the mean SNR a target of the reference cross-section
     * would give on this look (jamming noise and a LOCK's gain included). The CMS knows its own set,
     * so (amplitude − T − 1) / perRcs estimates the echo's cross-section.
     */
    perRcs: number;
    /** Fraction of a clean return available for comparing size and profile. */
    profileQuality?: number;
    /** The sensor's accuracy at this range, km: the error no number of plots removes. */
    accuracy_km: number;
    /** The sensor's refinement quality: how much of a track's offset one strong plot removes. */
    refinement: number;
}

/** The geometry a plot's errors come from: the measuring set's cell and accuracy. */
type MeasuringSet = Pick<IRadarBlueprint, 'accuracy_km' | 'rangeResolution_km' | 'bearingAccuracy_deg' | 'beamWidth_deg'>;

export type EchoFilter = (pos: Vec2, radial: number, range: number) => boolean;

export interface IRadarReturn extends IKinematics
{
    readonly id: number;
    readonly bearing: number;
    readonly range: number;
    readonly radial: number;
    readonly rcs: number;
    /** True when an in-cell DRFM capture overwrote the skin return (prevents registration disclosure). */
    readonly spoofed?: true;
}

export class RadarEcho
{
    private constructor() {}
    /** Unwrap only when the expected speed fits within one ambiguity interval. */
    private static readonly UnwrapSigmas = 3;

    /** The apparent position and Doppler velocity supplied to one observer by a live repeater. */
    public static DrfmAim(own: IKinematics, source: ISignature, marker: IDrfmGhost, radarEirp_W?: number): IRadarReturn | null
    {
        const ghost = MarkerMotion.Sample(marker, source.markerMotion);
        if (!ghost) return null;
        const offset = sub(source.pos, own.pos);
        const range = length(offset);
        const apparent = range + ghost.range_km;
        if (!range || apparent <= 0) return null;
        const bearing = wrapAngle(angleOf(offset) + ghost.bearing);
        // Differentiate the apparent vector (R + delay) u. The repeated wave has the same angular rate.
        const relative = sub(source.vel, own.vel);
        const axis = scale(offset, 1 / range);
        const radial = dot(relative, axis) + ghost.radial_kms;
        const transverse = (axis.x * relative.y - axis.y * relative.x) * apparent / range;
        const ray = fromAngle(bearing);
        return { id: ghost.key, range: apparent, bearing, radial, rcs: MarkerMotion.Power(source, range, radarEirp_W),
            pos: add(own.pos, scale(ray, apparent)),
            vel: add(own.vel, { x: radial * ray.x - transverse * ray.y, y: radial * ray.y + transverse * ray.x }) };
    }

    /**
     * While a capturing repeater remains inside one resolution cell it replaces the skin echo as a
     * spoofed return; once separated by range or Doppler, the physical skin echo re-emerges alongside
     * the delayed false target so search radar sees both while single-gate FCR can stay walked off.
     */
    public static Returns(own: ISignature, source: ISignature, range: number, bearing: number,
        rangeCell: number, speedCell: number, raw = false, radarEirp_W?: number): IRadarReturn[]
    {
        const skin: IRadarReturn = { id: source.id, pos: source.pos, vel: source.vel, range, bearing,
            radial: Signature.RadialVelocity(own, source), rcs: Signature.CrossSection(source, own.pos) };
        const returns: IRadarReturn[] = [skin];
        if (!source.drfm) return returns;
        const capture = raw ? undefined : MarkerMotion.Capture(source, own.pos, radarEirp_W);
        for (const marker of source.drfm)
        {
            const reply = RadarEcho.DrfmAim(own, source, marker, radarEirp_W);
            if (!reply || reply.rcs <= 0) continue;
            const separated = !source.markerMotion || Math.abs(reply.range - skin.range) > rangeCell
                || Math.abs(reply.radial - skin.radial) > speedCell;
            if (marker === capture && !separated) returns[0] = { ...reply, id: source.id, spoofed: true };
            else if (separated) returns.push(reply);
        }
        return returns;
    }

    /** The search chirp's range–Doppler coupling, km of range per km/s of RV (Waveform.RangeDopplerCoupling_s); 0 for a plain pulse. */
    public static RangeDopplerCoupling_s(spec: IRadarBlueprint): number
    {
        if (spec.rangeDoppler === eRangeDoppler.None) return 0;
        return Waveform.RangeDopplerCoupling_s(spec.emission.pulse_us, spec.emission.band_GHz, spec.rangeResolution_km);
    }

    /**
     * The search set's Doppler resolution, km/s. The bank integrates the beam's n pulses over their
     * coherent processing interval T_CPI = (n − 1)/PRF + τ, so RV resolves to λ / (2·T_CPI)
     * (Skolnik, Introduction to Radar Systems). Infinite for an incoherent set: it measures no RV,
     * and Doppler tells none of its echoes apart.
     */
    public static SearchResolution_kms(spec: IRadarBlueprint): number
    {
        if (spec.processing === eRadarProcessing.Incoherent) return Infinity;
        return Waveform.SearchDopplerResolution_kms(spec.emission.band_GHz, spec.pulsesPerBeam,
            spec.emission.prf_kHz * 1e3, spec.emission.pulse_us);
    }

    /**
     * How the search receiver passes an echo of radial speed `radial` (eRadarProcessing): the share of
     * its power it keeps, and the radial speed of the filter that matched it (0 for the wide filter).
     * Beyond `dopplerCoverage_kms` an echo fades out within one bandwidth: a fast enough source is lost.
     */
    public static SearchResponse(spec: IRadarBlueprint, radial: number): { gain: number; filter_kms: number }
    {
        const bandwidth = Waveform.Bandwidth_Hz(spec.rangeResolution_km);
        const shift = Waveform.DopplerShift_Hz(radial, spec.emission.band_GHz);
        const coverage = Waveform.DopplerShift_Hz(spec.dopplerCoverage_kms, spec.emission.band_GHz);
        if (spec.processing === eRadarProcessing.Incoherent) return { gain: Waveform.WideFilter(shift, bandwidth, coverage), filter_kms: 0 };
        const bank = Waveform.FilterBank(shift, bandwidth, coverage);
        return { gain: bank.Gain, filter_kms: radial * (shift === 0 ? 1 : bank.Filter_Hz / shift) };
    }

    /** Whether the set's MTI can work: only a coherent set sees the Doppler it would notch. */
    public static MtiOn(radar: IRadarState): boolean
    {
        return radar.mti && radar.spec.processing === eRadarProcessing.Doppler;
    }

    /** The fire-control set's Doppler resolution over its dwell, λ / 2T, km/s. */
    public static LockResolution_kms(spec: IRadarBlueprint): number
    {
        return Waveform.DopplerResolution_kms(spec.fireControl.emission.band_GHz, spec.fireControl.dwell_s);
    }

    /**
     * The RV a LOCK dwell reads. Its tracking PRF's Doppler repeats every λ·PRF/2, so the velocity
     * gate is centred on the track's own RV: the reading falls in the interval nearest that estimate,
     * right when the track's RV is right and wrong by whole spans when it is not. A track whose RV is
     * too coarse for the gate (3σ beyond half a span) or has none gets the whole schedule at once, whose
     * PRFs together resolve the ambiguity far beyond any closing speed.
     */
    public static LockRadial_kms(spec: IRadarBlueprint, measured: number, truth: number, aim?: ILockAim): number
    {
        const schedule = spec.fireControl.prfSchedule_kHz;
        if (schedule.length === 0 || aim?.radial === undefined || aim.radialSigma === undefined) return measured;
        const span = Waveform.RadialSpan_kms(schedule[0] * 1e3, spec.fireControl.emission.band_GHz);
        if (RadarEcho.UnwrapSigmas * aim.radialSigma > span / 2) return measured;
        return measured + Math.round((aim.radial - truth) / span) * span;
    }

    /** Hopping can recover an echo only if the same PRF is clear of both eclipse and clutter. */
    public static Eclipsed(spec: IRadarBlueprint, range_km: number, fieldOffset_kms?: number): boolean
    {
        const fc = spec.fireControl;
        if (!fc.prfSchedule_kHz.length) return false;
        for (const kHz of fc.prfSchedule_kHz)
        {
            const prf = kHz * 1e3;
            if (Waveform.Eclipsed(range_km, prf, fc.emission.pulse_us * 1e-6 * prf)) continue;
            if (fieldOffset_kms === undefined || !RadarEcho.InBlindBand(spec, fc.emission.band_GHz, prf, fieldOffset_kms)) return false;
        }
        return true;
    }

    /** Noise-only detections have their own sampler. A source needs power to weight a cell and measure its position. */
    public static Measurable(snr: number): boolean
    {
        // Cross-range error includes the product of two terms proportional to 1 / sqrt(SNR).
        return snr > 0 && Number.isFinite(snr) && Number.isFinite(1 / snr);
    }

    /**
     * What a look at a true range and bearing measures, with the errors that its SNR allows. Nothing blurs the place:
     * the picture counts errors, not samples. Only the strength of the echo is drawn, because the size of a ship is
     * judged by it. `set` is the measuring radar: the search set by default, the fire-control set for a LOCK plot.
     */
    public static Measure(spec: IRadarBlueprint, own: ISignature, objectId: number | null, range: number, bearing: number, radial: number,
        snr: number, random: () => number, perRcs: number, signal: boolean, velocityResolution_kms = RadarEcho.SearchResolution_kms(spec),
        filter_kms: number | null = null, set: MeasuringSet = spec): IRadarPlot
    {
        // Errors shrink with SNR (the set's resolution) down to its accuracy (timing and boresight limits).
        const timing = Math.hypot(set.accuracy_km, set.rangeResolution_km / Math.sqrt(2 * snr));
        const errBearing = RadarEquation.BearingSigma_rad(set.beamWidth_deg * RadiansPerDegree, set.bearingAccuracy_deg * RadiansPerDegree, snr);
        // An incoherent set measures no RV (infinite resolution): its plot carries none.
        const measuresRadial = Number.isFinite(velocityResolution_kms);
        const errRadial = measuresRadial ? velocityResolution_kms / Math.sqrt(2 * snr) : 0;
        // The search chirp's range–Doppler coupling: a search echo matched in the filter at `filter_kms`
        // has its compressed peak moved by the Doppler that filter did not take out. A corrected
        // extractor removes it with the RV it measured, leaving the coupling times that RV's error (and
        // reports it); an uncorrected one keeps it as an unreported bias.
        const coupling = filter_kms === null ? 0 : RadarEcho.RangeDopplerCoupling_s(spec);
        const corrected = spec.rangeDoppler === eRangeDoppler.Corrected && measuresRadial;
        const errAlong = corrected ? Math.hypot(timing, coupling * errRadial) : timing;
        const measured = corrected ? range : range + coupling * (radial - (filter_kms ?? 0));
        const pos = fromAngle(bearing, measured);
        // Above the threshold an exponential has no memory: the excess is exponential with the mean of
        // the echo's power, 1 + s̄ for a Swerling I echo, 1 for noise.
        const amplitude = Detection.Threshold(SensorTuning.radar.pfa) - (signal ? 1 + snr : 1) * Math.log(Math.max(random(), Number.MIN_VALUE));
        return {
            kind: eRangeSensor.Radar, objectId, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y },
            ...(measuresRadial ? { radial, errRadial } : {}),
            ...(corrected ? { rangeRateCoupling_s: coupling } : {}),
            bearing, range: measured, errAlong, errCross: measured * errBearing, snr, amplitude, perRcs,
            accuracy_km: Math.hypot(set.accuracy_km, range * set.bearingAccuracy_deg * RadiansPerDegree), refinement: spec.refinement,
        };
    }

    /** Split a range plot into receiver noise and the irreducible part of its error. */
    public static Precision(plot: IRadarPlot, cell: ISensorCell): IPrecision
    {
        const bearing = RadarEquation.BearingSigma_rad(cell.Bearing_rad, 0, plot.snr) ** 2;
        const angle = plot.range > 0 ? (plot.errCross / plot.range) ** 2 : 0;
        // Beside the echo's own delay, the range takes in the noise of the Doppler and of the bearing it was worked out with.
        const range = ((plot.delayGain ?? 1) * cell.Range_km) ** 2 / (2 * plot.snr)
            + ((plot.rangeRateCoupling_s ?? 0) * (plot.errRadial ?? 0)) ** 2 + (plot.rangeBearing_km ?? 0) ** 2 * bearing;
        const projection = plot.velocityProjection;
        return { Fresh: 1, Bearing: bearing, BearingOwn: Math.max(0, angle - bearing), Range: range, RangeOwn: Math.max(0, plot.errAlong ** 2 - range),
            Radial: plot.errRadial === undefined ? Infinity : plot.errRadial ** 2,
            Projection: projection && { Angle: Math.atan2(projection.axis.y, projection.axis.x), Variance: projection.error ** 2 } };
    }

    /** One drawn sample of a plot, for the raw video of the scope. */
    public static Scatter(plot: IRadarPlot, own: ISignature, random: () => number): IRadarPlot
    {
        const range = plot.range + plot.errAlong * Detection.Gaussian(random);
        const bearing = wrapAngle(plot.bearing + (plot.range > 0 ? plot.errCross / plot.range : 0) * Detection.Gaussian(random));
        const pos = fromAngle(bearing, range);
        const radial = plot.radial === undefined ? undefined : plot.radial + (plot.errRadial ?? 0) * Detection.Gaussian(random);
        return { ...plot, range, bearing, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y }, ...(radial === undefined ? {} : { radial }) };
    }

    /** One central notch for a coherent pair. A long FCR dwell improves the reading, not the switch. */
    public static MtiHalfWidth(spec: IRadarBlueprint): number
    {
        if (spec.processing !== eRadarProcessing.Doppler) return 0;
        const fc = spec.fireControl;
        const tracking = fc.range_km > 0 ? Waveform.DopplerResolution_kms(fc.emission.band_GHz, fc.emission.pulse_us * 1e-6) : Infinity;
        return spec.mtiNotchShare / 2 * Math.min(RadarEcho.SearchResolution_kms(spec), tracking);
    }

    /** Periodic blind-speed comb at multiples of λ·PRF/2 using the same physical MTI notch half-width. */
    private static InBlindBand(spec: IRadarBlueprint, band: number, prf: number, offset: number): boolean
    {
        return Waveform.BlindSpeedGap(offset, 0, prf, band) < RadarEcho.MtiHalfWidth(spec);
    }

    /** Project both velocities on the apparent echo bearing. Only a field has repeating clutter.
     * Search uses the displayed range. The independent FCR hops through its own PRFs. */
    public static Filter(radar: IRadarState, own: ISignature, environment?: Environment, searchPrf?: number): EchoFilter
    {
        const spec = radar.spec;
        const drift = RadarEcho.MtiOn(radar) ? RadarEcho.MtiHalfWidth(spec) : 0;
        const rest = { x: 0, y: 0 };
        return (pos, radial, range) =>
        {
            const field = drift && environment ? fieldAt(environment, pos) : null;
            const offset = drift ? radial - Signature.RadialVelocity(own, { pos, vel: field?.vel ?? rest }) : 0;
            if (Math.abs(offset) < drift) return true;
            if (searchPrf !== undefined) return !!field && RadarEcho.InBlindBand(spec, spec.emission.band_GHz, searchPrf, offset);
            return RadarEcho.Eclipsed(spec, range, field ? offset : undefined);
        };
    }
}
