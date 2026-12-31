import { CmsTuning } from '../units/CmsTuning';
import type { ReceiverEvidence } from '../picture/ContactRecord';
import type { Vec2 } from '../../vec';
import { Emission, type IEmitterEstimate, type IMeasuredParams } from '../signals/Emission';
import { EmitterActivity } from '../picture/EmitterActivity';
import { eEmitterKind, eRangeSensor, eSpectralClass, eSpectralGroup, eTrackSource } from '../enums';
import { ChannelPlan } from '../ChannelPlan';
import { SpectrumMatch } from '../SpectrumMatch';
import type { IBearingPlot } from '../Observation';
import type { IRadarPlot } from '../radar/RadarEcho';
import { Detection } from '../signals/Detection';
import { SensorTuning } from '../SensorTuning';

/** Fold observations into the evidence carried by one contact. */
export class IdentityFeatures
{
    private constructor() {}

    private static readonly Threshold = Detection.Threshold(SensorTuning.radar.pfa);

    /** The main emitter's priority: a deliberate emitter over an equipment tone over a burst. */
    private static EmitterPriority(kind: eEmitterKind): number
    {
        return Emission.IsBurst(kind) ? 0 : kind === eEmitterKind.Equipment ? 1 : 2;
    }

    /** A fixed equipment tone joins only its measured frequency gate; no model or installation ID is available. */
    private static EmitterIndex(list: readonly IEmitterEstimate[], kind: eEmitterKind, params: IMeasuredParams): number
    {
        if (kind !== eEmitterKind.Equipment) return list.findIndex(emitter => emitter.kind === kind);
        let index = -1;
        let distance: number = SensorTuning.esm.paramGate;
        list.forEach((emitter, candidate) =>
        {
            if (emitter.kind !== kind) return;
            const d = Emission.ParameterDistance(emitter, params);
            if (d <= distance)
            {
                index = candidate;
                distance = d;
            }
        });
        return index;
    }

    /** Fold an intercept's parameters into the track's estimate of that emitter. */
    private static FoldEmitter(track: ReceiverEvidence, kind: eEmitterKind, plot: IBearingPlot, time: number): void
    {
        if (!plot.params) return;
        const list = (track.emitters ??= []);
        const index = IdentityFeatures.EmitterIndex(list, kind, plot.params);
        const folded = Emission.Fold(index >= 0 ? list[index] : undefined, kind, plot.params, time);
        // Only the latest level is kept: it is what the receiver hears now, not part of the estimate.
        const snr = plot.snr ?? (index >= 0 ? list[index].snr : undefined);
        if (snr !== undefined) folded.snr = snr;
        if (index >= 0) list[index] = folded;
        else list.push(folded);
    }

    /**
     * Whether an intercept counts as heard. The chances of one signal add up to the intercepts to be expected of it,
     * and each time their number rounds up to one more, one is heard: a loud signal at every sample, a faint one now
     * and then.
     */
    public static Heard(track: ReceiverEvidence, plot: IBearingPlot): boolean
    {
        const line = plot.emitter === eEmitterKind.Equipment && plot.params ? `${plot.emitter} ${ChannelPlan.ChannelOf(plot.params.carrier_GHz)}` : plot.emitter;
        const chances = track.heardChance ??= {};
        const due = (chances[line] ?? 0) + (plot.chance ?? 1), heard = due >= 0.5;
        chances[line] = heard ? due - 1 : due;
        return heard;
    }

    /** A shared line can contribute to the spectrum without identifying any of the members. */
    private static FoldEquipmentLine(track: ReceiverEvidence, plot: IBearingPlot, strength: number): void
    {
        if (plot.emitter !== eEmitterKind.Equipment || !plot.params || !(strength > 0)) return;
        const heard = track.heardSpectrum ??= SpectrumMatch.Create();
        // Detach once on a new maximum. A bridge frame cannot inspect or edit the working spectrum.
        if (SpectrumMatch.Hear(heard, plot.params.carrier_GHz, strength))
            track.peakSnr = Object.freeze(Array.from(heard.Snr));
    }

    /**
     * An ESM intercept surely of this track: its radial speed, the emitter kinds heard and when, the
     * main emitter (what it hunts or hides with; a burst only while nothing else is heard), the emitter
     * estimates and a broadcast role.
     */
    public static FoldIntercept(track: ReceiverEvidence, plot: IBearingPlot, time: number, strength: number, rate = plot.radial): void
    {
        (track.radialObservations ??= {})[eTrackSource.Esm] = { value: rate, time };
        const held = track.esmReceived;
        if (!held || strength >= held.margin || time - held.time > CmsTuning.SourceRecent_s[eTrackSource.Esm])
            track.esmReceived = { margin: strength, time };
        if (plot.emitter !== 'plume')
        {
            (track.emitterSeen ??= {})[plot.emitter] = time;
            if (track.emitter === undefined || IdentityFeatures.EmitterPriority(plot.emitter) >= IdentityFeatures.EmitterPriority(track.emitter))
                track.emitter = plot.emitter;
            if (plot.emitter === eEmitterKind.Equipment) IdentityFeatures.FoldEquipmentLine(track, plot, strength);
            IdentityFeatures.FoldEmitter(track, plot.emitter, plot, time);
        }
        if (plot.broadcastRole) track.broadcastRole = plot.broadcastRole;
    }

