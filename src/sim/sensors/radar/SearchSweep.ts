import type { IRadarBlueprint } from '../catalog/RadarBlueprints';
import {
    clutterToNoise,
    fieldAt,
    largeBodies,
    reflectionBlocked,
    shadowed,
    type Environment,
    type SpaceObject
} from '../../environment';
import { add, angleOf, fromAngle, length, sub, wrapAngle, type Vec2 } from '../../vec';
import { DetectionChances } from '../DetectionChances';
import { Signature, RadiansPerDegree, type ISignature } from '../signals/Signature';
import { Detection } from '../signals/Detection';
import { RadarEquation } from './RadarEquation';
import { LinkMargin } from '../LinkMargin';
import { RadarEcho, type IRadarPlot, type IRadarReturn, type EchoFilter } from './RadarEcho';
import { SensorTuning } from '../SensorTuning';
import { eBroadcastRole, eObjectKind, eObservationChannel } from '../enums';
import type { ISensorCell } from '../Observation';
import type { ObservationBuffer } from '../ObservationBuffer';
import { type IRadarState, type IRadarSweep, RadarControls } from '../units/RadarControls';

/** Geometry and interference stay fixed for the duration of one pass. */
interface ISearchPass
{
    readonly radar: IRadarState;
    readonly sweep: IRadarSweep;
    readonly own: ISignature;
    readonly others: readonly ISignature[];
    readonly environment: Environment;
    readonly bodies: readonly SpaceObject[];
    /** Jammers and other sets on our carrier. */
    readonly noise: readonly ISignature[];
    readonly carrier_GHz: number;
    readonly mti: EchoFilter | null;
    readonly Link: (range: number, interference: number) => number;
    readonly threshold: number;
    readonly effectiveness: number;
}

/** A target's echo before detection. */
interface IEcho extends IRadarReturn
{
    snr: number;
    /** The mean SNR of a reference cross-section at this range (the same for echoes in one cell). */
    perRcs: number;
    /** The receiver's share of clean detail, independent of the echo's brightness. */
    profileQuality?: number;
    /** A repeater is illuminated at its physical bearing even if it displaces the reply. */
    scanBearing?: number;
    /** A DRFM false target's echo. */
    drfm?: true;
}

// The active radar: an electronically scanned array that gives every direction one dwell per frame.
// The contact picture takes each dwell with its chance of detection (Swerling I) and draws nothing.
// The raw video of the scope draws its own sample of the same frame, with everything that fools a radar:
// thermal false alarms, clutter from debris fields (unless the MTI notch rejects it, together with whatever
// moves with the field), "running rabbits" from another radar on our channel and the noise strobe of a jammer.
export class SearchSweep
{
    private constructor() {}

    /** Radial spread of false returns, km/s. Each noise source has its own velocity distribution. */
    private static readonly ThermalSigma_kms = 0.5;
    private static readonly ClutterSigma_kms = 0.03;
    private static readonly InterferenceSigma_kms = 1.5;
    private static readonly JammerSigma_kms = 1;

