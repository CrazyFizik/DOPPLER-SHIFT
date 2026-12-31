import { eStreamPurpose } from '../../enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { eBroadcastRole, eEmitterKind, eObservationChannel, eBearingSensor } from '../enums';
import { GhostSource } from '../GhostSource';
import { DetectionChances } from '../DetectionChances';
import { SensorSuite, type ISensorUnitSpec, type IDirectionFinder } from '../catalog/SensorSuite';
import type { ObservationBuffer } from '../ObservationBuffer';
import type { ISensor } from './ISensor';
import type { ISenseContext } from './ISenseContext';
import { angleOf, length, sub } from '../../vec';
import { RadiansPerDegree, Signature, type ISignature } from '../signals/Signature';
import { RadarEquation } from '../radar/RadarEquation';
import { LinkMargin } from '../LinkMargin';
import { Emission } from '../signals/Emission';
import type { IBearingPlot, ISensorCell } from '../Observation';
import { SensorTuning } from '../SensorTuning';
import { reflectionBlocked, shadowed, type SpaceObject } from '../../environment';
import { DirectionFinder } from '../signals/DirectionFinder';

/** A noise emitter the ESM receiver hears: where its band lies and the J/N it puts into a channel inside it. */
interface IEsmNoiseSource
{
    id: number;
    carrier_GHz: number;
    halfBand_GHz: number;
    reactive: boolean;
    jamToNoise: number;
}

/** Radar warning receiver: what other ships are doing to us right now. */
export interface IRwr
{
    /** The last passive receiver sample heard a radar other than a chart beacon. */
    radarSignal: boolean;
    /** Time of the last such intercept. A quiet sample clears the live flag and leaves this timestamp alone. */
    lastRadarAt: number | null;
    /** At least one STT beam is holding us without guidance. */
    lock: boolean;
    /** At least one ICW beam is illuminating us for a semi-active round. */
    launch: boolean;
    /** Local contacts uniquely associated with STT and ICW. A warning needs no identified contact. */
    lockReferences: readonly number[];
    launchReferences: readonly number[];
    /** A torpedo's own radar seeker is homing on us. */
    seeker: boolean;
    /** World bearings (radians) from us to each radar holding a LOCK on us without illuminating: the receiver hears its direction. */
    lockBearings: number[];
    /** World bearings (radians) from us to each radar illuminating us for a semi-active torpedo. */
    launchBearings: number[];
    /** World bearings (radians) from us to each torpedo seeker homing on us. */
    seekerBearings: number[];
}

/**
 * The ESM receiver samples emissions at their received margins and reports bearings.
 * Its radar warning receiver is part of it.
 */
export class EsmReceiver extends SubSystem<UnitSpec & { set: ISensorUnitSpec }> implements ISensor
{
    /** Chance below which a signal repeated at every sample is not heard for as long as the picture remembers an emitter. */
    private static readonly Audible = 0.5 * SensorTuning.esm.update_s / SensorTuning.esm.emitterMemory_s;
    /** Chance above which a radar has more likely than not been heard once while SIGNAL holds. */
    private static readonly Signal = 1 - 2 ** (-SensorTuning.esm.update_s / SensorTuning.esm.signalHold_s);
    private readonly _rwr: IRwr = {
        radarSignal: false, lastRadarAt: null, lock: false, launch: false, seeker: false,
        lockBearings: [], launchBearings: [], lockReferences: [], launchReferences: [], seekerBearings: [],
    };

    /** The radar warning receiver's state; the encounter's warning pass writes it. */
    public get Rwr(): IRwr
    {
        return this._rwr;
    }

    /**
     * This tick's intercepts, on the ESM sample interval only. The sample also tells the RWR whether
     * it heard a radar that is not a chart beacon.
     */
    private readonly _ghosts = new GhostSource(eObservationChannel.Esm, 3);

    /** The ESM's ghost lines, which the contact picture follows as sources of their own. */
    public get Ghosts(): GhostSource
    {
        return this._ghosts;
    }

    public Forget(): void
    {
        const rwr = this._rwr;
        rwr.lastRadarAt = null;
        rwr.radarSignal = rwr.lock = rwr.launch = rwr.seeker = false;
        rwr.lockBearings = [];
        rwr.launchBearings = [];
        rwr.seekerBearings = [];
        rwr.lockReferences = [];
        rwr.launchReferences = [];
    }