    /** The receiver can separate these broad families before it has a project or an operator. */
    public static SpectrumGroup(spectral: eSpectralClass): eSpectralGroup
    {
        if (spectral === eSpectralClass.Chemical) return eSpectralGroup.Motor;
        if (spectral === eSpectralClass.Flare) return eSpectralGroup.Flare;
        if (spectral === eSpectralClass.Body) return eSpectralGroup.Body;
        return eSpectralGroup.Ship;
    }

    /** At three spectral scale lengths the colour lottery applies to e⁻³ of measurements. */
    public static ReadsSpectrum(plot: IBearingPlot): plot is IBearingPlot & { spectral: eSpectralClass }
    {
        const scaleLengths = 3;
        return plot.spectral !== undefined && (plot.snr ?? 0) >= scaleLengths * SensorTuning.ir.spectralSnr;
    }

    /**
     * Fold an IR look into the track: the received intensity smoothed like the bearing; with a
     * position `at`, the radiant intensity, (R / R_ir)² times the received; the spectrum of a bright
     * look; a drive's plume read.
     */
    public static FoldInfrared(track: ReceiverEvidence, plot: IBearingPlot, time: number, at: Vec2 | null): void
    {
        if (plot.intensity !== undefined)
        {
            const ir = SensorTuning.ir;
            const gain = 1 - Math.exp(-Math.max(ir.update_s, time - (track.sourceSeen[eTrackSource.Infrared] ?? -Infinity)) / ir.smoothing_s);
            track.irReceived = track.irReceived === undefined ? plot.intensity : track.irReceived + (plot.intensity - track.irReceived) * gain;
            if (at)
            {
                const ratio = Math.hypot(at.x - plot.origin.x, at.y - plot.origin.y) / ir.rangeRef_km;
                const radiant = plot.intensity * ratio * ratio;
                track.irRadiant = track.irRadiant === undefined ? radiant : track.irRadiant + (radiant - track.irRadiant) * gain;
                track.radiantAt = time;
            }
            if (IdentityFeatures.ReadsSpectrum(plot))
            {
                const spectra = (track.spectra ??= {});
                spectra[plot.spectral!] = (spectra[plot.spectral!] ?? 0) + (plot.chance ?? 1);
            }
            if ((plot.spectral === eSpectralClass.Ntr || plot.spectral === eSpectralClass.Fusion || plot.spectral === eSpectralClass.Chemical)
            && (plot.snr ?? 0) >= ir.spectralSnr) track.plumeAt = time;
        }
    }

    /**
     * Fold an echo: its mean SNR from the measured amplitude (the excess over the threshold,
     * less one, is an unbiased look at it), the search set's own history, the cross-section relative
     * to the reference corvette, and the radar's measured radial speed.
     */
    public static FoldEcho(track: ReceiverEvidence, plot: IRadarPlot, time: number): void
    {
        const share = plot.chance ?? 1, smoothing = CmsTuning.EchoSmoothing * share;
        const looked = plot.amplitude - IdentityFeatures.Threshold - 1;
        track.snr = track.snr === undefined ? looked : track.snr + (looked - track.snr) * smoothing;
        if (plot.kind === eRangeSensor.Radar && !plot.lock)
        {
            const before = track.searchSignal?.snr;
            track.searchSignal = { snr: before === undefined ? looked : before + (looked - before) * smoothing, time };
        }
        if (plot.perRcs > 0)
        {
            track.rcsLooks = (track.rcsLooks ?? 0) + share;
            track.sizeAt = time;
            // A running mean that turns into a sliding one: the cross-section changes with aspect.
            const weight = Math.max(share / track.rcsLooks, smoothing / 3);
            track.rcs = (track.rcs ?? 0) + (looked / plot.perRcs - (track.rcs ?? 0)) * weight;
        }
    }

    /** An emitter not heard for `emitterMemory_s` is no longer counted on (it may have been switched off for good). */
    public static ForgetEmitters(track: ReceiverEvidence, time: number): void
    {
        const since = time - SensorTuning.esm.emitterMemory_s;
        if (track.emitters?.some(emitter => emitter.heard < since))
            track.emitters = track.emitters.filter(emitter => emitter.heard >= since);
        for (const name in track.emitterSeen)
        {
            const kind = name as eEmitterKind;
            if (track.emitterSeen[kind]! < since) delete track.emitterSeen[kind];
        }
        if (track.emitter === undefined || track.emitterSeen?.[track.emitter] !== undefined) return;
        const remembered = EmitterActivity.KindsSince(track, since);
        if (!remembered.includes(track.emitter))
            track.emitter = remembered.sort((a, b) => IdentityFeatures.EmitterPriority(b) - IdentityFeatures.EmitterPriority(a))[0];
    }
}