    /**
     * Ghost echoes of real sources with their chances of detection.
     * - a folded echo: a source beyond RANGE answers a later pulse, so it reads at `R − n·c/(2 PRF)`
     *   with the SNR of its true range;
     * - a multipath echo: a source near a large body also returns along target → body → own (and the
     *   reverse), so a ghost reads on the body's bearing at half the longer path. Against the direct
     *   echo its power is `2 σ_b R_t² / (4π d² R_b²)`, the body's cross-section over the spreading
     *   between them. It dies with the geometry.
     */
    private static GhostEchoes(pass: ISearchPass, random: () => number): IRadarPlot[]
    {
        const { radar, own, others, bodies, noise, carrier_GHz, mti, Link: link } = pass;
        const { from, swept, blind_km: blind } = pass.sweep;
        const { spec } = radar;
        const { threshold } = pass;
        const beam = spec.beamWidth_deg * RadiansPerDegree;
        const out: IRadarPlot[] = [];
        const echo = (name: string, range: number, bearing: number, radial: number, snr: number, perRcs: number, fold?: IRadarPlot['fold']): void =>
        {
            if (range < blind || range > radar.range_km) return;
            if (mti?.(add(own.pos, fromAngle(bearing, range)), radial, range)) return;
            const response = RadarEcho.SearchResponse(spec, radial);
            const received = snr * response.gain;
            const chance = Detection.Probability(received, threshold);
            if (!RadarEcho.Measurable(received) || !DetectionChances.Worth(chance)) return;
            const plot = RadarEcho.Measure(spec, own, null, range, bearing, radial, received, random, perRcs, true, RadarEcho.SearchResolution_kms(spec),
                response.filter_kms);
            plot.ghost = name;
            plot.chance = chance;
            if (fold) plot.fold = fold;
            out.push(plot);
        };
        for (const target of others)
        {
            // The diffuse cloud is already one aggregate patch. A second image on its parent
            // would repeatedly merge and split the rock after the particles have separated.
            if (target.rcs <= 0 || target.kind === eObjectKind.Ejecta) continue;
            const offset = sub(target.pos, own.pos);
            const range = length(offset);
            if (range <= 0) continue;
            const bearing = angleOf(offset);
            if (shadowed(bodies, own.pos, target.pos, target.id)) continue;
            const radial = Signature.RadialVelocity(own, target);
            if (range > radar.range_km)
            {
                if (!SearchSweep.InArc(bearing, from, swept)) continue;
                const perRcs = link(range, 1 + RadarEquation.JammingTowards(spec, own.pos, noise, bearing, beam / 2, carrier_GHz));
                echo('fold:' + target.id, range % radar.range_km, bearing, radial, perRcs * Signature.CrossSection(target, own.pos), perRcs,
                    { source: target.id, trip: Math.floor(range / radar.range_km) });
                continue;
            }
            for (const body of bodies)
            {
                if (body.id === target.id) continue;
                const toBody = sub(body.pos, own.pos);
                const bodyBearing = angleOf(toBody);
                if (!SearchSweep.InArc(bodyBearing, from, swept)) continue;
                const between = sub(target.pos, body.pos);
                const d = length(between);
                if (d <= (body.radius_km ?? 0)) continue;
                const bodyRange = length(toBody);
                if (bodyRange <= (body.radius_km ?? 0) || reflectionBlocked(bodies, target, body, own.pos)) continue;
                const ghostRange = (range + d + bodyRange) / 2;
                const jamming = 1 + RadarEquation.JammingTowards(spec, own.pos, noise, bodyBearing, beam / 2, carrier_GHz);
                const gain = 2 * body.rcs * range * range / (4 * Math.PI * (d * 1_000) ** 2 * bodyRange * bodyRange);
                const directPerRcs = link(range, jamming);
                const ghostPerRcs = link(ghostRange, jamming);
                const pathRate = ((target.vel.x - body.vel.x) * between.x + (target.vel.y - body.vel.y) * between.y) / d;
                const ghostRadial = (radial + pathRate + Signature.RadialVelocity(own, body)) / 2;
                echo('path:' + target.id + ':' + body.id, ghostRange, bodyBearing, ghostRadial,
                    directPerRcs * Signature.CrossSection(target, own.pos) * gain, ghostPerRcs);
            }
        }
        return out;
    }

    /** Each dwell belongs to exactly one arc. Snap round-off at the seam to the next arc. */
    public static InArc(bearing: number, from: number, swept: number): boolean
    {
        const ahead = wrapAngle(bearing - from);
        if (swept >= 2 * Math.PI) return true;
        if (swept <= 0) return false;
        const seam_rad = 1e-11;
        if (Math.abs(ahead) < seam_rad) return true;
        const positive = ahead < 0 ? ahead + 2 * Math.PI : ahead;
        return positive < swept - seam_rad;
    }

