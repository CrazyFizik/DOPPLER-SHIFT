import { DetectionChances } from '../DetectionChances';
import { eEmitterKind, eMeasurement, eObservationChannel, eRangeSensor } from '../enums';
import { LookChain } from '../LookChain';
import type { IObservation, IPrecision } from '../Observation';
import { RadarEcho } from '../radar/RadarEcho';
import { CmsTuning } from '../units/CmsTuning';

/** One set's looks at one source: whether it holds the source and how well it measures. */
export class SensorHistory
{
    public readonly Channel: eObservationChannel;
    /** Whether the set measures a distance. */
    public readonly Ranges: boolean;
    private readonly _chain: LookChain;
    private _lastHit = -Infinity;
    private _lastFed = -Infinity;
    private _lastLook = -Infinity;
    private _lastRate = -Infinity;
    private _revisit_s = 0;
    private _precision?: IPrecision;
    private _exposure?: IPrecision;
    private _share = 1;
    /** Part of the last look's turn that has not yet been credited, s. */
    private _left_s = 0;
    /** Credit per second belongs to the received look, even if the next scan changes range. */
    private _creditRate = 0;

    /** This pass contributes one kinematic look worth taking, all distinct pass detections for identity, or a fainter chance. */
    private _hit: IObservation | null = null;
    private readonly _hits: IObservation[] = [];
    private _faint: number | null = null;

    public constructor(look: IObservation)
    {
        this._chain = new LookChain(look.Cell.Activation, look.Channel === eObservationChannel.FireControl);
        this.Channel = look.Channel;
        this.Ranges = DetectionChances.IsRanged(look.Sensor);
    }

    /** The channel has passed its activation threshold and may feed the contact estimate. */
    public get Opened(): boolean { return this._chain.Opened; }
    public get Held(): boolean { return this._chain.Held; }
    /** The set still sees the source, held or not. */
    public get Engaged(): boolean { return this._chain.Alive; }
    /** The set has more likely detected the source by now than not. */
    public get Seen(): boolean { return this._chain.Seen; }
    public get LastHit(): number { return this._lastHit; }
    public get LastRate(): number { return this._lastRate; }
    public get Period(): number { return this._revisit_s; }
    public get LastVisit(): number { return this._lastLook; }
    public get Hit(): IObservation | null { return this._hit; }
    /** Every distinct detection received on this channel during the current pass. */
    public get Hits(): readonly IObservation[] { return this._hits; }
    /** What the last look measured. */
    public get Precision(): IPrecision | undefined { return this._precision; }
    /** Chance of the last look, which is the share of its information that counts. */
    public get Share(): number { return this._share; }

    /** Variance in km² of a single range observation, including alignment. */
    public get RangeVariance(): number
    {
        const at = this._precision!;
        return at.RangeOwn + at.Range / this._share;
    }

    /** Rate variance over one effective independent revisit. Alignment cancels; correlated frames span T / tanh(T / 2τ). */
    public DifferenceVariance(noise: number): number
    {
        // The first frame has no predecessor. For correlated frames, use the same effective independent interval
        // T / tanh(T / 2τ) (>= 2τ) as SensorHistory.Read so initial rate variance stays bounded as T -> 0.
        const plot = this._hit?.Plot;
        const tau = plot && 'correlation_s' in plot && plot.correlation_s;
        const span = tau
            ? (this._revisit_s > 0 ? this._revisit_s / Math.tanh(this._revisit_s / (2 * tau)) : 2 * tau)
            : this._revisit_s;
        return 2 * noise / (this._share * span * span);
    }

    /** Several readings of one pass share one vote. The strongest gives the measurement, or the best geometry where illuminators differ. */
    public Detect(look: IObservation): void
    {
        this._hits.push(look);
        const held = this._hit?.Plot, candidate = look.Plot;
        let better = !this._hit || look.Snr > this._hit.Snr;
        if (candidate?.kind === eRangeSensor.Passive && held?.kind === eRangeSensor.Passive)
            better = Math.hypot(candidate.errAlong, candidate.errCross) < Math.hypot(held.errAlong, held.errCross);
        if (better) this._hit = look;
    }

    public Miss(revisit: number, chance: number): void
    {
        this._faint = Math.max(this._faint ?? 0, chance);
        if (revisit > 0) this._revisit_s = revisit;
    }

    /** Count this pass's look, or let go of a source nobody has looked at for three turns. */
    public Count(time: number): void
    {
        const hit = this._hit;
        if (this.Engaged && this._revisit_s > 0 && time - this._lastLook > CmsTuning.Run * this._revisit_s) this.Release();
        if (hit)
        {
            this._left_s = 0;
            this._exposure = undefined;
            this._precision = SensorHistory.Read(hit, hit.Time - this._lastFed);
            this._chain.Add(hit.Chance);
            const plot = hit.Plot;
            if (plot && 'confirmed' in plot && plot.confirmed) this._chain.Confirm();
            else if (plot && 'emitter' in plot && plot.emitter === eEmitterKind.Transponder) this._chain.ConfirmSeen();
            this._revisit_s = hit.Cell.Revisit_s;
            this._lastHit = this._lastLook = hit.Time;
            if ((hit.Support & (eMeasurement.Radial | eMeasurement.Projection)) !== 0) this._lastRate = hit.Time;
            this._share = hit.Chance;
        }
        else if (this._faint !== null)
        {
            this._chain.Add(this._faint);
            this._lastLook = time;
        }
    }

    public Close(): void
    {
        this._hit = null;
        this._hits.length = 0;
        this._faint = null;
    }

    /** Record that this channel's latest look entered the contact filter (sets correlation gap for the next look). */
    public MarkFed(time: number): void
    {
        this._lastFed = Math.max(this._lastFed, time);
    }

    /** Spread only the unspent share, using the period and uncertainty at reception. */
    public Credit(exposure: IPrecision, remaining: number): void
    {
        this._exposure = exposure;
        this._left_s = remaining > 0 ? this._revisit_s : 0;
        this._creditRate = remaining * this._share * exposure.Fresh / this._revisit_s;
    }

    public get Exposure(): IPrecision | undefined { return this._exposure ?? this._precision; }

    /** Part of the last look's turn that is still to be credited, s. */
    public get Left(): number { return this._left_s; }

    /** Share of one look to count over the next `step` seconds. */
    public Spend(step: number): number
    {
        const spent = Math.min(step, this._left_s);
        this._left_s -= spent;
        return this._creditRate * spent;
    }

    public Release(): void
    {
        this._chain.Reset();
        this._lastFed = -Infinity;
        this._left_s = 0;
    }

    public Clone(): SensorHistory
    {
        if (this._hit || this._hits.length || this._faint !== null) throw new Error('Finish the observation pass before branching');
        return Object.assign(Object.create(SensorHistory.prototype) as SensorHistory, this, { _chain: this._chain.Clone(), _hits: [] });
    }

    /** Part the error of a look into its noise and the instrument's own. */
    private static Read(look: IObservation, gap: number): IPrecision | undefined
    {
        const { Plot: plot, Cell: cell } = look;
        if (!plot) return undefined;
        if ('range' in plot) return RadarEcho.Precision(plot, cell);
        const own = Math.min(plot.err ** 2, (cell.BearingFloor_rad ?? 0) ** 2);
        // The first frame is independent. Later frames of an integrated image overlap.
        const fresh = plot.correlation_s ? Math.tanh(gap / (2 * plot.correlation_s)) : 1;
        return { Fresh: fresh, Bearing: plot.err ** 2 - own, BearingOwn: own, Range: Infinity, RangeOwn: Infinity, Radial: Infinity };
    }
}
