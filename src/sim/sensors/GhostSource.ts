import type { IKinematics } from './picture/IContactPicture';
import { ContactQueries } from './picture/ContactQueries';
import type { eObservationChannel } from './enums';
import type { ObservationBuffer } from './ObservationBuffer';
import type { IBearingPlot } from './Observation';
import type { IRadarPlot } from './radar/RadarEcho';
import { SensorTuning } from './SensorTuning';

type Plot = IRadarPlot | IBearingPlot;

/**
 * The images of real echoes in one sensor: folded over the display's range or reflected off a large body. An image
 * keeps one key while its geometry lasts, so the picture carries it as a source of its own.
 */
export class GhostSource
{
    /** An image has no physical object. */
    public static readonly Unassigned = -1;

    private readonly _channel: eObservationChannel;
    /** Keys are negative and distinct between a ship's sensors: −(offset + stride·n). */
    private readonly _offset: number;
    private static readonly Stride = 8;
    private _count = 0;
    private readonly _named = new Map<string, number>();
    private readonly _states = new Map<number, { State: IKinematics; Time: number }>();

    public constructor(channel: eObservationChannel, offset: number)
    {
        this._channel = channel;
        this._offset = offset;
    }

    /** Key the unkeyed echoes of real sources (folded, reflected) logged this pass. */
    public KeyEchoes(log: ObservationBuffer, from: number, end: number, own: IKinematics): void
    {
        const time = log.Time;
        const looks = log.Looks;
        for (let i = from; i < end; i++)
        {
            const look = looks[i];
            if (!look.Detected || look.Plot === null || look.Channel !== this._channel) continue;
            const plot = look.Plot as Plot;
            const name = plot.ghost;
            // Repeater signals carry their own key and share their motion with fire control.
            if (name === undefined || look.Source !== null) continue;
            const key = this.Named(name);
            this._states.set(key, { State: GhostSource.Apparent(plot, own), Time: time });
            looks[i] = { ...look, Source: key };
        }
        this.Prune(time);
    }

    /** Where a ghost reads at `time`: its last apparent state, carried along its apparent velocity. */
    public State(key: number, time: number): IKinematics | undefined
    {
        const entry = this._states.get(key);
        if (entry === undefined) return undefined;
        const age = time - entry.Time;
        const { pos, vel } = entry.State;
        return { pos: { x: pos.x + vel.x * age, y: pos.y + vel.y * age }, vel };
    }

    private NewKey(): number
    {
        return -(this._offset + GhostSource.Stride * this._count++);
    }

    private Named(name: string): number
    {
        let key = this._named.get(name);
        if (key === undefined)
        {
            key = this.NewKey();
            this._named.set(name, key);
        }
        return key;
    }

    /** Forget the states and names of ghosts not seen for as long as the picture keeps a contact. */
    private Prune(time: number): void
    {
        const keep = ContactQueries.MemoryDuration;
        for (const [key, entry] of this._states)
        {
            if (time - entry.Time <= keep) continue;
            this._states.delete(key);
        }
        for (const [name, key] of this._named) if (!this._states.has(key)) this._named.delete(name);
    }

    /**
     * A plot's apparent state. A ranged one: its place, moving at its radial speed along the line of
     * sight. A bearing has a direction only: a point on it at the ESM's instrumented horizon,
     * moving with us so the direction holds (the picture never ranges a bearing contact).
     */
    private static Apparent(plot: Plot, own: IKinematics): IKinematics
    {
        if (!('range' in plot))
        {
            const far = SensorTuning.esm.maxRange_km;
            return { pos: { x: own.pos.x + far * Math.cos(plot.bearing), y: own.pos.y + far * Math.sin(plot.bearing) }, vel: { ...own.vel } };
        }
        const radial = plot.radial ?? 0;
        const cos = Math.cos(plot.bearing);
        const sin = Math.sin(plot.bearing);
        return { pos: { ...plot.pos }, vel: { x: own.vel.x + radial * cos, y: own.vel.y + radial * sin } };
    }

    public CopyFrom(other: GhostSource): void
    {
        this._count = other._count;
        this._named.clear();
        this._states.clear();
        for (const [key, value] of other._named) this._named.set(key, value);
        for (const [key, state] of other._states) this._states.set(key, structuredClone(state));
    }
}