    private static Interferes(radar: IRadarState, emitter: ISignature, receiver: Vec2, bodies: readonly SpaceObject[]): boolean
    {
        if (!RadarEquation.SharesCarrier(emitter.radar, RadarEquation.Carrier_GHz(radar.spec.emission.band_GHz, radar.channel))) return false;
        const dx = emitter.pos.x - receiver.x;
        const dy = emitter.pos.y - receiver.y;
        const range = SensorTuning.radar.interferenceRange_km;
        return dx * dx + dy * dy <= range * range && !shadowed(bodies, receiver, emitter.pos, emitter.id);
    }

    /** The search radar's look: its frame and its range, beam and Doppler cell. */
    public static Cell(radar: IRadarState): ISensorCell
    {
        return { Revisit_s: RadarControls.Frame_s(radar), Range_km: radar.spec.rangeResolution_km, Bearing_rad: radar.spec.beamWidth_deg * RadiansPerDegree,
            Radial_kms: RadarEcho.SearchResolution_kms(radar.spec) };
    }

    /**
     * Echoes closer than the set's range resolution, beam width and velocity resolution all at once fall in one
     * cell. The strongest of them hides the rest.
     */
    private static Resolve(spec: IRadarBlueprint, echoes: IEcho[]): IEcho[]
    {
        if (echoes.length < 2) return echoes;
        const beam = spec.beamWidth_deg * RadiansPerDegree;
        const doppler = RadarEcho.SearchResolution_kms(spec);
        const sameCell = (a: IEcho, b: IEcho): boolean => Math.abs(a.range - b.range) <= spec.rangeResolution_km
            && Math.abs(wrapAngle(a.bearing - b.bearing)) <= beam && Math.abs(a.radial - b.radial) <= doppler;
        // Symmetric aspects can differ by one double-precision bit. Round only the sort key.
        echoes.sort((a, b) => Math.fround(b.snr) - Math.fround(a.snr) || a.id - b.id);
        const visible: IEcho[] = [];
        for (const echo of echoes) if (!visible.some(lead => sameCell(echo, lead))) visible.push(echo);
        return visible;
    }

    /**
     * A plot with no object: noise, clutter or interference. It crossed the threshold, so it carries
     * the errors of a plot at SNR = T, the weakest the detector passes.
     */
    private static FalsePlot(spec: IRadarBlueprint, own: ISignature, range: number, bearing: number, radial: number, random: () => number,
        perRcs: number): IRadarPlot
    {
        return RadarEcho.Scatter(RadarEcho.Measure(spec, own, null, range, bearing, radial, Detection.Threshold(SensorTuning.radar.pfa), random, perRcs, false), own, random);
    }

    private static Pass(radar: IRadarState, sweep: IRadarSweep, own: ISignature, others: readonly ISignature[],
        environment: Environment, effectiveness: number): ISearchPass
    {
        const t = SensorTuning.radar;
        const spec = radar.spec;
        const frame = sweep.frame_s;
        // The echo's SNR per square metre of cross-section: the search link for this frame, over the
        // interference the receiver collects in that direction (1 for the noise reference).
        const link = (range: number, interference: number): number => LinkMargin.Search(spec, range, frame, effectiveness, interference);
        const threshold = Detection.Threshold(t.pfa);
        const bodies = largeBodies(environment);
        const carrier_GHz = RadarEquation.Carrier_GHz(spec.emission.band_GHz, radar.channel);
        const noise = Signature.NoiseSources(others, bodies, own.pos, carrier_GHz);
        // MTI blind speeds repeat at the pulse train's own PRF (SearchPrf_Hz is only the unambiguous range code rate).
        const prf_Hz = spec.emission.prf_kHz * 1e3;
        const mti = RadarEcho.MtiOn(radar) ? RadarEcho.Filter(radar, own, environment, prf_Hz) : null;
        return { radar, sweep, own, others, environment, bodies, noise, carrier_GHz, mti, Link: link, threshold, effectiveness };
    }

