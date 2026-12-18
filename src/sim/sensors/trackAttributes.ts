import type { ReceiverEvidence } from './picture/ContactRecord';
// Fold current observations into the contact's accumulated classification evidence.
import type { Vec2 } from '../vec';
import { foldParams, isBurst, paramDistance, type EmitterEstimate, type MeasuredParams } from './emission';
import { emitterKindsSince } from './emitterActivity';
import { eEmitterKind, eRangeSensor, eSpectralClass, eSpectralGroup, eTrackSource } from './enums';
import { SpectrumMatch } from './SpectrumMatch';
import type { BearingPlot } from './observation';
import type { RadarPlot } from './radar';
import { thresholdFor } from './signature';
import { SENSOR_TUNING } from './tuning';

const THRESHOLD = thresholdFor(SENSOR_TUNING.radar.pfa);

/** The main emitter's priority: a deliberate emitter over an equipment tone over a burst. */
export function emitterPriority(kind: eEmitterKind): number
{
    return isBurst(kind) ? 0 : kind === eEmitterKind.Equipment ? 1 : 2;
}

/** A fixed equipment tone joins only its measured frequency gate; no model or installation ID is available. */
export function emitterIndex(list: readonly EmitterEstimate[], kind: eEmitterKind, params: MeasuredParams): number
{
    if (kind !== eEmitterKind.Equipment) return list.findIndex(emitter => emitter.kind === kind);
    let index = -1;
    let distance: number = SENSOR_TUNING.esm.paramGate;
    list.forEach((emitter, candidate) =>
    {
        if (emitter.kind !== kind) return;
        const d = paramDistance(emitter, params);
        if (d <= distance)
        {
            index = candidate;
            distance = d;
        }
    });
    return index;
}

/** Fold an intercept's parameters into the track's estimate of that emitter. */
export function foldEmitter(track: ReceiverEvidence, kind: eEmitterKind, plot: BearingPlot, time: number): void
{
    const list = (track.emitters ??= []);
    const index = emitterIndex(list, kind, plot.params!);
    const folded = foldParams(index >= 0 ? list[index] : undefined, kind, plot.params!, time);
    // Only the latest level is kept: it is what the receiver hears now, not part of the estimate.
    const snr = plot.snr ?? (index >= 0 ? list[index].snr : undefined);
    if (snr !== undefined) folded.snr = snr;
    if (index >= 0) list[index] = folded;
    else list.push(folded);
}

/** A shared line can contribute to the spectrum without identifying any of the members. */
export function foldEquipmentLine(track: ReceiverEvidence, plot: BearingPlot, strength: number): void
{
    if (plot.emitter === eEmitterKind.Equipment && plot.params && strength > 0)
        SpectrumMatch.Hear(track.heardSpectrum ??= SpectrumMatch.Create(), plot.params.carrier_GHz, strength);
}

/**
 * An ESM intercept surely of this track: its radial speed, the emitter kinds heard and when, the
 * main emitter (what it hunts or hides with; a burst only while nothing else is heard), the emitter
 * estimates and a broadcast role.
 */
export function foldIntercept(track: ReceiverEvidence, plot: BearingPlot, time: number, strength: number): void
{
    (track.radialObservations ??= {})[eTrackSource.Esm] = { value: plot.radial, time };
    if (plot.emitter !== 'plume')
    {
        (track.emitterSeen ??= {})[plot.emitter] = time;
        if (track.emitter === undefined || emitterPriority(plot.emitter) >= emitterPriority(track.emitter)) track.emitter = plot.emitter;
        if (plot.emitter === eEmitterKind.Equipment) foldEquipmentLine(track, plot, strength);
        if (plot.params) foldEmitter(track, plot.emitter, plot, time);
    }
    if (plot.broadcastRole) track.broadcastRole = plot.broadcastRole;
}