    public Observe(context: ISenseContext, time: number, _dt: number, log: ObservationBuffer): void
    {
        if (context.EsmScale <= 0)
        {
            this.Forget();
            return;
        }
        if (!context.SampleEsm)
        {
            return;
        }
        const df = SensorSuite.DirectionFinder(this.spec.set);
        log.Configure(eObservationChannel.Esm, EsmReceiver.Cell(df));
        const noise = EsmReceiver.NoiseSources(context.Own, context.Others, context.EsmScale, context.Bodies);
        const first = log.Looks.length;
        EsmReceiver.Receive(context.Own, context.Others, context.EsmScale, context.Random(eStreamPurpose.Esm), log, context.Bodies, df, noise);
        const from = log.Looks.length;
        EsmReceiver.Reflections(context.Own, context.Others, context.EsmScale, context.Random(eStreamPurpose.Ghost), log, context.Bodies, df, noise);
        this._ghosts.KeyEchoes(log, from, log.Looks.length, context.Own);
        // Charted aids and reflections are not among these looks.
        this._rwr.radarSignal = log.Looks.slice(first, from).some(({ Plot: plot, Chance: chance }) => !!plot && 'emitter' in plot
            && (plot.emitter === eEmitterKind.Radar || plot.emitter === eEmitterKind.FireControl) && chance >= EsmReceiver.Signal);
        if (this._rwr.radarSignal) this._rwr.lastRadarAt = time;
    }

    public override copy(): EsmReceiver
    {
        return this.copyStateTo(new EsmReceiver(this.spec));
    }

    public CopyFrom(other: EsmReceiver): void
    {
        Object.assign(this._rwr, structuredClone(other._rwr));
        this._ghosts.CopyFrom(other._ghosts);
    }

    /** The noise jammers within the receiver's view, with the J/N each puts into a channel of its band. */
    private static NoiseSources(own: ISignature, others: readonly ISignature[], effectiveness: number, bodies: readonly SpaceObject[]): IEsmNoiseSource[]
    {
        const sources: IEsmNoiseSource[] = [];
        // Our own jammer reaches our ESM through the installation's isolation, from every bearing.
        for (const transmission of own.transmissions ?? [])
        {
            const bandwidth = transmission.bandwidth_MHz ?? 0;
            if (!(bandwidth > 0)) continue;
            const carrier = transmission.params.carrier_GHz;
            sources.push({ id: own.id, carrier_GHz: carrier, halfBand_GHz: bandwidth / 2000, reactive: !!transmission.reactive,
                jamToNoise: LinkMargin.EsmSelfJamToNoise(transmission.power, bandwidth, carrier, effectiveness) });
        }
        for (const other of others)
        {
            for (const transmission of other.transmissions ?? [])
            {
                const bandwidth = transmission.bandwidth_MHz ?? 0;
                if (!(bandwidth > 0) || transmission.receiverId !== undefined) continue;
                const offset = sub(other.pos, own.pos);
                const range = length(offset);
                if (range === 0 || Signature.InBaffles(own, angleOf(offset)) || shadowed(bodies, other.pos, own.pos, other.id)) continue;
                sources.push({ id: other.id, carrier_GHz: transmission.params.carrier_GHz, halfBand_GHz: bandwidth / 2000,
                    reactive: !!transmission.reactive,
                    jamToNoise: LinkMargin.EsmJamToNoise(range, transmission.power, bandwidth, effectiveness) });
            }
        }
        return sources;
    }

    /** The jamming in the channel of a signal at `carrier_GHz`, from every noise source but the signal's own emitter. */
    private static JamToNoise(sources: readonly IEsmNoiseSource[], emitterId: number, carrier_GHz: number, kind?: eEmitterKind): number
    {
        let total = 0;
        const radarBand = kind === eEmitterKind.Radar || kind === eEmitterKind.FireControl || kind === eEmitterKind.Seeker;
        for (const source of sources)
        {
            if (source.id === emitterId) continue;
            if (Math.abs(carrier_GHz - source.carrier_GHz) <= source.halfBand_GHz || (source.reactive && radarBand))
                total += source.jamToNoise;
        }
        return total;
    }

    /**
     * Sample each visible transmission at its received margin. A hit supplies a bearing, approximate
     * radial speed and measured emitter parameters. The receiver scale includes its fitted gain.
     * A charted aid can be heard without creating a contact.
     */
    public static Receive(own: ISignature, others: readonly ISignature[], effectiveness: number,
        random: () => number, log?: ObservationBuffer, bodies: readonly SpaceObject[] = [],
        df: IDirectionFinder = SensorSuite.DirectionFinder(SensorSuite.ReferenceEsm), noise?: readonly IEsmNoiseSource[]): IBearingPlot[]
    {
        if (effectiveness <= 0) return [];
        const plots: IBearingPlot[] = [];
        const esm = SensorTuning.esm;
        noise ??= EsmReceiver.NoiseSources(own, others, effectiveness, bodies);
        for (const emitter of others)
        {
            const transmissions = emitter.transmissions;
            if (!transmissions || transmissions.length === 0) continue;
            const offset = sub(emitter.pos, own.pos);
            const range = length(offset);
            if (range === 0) continue;
            const bearing = angleOf(offset);
            if (Signature.InBaffles(own, bearing) || shadowed(bodies, emitter.pos, own.pos, emitter.id)) continue;
            // A charted navigation aid is known by place and frequency: its intercept is the chart's, not a
            // contact. The receiver hears it (the plot is returned), the contact picture is not told.
            const charted = emitter.broadcastRole === eBroadcastRole.Nav;
            const distant = range > esm.maxRange_km;
            for (const transmission of transmissions)
            {
                if (!Signature.ReachesReceiver(transmission, emitter.pos, own.id, own.pos)) continue;
                const power = transmission.boresight?.receiverId === own.id ? transmission.boresight.power : transmission.power;
                const snr = distant ? 0 : LinkMargin.Esm(range, power, effectiveness, EsmReceiver.JamToNoise(noise, emitter.id, transmission.params.carrier_GHz, transmission.kind));
                const chance = LinkMargin.Heard(snr);
                if (chance < EsmReceiver.Audible)
                {
                    if (!charted) log?.Miss(eObservationChannel.Esm, emitter.id, snr, bearing, chance);
                    continue;
                }
                const err = DirectionFinder.Error_rad(df.dfAntennas, df.bearingFloor_deg, snr);
                const plot: IBearingPlot = {
                    kind: eBearingSensor.Esm, chance, objectId: emitter.id, broadcastRole: emitter.broadcastRole, bearing, err,
                    radial: Signature.RadialVelocity(own, emitter), origin: { ...own.pos }, emitter: transmission.kind,
                    snr, params: Emission.Intercept(transmission.params, transmission.kind, snr, random),
                };
                if (!DetectionChances.Worth(chance))
                {
                    if (!charted) log?.Glimpse(plot, snr);
                    continue;
                }
                plots.push(plot);
                if (!charted) log?.HitBearing(plot, snr);
            }
        }
        return plots;
    }