    /** Foreign noise that this receiver hears in every direction through its sidelobes, over its own. A set measures it for its threshold. */
    public static Background(radar: IRadarState, own: ISignature, others: readonly ISignature[], bodies: readonly SpaceObject[]): number
    {
        const carrier = RadarEquation.Carrier_GHz(radar.spec.emission.band_GHz, radar.channel);
        return RadarEquation.JammingTowards(radar.spec, own.pos, Signature.NoiseSources(others, bodies, own.pos, carrier), 0, -1, carrier);
    }

    private static Measure(pass: ISearchPass, echo: IEcho, random: () => number): IRadarPlot
    {
        const spec = pass.radar.spec;
        const plot = RadarEcho.Measure(spec, pass.own, echo.id, echo.range, echo.bearing, echo.radial, echo.snr, random, echo.perRcs, true,
            RadarEcho.SearchResolution_kms(spec), RadarEcho.SearchResponse(spec, echo.radial).filter_kms);
        plot.chance = Detection.Probability(echo.snr, pass.threshold);
        return plot;
    }

    /** One independent raw sample per illuminated reflector. No grouping, attribution or CMS input. */
    public static Raw(radar: IRadarState, sweep: IRadarSweep, own: ISignature, others: readonly ISignature[], environment: Environment,
        effectiveness: number, dt: number, random: () => number): IRadarPlot[]
    {
        const pass = SearchSweep.Pass(radar, sweep, own, others, environment, effectiveness);
        const plots: IRadarPlot[] = [];
        for (const echo of SearchSweep.Targets(pass, true))
        {
            if (random() < Detection.Probability(echo.snr, pass.threshold)) plots.push(RadarEcho.Scatter(SearchSweep.Measure(pass, echo, random), own, random));
        }
        SearchSweep.Noise(plots, pass, dt, random);
        for (const ghost of SearchSweep.GhostEchoes(pass, random))
            if (random() < ghost.chance!) plots.push(RadarEcho.Scatter(ghost, own, random));
        return plots;
    }

    /** The looks of one pass worth taking. The strongest echo of each cell stands for it. */
    public static Receive(radar: IRadarState, sweep: IRadarSweep, own: ISignature, others: readonly ISignature[], environment: Environment,
        effectiveness: number, random: () => number, log?: ObservationBuffer, ghostRandom?: () => number): IRadarPlot[]
    {
        const pass = SearchSweep.Pass(radar, sweep, own, others, environment, effectiveness);
        const plots: IRadarPlot[] = [];
        for (const echo of SearchSweep.Resolve(radar.spec, SearchSweep.Targets(pass, false, log)))
        {
            if (!SearchSweep.InArc(echo.scanBearing ?? echo.bearing, sweep.from, sweep.swept)) continue;
            const chance = Detection.Probability(echo.snr, pass.threshold);
            if (!DetectionChances.Worth(chance))
            {
                log?.Miss(eObservationChannel.Search, echo.id, echo.snr, echo.bearing, chance);
                continue;
            }
            const plot = SearchSweep.Measure(pass, echo, random);
            if (echo.profileQuality !== undefined) plot.profileQuality = echo.profileQuality;
            if (echo.drfm) plot.ghost = 'drfm';
            plots.push(plot);
            log?.Hit(plot, { Bearing: echo.bearing, Motion: { pos: { ...echo.pos }, vel: { ...echo.vel } },
                Radial: plot.radial === undefined ? undefined : echo.radial });
        }
        if (log && ghostRandom) for (const ghost of SearchSweep.GhostEchoes(pass, ghostRandom)) log.Follow(ghost, null, ghost.snr);
        return plots;
    }