/** The receiver can separate these broad families before it has a project or an operator. */
export function spectrumGroup(spectral: eSpectralClass): eSpectralGroup
{
    if (spectral === eSpectralClass.Chemical) return eSpectralGroup.Motor;
    if (spectral === eSpectralClass.Flare) return eSpectralGroup.Flare;
    if (spectral === eSpectralClass.Body) return eSpectralGroup.Body;
    return eSpectralGroup.Ship;
}

/** Is a bright IR look reliable enough to judge by its spectrum (a misread under 5 %)? */
export function readsSpectrum(plot: BearingPlot): plot is BearingPlot & { spectral: eSpectralClass }
{
    return plot.spectral !== undefined && (plot.snr ?? 0) >= 3 * SENSOR_TUNING.ir.spectralSnr;
}

/**
 * Fold an IR look into the track: the received intensity smoothed like the bearing; with a
 * position `at`, the radiant intensity, (R / R_ir)² times the received; the spectrum of a bright
 * look; a drive's plume read.
 */
export function foldInfrared(track: ReceiverEvidence, plot: BearingPlot, time: number, at: Vec2 | null): void
{
    if (plot.intensity !== undefined)
    {
        const ir = SENSOR_TUNING.ir;
        const gain = 1 - Math.exp(-Math.max(ir.update_s, time - (track.sourceSeen[eTrackSource.Infrared] ?? -Infinity)) / ir.smoothing_s);
        track.irReceived = track.irReceived === undefined ? plot.intensity : track.irReceived + (plot.intensity - track.irReceived) * gain;
        if (at)
        {
            const ratio = Math.hypot(at.x - plot.origin.x, at.y - plot.origin.y) / ir.rangeRef_km;
            const radiant = plot.intensity * ratio * ratio;
            track.irRadiant = track.irRadiant === undefined ? radiant : track.irRadiant + (radiant - track.irRadiant) * gain;
            track.radiantAt = time;
        }
        if (readsSpectrum(plot))
        {
            const spectra = (track.spectra ??= {});
            spectra[plot.spectral!] = (spectra[plot.spectral!] ?? 0) + 1;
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
export function foldEcho(track: ReceiverEvidence, plot: RadarPlot, time: number): void
{
    const smoothing = SENSOR_TUNING.tracker.snrSmoothing;
    const looked = plot.amplitude - THRESHOLD - 1;
    track.snr = track.snr === undefined ? looked : track.snr + (looked - track.snr) * smoothing;
    if (plot.kind === eRangeSensor.Radar && !plot.lock)
    {
        const before = track.searchSignal?.snr;
        track.searchSignal = { snr: before === undefined ? looked : before + (looked - before) * smoothing, time };
    }
    if (plot.perRcs > 0)
    {
        track.rcsLooks = (track.rcsLooks ?? 0) + 1;
        track.sizeAt = time;
        // A running mean that turns into a sliding one: the cross-section changes with aspect.
        const weight = Math.max(1 / track.rcsLooks, smoothing / 3);
        track.rcs = (track.rcs ?? 0) + (looked / plot.perRcs - (track.rcs ?? 0)) * weight;
    }
}

/** An emitter not heard for `emitterMemory_s` is no longer counted on (it may have been switched off for good). */
export function forgetEmitters(track: ReceiverEvidence, time: number): void
{
    const memory = SENSOR_TUNING.esm.emitterMemory_s;
    if (track.emitters && track.emitters.some((emitter) => time - emitter.heard > memory))
    {
        track.emitters = track.emitters.filter((emitter) => time - emitter.heard <= memory);
    }
    const remembered = emitterKindsSince(track, time - memory);
    if (track.emitter !== undefined && !remembered.includes(track.emitter))
    {
        track.emitter = remembered.sort((a, b) => emitterPriority(b) - emitterPriority(a))[0];
    }
    if (track.emitterSeen)
    {
        for (const [kind, seen] of Object.entries(track.emitterSeen) as [eEmitterKind, number][])
        {
            if (time - seen > memory) delete track.emitterSeen[kind];
        }
    }
}