    /** ESM's look: its sample period and its direction finder's bearing cell, the noise term at unit margin; no range, no Doppler cell. */
    public static Cell(df: IDirectionFinder = SensorSuite.DirectionFinder(SensorSuite.ReferenceEsm)): ISensorCell
    {
        const e = SensorTuning.esm;
        const beam = DirectionFinder.Beam_rad(df.dfAntennas);
        return { Revisit_s: e.update_s, Range_km: Infinity, Bearing_rad: RadarEquation.BearingSigma_rad(beam, 0, 1),
            BearingLimit_rad: beam / Math.sqrt(12), BearingFloor_rad: df.bearingFloor_deg * RadiansPerDegree,
            BearingField_km: e.maxRange_km, Radial_kms: Infinity };
    }

    /**
     * Reflected intercepts: an emitter near a large body is also heard off the body,
     * a second bearing toward it. Its power against the direct path is `σ_b R_t² / (4π d² R_b²)`, the
     * body's cross-section over the spreading between them; it is heard while that clears the
     * receiver's threshold, and dies with the geometry. For the contact picture only.
     */
    public static Reflections(own: ISignature, others: readonly ISignature[], effectiveness: number, random: () => number, log: ObservationBuffer,
        bodies: readonly SpaceObject[], df: IDirectionFinder = SensorSuite.DirectionFinder(SensorSuite.ReferenceEsm), noise?: readonly IEsmNoiseSource[]): void
    {
        if (effectiveness <= 0 || bodies.length === 0) return;
        const esm = SensorTuning.esm;
        noise ??= EsmReceiver.NoiseSources(own, others, effectiveness, bodies);
        for (const emitter of others)
        {
            const transmissions = emitter.transmissions;
            // A charted aid's echo off a body is told by its known frequency and charted place: no contact.
            if (!transmissions || transmissions.length === 0 || emitter.broadcastRole === eBroadcastRole.Nav) continue;
            for (const body of bodies)
            {
                if (body.id === emitter.id) continue;
                const toBody = sub(body.pos, own.pos);
                const bodyRange = length(toBody);
                const d = length(sub(emitter.pos, body.pos));
                if (bodyRange <= (body.radius_km ?? 0) || d <= (body.radius_km ?? 0) || d + bodyRange > esm.maxRange_km) continue;
                const bearing = angleOf(toBody);
                if (Signature.InBaffles(own, bearing) || reflectionBlocked(bodies, emitter, body, own.pos)) continue;
                const gain = body.rcs / (4 * Math.PI * (d * 1_000) ** 2);
                let pathRate: number | undefined;
                for (const transmission of transmissions)
                {
                    if (!Signature.ReachesReceiver(transmission, emitter.pos, body.id, body.pos)) continue;
                    const snr = LinkMargin.Esm(bodyRange, transmission.power * gain, effectiveness,
                        EsmReceiver.JamToNoise(noise, emitter.id, transmission.params.carrier_GHz, transmission.kind));
                    const chance = LinkMargin.Heard(snr);
                    if (!DetectionChances.Worth(chance)) continue;
                    pathRate ??= Signature.RadialVelocity(emitter, body) + Signature.RadialVelocity(own, body);
                    const err = DirectionFinder.Error_rad(df.dfAntennas, df.bearingFloor_deg, snr);
                    const plot: IBearingPlot = {
                        kind: eBearingSensor.Esm, chance, objectId: GhostSource.Unassigned, bearing, err,
                        radial: pathRate, origin: { ...own.pos }, emitter: transmission.kind,
                        snr, params: Emission.Intercept(transmission.params, transmission.kind, snr, random), ghost: 'path:' + emitter.id + ':' + body.id + ':' + transmission.kind,
                    };
                    log.Follow(plot, null, snr);
                }
            }
        }
    }
}