    private static Targets(pass: ISearchPass, raw: boolean, log?: ObservationBuffer): IEcho[]
    {
        const { radar, own, others, environment, bodies, noise: sources, carrier_GHz, mti, Link: link, threshold, effectiveness } = pass;
        const { swept, from, blind_km: blind } = pass.sweep;
        const spec = radar.spec;
        // The CMS includes neighbours across a step seam to resolve one cell. Raw video
        // samples only the actual direction crossing, including charted reflectors.
        const margin = spec.beamWidth_deg * RadiansPerDegree;
        const echoes: IEcho[] = [];
        const admit = (echo: IEcho): void =>
        {
            if (RadarEcho.Measurable(echo.snr)) echoes.push(echo);
            else if (SearchSweep.InArc(echo.scanBearing ?? echo.bearing, from, swept)) log?.Miss(eObservationChannel.Search, echo.id, 0, echo.bearing);
        };
        for (const target of others)
        {
            // Remove known chart returns before summing power in a resolution cell.
            // Their transmissions still illuminate targets and interfere with reception.
            if (!raw && target.broadcastRole === eBroadcastRole.Nav) continue;
            const dx = target.pos.x - own.pos.x;
            const dy = target.pos.y - own.pos.y;
            if (Math.abs(dx) > radar.range_km || Math.abs(dy) > radar.range_km) continue;
            const bearing = Math.atan2(dy, dx);
            const centred = SearchSweep.InArc(bearing, from, swept);
            if (!centred && (raw || !SearchSweep.InArc(bearing, from - margin, swept + 2 * margin))) continue;
            const range = Math.hypot(dx, dy);
            if (range < blind || range > radar.range_km) continue;
            // A source behind a large body is in its radio shadow, and an echo returning while the set
            // transmits is eclipsed: no look either way.
            if (shadowed(bodies, own.pos, target.pos, target.id)) continue;
            // Surviving MTI returns are clear of field clutter. An unfiltered search pays its noise cost.
            const field = mti ? null : fieldAt(environment, target.pos);
            const noise = (1 + RadarEquation.JammingTowards(spec, own.pos, sources, bearing, spec.beamWidth_deg * RadiansPerDegree / 2, carrier_GHz))
                * (1 + (field ? clutterToNoise(field, range, spec.rangeResolution_km, spec.beamWidth_deg * RadiansPerDegree, threshold) : 0));
            const perRcs = link(range, noise);
            // The receiver passes the echo by its Doppler (eRadarProcessing): a filter bank straddles, a
            // wide filter cuts off; beyond the window a fast source fades out.
            const searchGain = 4 * Math.PI * 360 / (RadarEquation.SearchSolidAngle(spec) * spec.beamWidth_deg);
            const radarEirp = effectiveness * RadarEquation.PeakPower_W(spec) * searchGain;
            for (const echo of RadarEcho.Returns(own, target, range, bearing, spec.rangeResolution_km, RadarEcho.SearchResolution_kms(spec), raw, radarEirp))
            {
                if (echo.range < blind || echo.range > radar.range_km) continue;
                if (mti?.(echo.pos, echo.radial, echo.range))
                {
                    if (centred) log?.Miss(eObservationChannel.Search, echo.id, 0, echo.bearing);
                    continue;
                }
                admit({ ...echo, scanBearing: bearing, drfm: echo.id !== target.id || echo.spoofed ? true : undefined,
                    profileQuality: effectiveness / noise,
                    snr: perRcs * echo.rcs * RadarEcho.SearchResponse(spec, echo.radial).gain, perRcs });
            }
        }
        return echoes;
    }

