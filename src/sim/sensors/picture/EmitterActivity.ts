import { eEmitterKind, eTrackSource } from '../enums';
import { SensorTuning } from '../SensorTuning';

interface IEmitterHistory
{
    emitter?: eEmitterKind;
    emitterSeen?: Partial<Record<eEmitterKind, number>>;
    emitters?: readonly { kind: eEmitterKind; heard: number }[];
    sourceSeen?: Partial<Record<eTrackSource, number>>;
}

/** Recent intercepts used by the seeker and by both captains. */
export class EmitterActivity
{
    private constructor() {}

    /** Measured activity per kind, independent of whether the receiver resolved its parameters. */
    public static KindsSince(track: IEmitterHistory, since: number): eEmitterKind[]
    {
        const kinds: eEmitterKind[] = [];
        for (const name in track.emitterSeen)
        {
            const kind = name as eEmitterKind;
            if (track.emitterSeen[kind]! >= since) kinds.push(kind);
        }
        for (const emitter of track.emitters ?? [])
            if (emitter.heard >= since && !kinds.includes(emitter.kind)) kinds.push(emitter.kind);
        // Older hand-built tracks may only record the primary kind and its ESM look time.
        if (!track.emitterSeen && !track.emitters?.length && track.emitter !== undefined
            && (track.sourceSeen?.[eTrackSource.Esm] ?? -Infinity) >= since) kinds.push(track.emitter);
        return kinds;
    }

    // One missed revisit may interrupt the signal without losing the homing cue.
    private static readonly ActiveVisits = 2;

    /** Thermal availability uses the same observation window as radio activity. */
    public static Infrared(track: IEmitterHistory, time: number): boolean
    {
        return (track.sourceSeen?.[eTrackSource.Infrared] ?? -Infinity) >= time - EmitterActivity.ActiveVisits * SensorTuning.ir.update_s;
    }

    /** A missed receiver look is tolerated; recognition memory does not imply a live transmitter. */
    public static Emitters(track: IEmitterHistory, time: number): eEmitterKind[]
    {
        return EmitterActivity.KindsSince(track, time - EmitterActivity.ActiveVisits * SensorTuning.esm.update_s);
    }

    public static IsDeliberate(kind: eEmitterKind): boolean
    {
        return kind === eEmitterKind.Radar || kind === eEmitterKind.FireControl
            || kind === eEmitterKind.Jammer || kind === eEmitterKind.Seeker;
    }
}