    private static Noise(plots: IRadarPlot[], pass: ISearchPass, dt: number, random: () => number): void
    {
        const { radar, own, others, environment, bodies, noise: sources, mti, Link: link, threshold } = pass;
        const { swept, from, blind_km: blind } = pass.sweep;
        const t = SensorTuning.radar;
        const spec = radar.spec;
        // Inside the blind zone nothing is seen; false plots fall anywhere between it and RANGE.
        const anyRange = (): number => blind + (radar.range_km - blind) * random();
        // Thermal noise, clutter and interference keep their rate per second: a shorter range has fewer
        // range cells per frame and more frames per minute.
        const perSecond = dt / t.scan_s;
        // Thermal false alarms: N_cells·Pfa per frame.
        for (let i = Detection.Poisson(t.cells * t.pfa * perSecond, random); i > 0; i--)
        {
            const range = anyRange();
            plots.push(SearchSweep.FalsePlot(spec, own, range, from + swept * random(), SearchSweep.ThermalSigma_kms * Detection.Gaussian(random), random, link(range, 1)));
        }
        // Clutter: each debris field in view throws its plots over the frame, at the field's speed.
        // MTI cancels them all.
        for (const field of mti ? [] : environment.fields)
        {
            const centre = length(sub(field.center, own.pos));
            if (centre - field.radius_km > radar.range_km) continue;
            for (let i = Detection.Poisson(field.clutterPerFrame * perSecond, random); i > 0; i--)
            {
                const r = field.radius_km * Math.sqrt(random());
                const pos = add(field.center, fromAngle(2 * Math.PI * random(), r));
                const offset = sub(pos, own.pos);
                const clutterSpeed = Signature.RadialVelocity(own, { pos, vel: field.vel });
                const range = length(offset);
                const plot = SearchSweep.FalsePlot(spec, own, range, angleOf(offset), clutterSpeed + SearchSweep.ClutterSigma_kms * Detection.Gaussian(random), random, link(range, 1));
                if (range > blind && range <= radar.range_km && plot.range > blind && plot.range <= radar.range_km) plots.push(plot);
            }
        }
        // Mutual interference: another radar on our channel throws 4–16 plots a frame along its bearing.
        const [fewest, most] = t.interferencePlots;
        const interferenceRate = (fewest + most) / 2 * perSecond;
        for (const emitter of others)
        {
            if (!SearchSweep.Interferes(radar, emitter, own.pos, bodies)) continue;
            const dx = emitter.pos.x - own.pos.x;
            const dy = emitter.pos.y - own.pos.y;
            const count = Detection.Poisson(interferenceRate, random);
            if (count === 0) continue;
            const bearing = Math.atan2(dy, dx);
            for (let i = count; i > 0; i--)
            {
                const range = anyRange();
                plots.push(SearchSweep.FalsePlot(spec, own, range, bearing + spec.beamWidth_deg * RadiansPerDegree * (random() - 0.5), SearchSweep.InterferenceSigma_kms * Detection.Gaussian(random), random, link(range, 1)));
            }
        }
        // Video samples the same sidelobe background as the receiver. Count the excess
        // above the thermal false alarms already drawn, once for all overlapping jammers.
        const beam = spec.beamWidth_deg * RadiansPerDegree;
        const cells = SensorTuning.jamming.cellsPerBeam * radar.range_km / t.maxRange_km;
        const background = RadarEquation.JammingTowards(spec, own.pos, sources, 0, -1);
        if (background > 0 && beam > 0)
        {
            const excess = Math.exp(-threshold / (1 + background)) - t.pfa;
            // One pass per beam keeps the Poisson means small even for a full sweep.
            for (let beams = swept / beam; beams > 0; beams--)
            {
                const count = Detection.Poisson(cells * Math.min(beams, 1) * excess, random);
                for (let i = 0; i < count; i++)
                {
                    const range = anyRange();
                    plots.push(SearchSweep.FalsePlot(spec, own, range, from + swept * random(),
                        SearchSweep.JammerSigma_kms * Detection.Gaussian(random), random, link(range, 1 + background)));
                }
            }
        }
        // The directed strobe stays on the transmitter's bearing.
        for (const jammer of sources)
        {
            if (jammer.jammer <= 0) continue;
            const offset = sub(jammer.pos, own.pos);
            const bearing = angleOf(offset);
            if (!SearchSweep.InArc(bearing, from, swept)) continue;
            const noise = 1 + RadarEquation.JamToNoise(spec, length(offset), jammer.jammer);
            const noisePfa = Math.exp(-threshold / noise);
            for (let i = Detection.Poisson(cells * noisePfa, random); i > 0; i--)
            {
                const range = anyRange();
                // The CMS normalises by the noise it measures (CFAR), so the strobe's plots carry the
                // jamming in their equation, not in their amplitude.
                plots.push(SearchSweep.FalsePlot(spec, own, range, bearing + spec.beamWidth_deg * RadiansPerDegree * (random() - 0.5), SearchSweep.JammerSigma_kms * Detection.Gaussian(random), random, link(range, noise)));
            }
        }
    }
}
