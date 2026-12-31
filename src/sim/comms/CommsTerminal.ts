import type { EquipmentLine } from '../ship/electromagneticSignature';
import { SubSystem } from '../ship/subsystem';
import { Emission, type IFingerprint } from '../sensors/signals/Emission';
import { eEmitterKind } from '../sensors/enums';
import { RadarEquation } from '../sensors/radar/RadarEquation';
import type { ITransmission } from '../sensors/signals/Signature';
import { SensorTuning } from '../sensors/SensorTuning';
import { BandPlan, type TerminalModel } from './BandPlan';
import { LinkBudget } from './LinkBudget';
import { eFleetReport, type eCommsNet } from './enums';
import { FleetReport } from './FleetReport';
import type { eUnitStatus } from '../ship/enums';
import type { Vec2 } from '../vec';

/** What the terminal reads from its ship each tick to form its reports. */
export interface ReportInputs
{
    readonly Id: number;
    readonly Pos: Vec2;
    readonly Vel: Vec2;
    /** The main engine is thrusting. */
    readonly Thrusting: boolean;
    /** The fire-control radar's locked track, and the CMS's tracks to read its position from. */
    readonly Lock: number | null;
    readonly Tracks: readonly { readonly number: number; readonly pos: Vec2 | null }[];
    /** Rounds launched so far. */
    readonly Launches: number;
    /** Every installed unit, in a fixed order: their damage states are compared tick to tick. */
    readonly Units: readonly SubSystem[];
}

/** Report priority when several events wait for the interval: lower goes first. */
function Rank(kind: eFleetReport): number
{
    switch (kind)
    {
        case eFleetReport.Launch: return 0;
        case eFleetReport.Illuminate: return 1;
        case eFleetReport.Status: return 2;
        default: return 3;
    }
}

/**
 * The ship's radio. It is tuned to its side's net when the ship is
 * built. Its receiver leaks a weak tone on the net's channel while it works. It reports only on
 * events (a manoeuvre, a LOCK, a launch, a damage change), at most once every `minInterval_s`: an
 * event inside that interval waits for its end. A drifting ship that does nothing stays silent. Each
 * report is a burst. It keeps the latest report heard from each sender.
 */
export class CommsTerminal extends SubSystem
{
    private _net: eCommsNet | null = null;
    private _lastBurst = -Infinity;
    private _lastReport = -Infinity;
    private _pending: eFleetReport | null = null;
    private _thrusting = false;
    private _lock: number | null = null;
    private _launches = 0;
    private _statuses: eUnitStatus[] | null = null;
    private _outgoing: FleetReport | null = null;
    private _heard = new Map<number, FleetReport>();
    private _distress = new Map<number, FleetReport>();

    public get Model(): TerminalModel
    {
        return BandPlan.Terminal(this.spec.modelId);
    }

    /** Only the outgoing burst is derated. Keep the fitted model for reception. */
    public get Transmitter(): TerminalModel
    {
        const model = this.Model;
        const output = this.effectiveness();
        return output === 1 ? model : { ...model, burstPower_kW: model.burstPower_kW * output };
    }

    /** The net the terminal is tuned to; none before the ship is built. */
    public get Net(): eCommsNet | null
    {
        return this._net;
    }

    /** The net's reporting channel, GHz. */
    public get Band_GHz(): number
    {
        if (this._net === null) throw new Error(`${this.spec.installationId} is not tuned to a net`);
        return BandPlan.NetBand_GHz(this._net);
    }

    /** Tuned, working and powered: it can send and receive. */
    public get CanLink(): boolean
    {
        return this._net !== null && this.effectiveness() > 0;
    }

    /** The report sent this tick, if any. */
    public get Outgoing(): FleetReport | null
    {
        return this._outgoing;
    }

    /** The latest report heard from each sender on the net. */
    public get Heard(): ReadonlyMap<number, FleetReport>
    {
        return this._heard;
    }

    public Tune(net: eCommsNet): void
    {
        this._net = net;
    }

    /** Whether `receiver`, `distance_km` away on the same net, decodes this terminal's burst. */
    public Reaches(receiver: CommsTerminal, distance_km: number): boolean
    {
        return this.CanLink && receiver.CanLink && receiver.Net === this._net
            && LinkBudget.Delivers(this.Transmitter, this.Band_GHz, distance_km, receiver.Model.gain_dBi, receiver.Model.noiseTemperature_K);
    }

    /**
     * Note this tick's event (a launch, a new LOCK, a damage state, the engine starting or stopping)
     * and send the most important pending one once `minInterval_s` has passed since the last report.
     * A terminal that cannot link sends nothing but keeps up with its ship. The check runs every
     * tick, so it compares a few numbers and allocates nothing unless a report goes out.
     */
    public Report(inputs: ReportInputs, time: number): void
    {
        this._outgoing = null;
        const statusChanged = this.RecordStatuses(inputs.Units);
        const event = this.Event(inputs, statusChanged);
        this._thrusting = inputs.Thrusting;
        this._lock = inputs.Lock;
        this._launches = inputs.Launches;
        if (event !== null && (this._pending === null || Rank(event) < Rank(this._pending))) this._pending = event;
        if (this._pending === null || !this.CanLink || time - this._lastReport < this.Model.minInterval_s) return;
        const kind = this._pending;
        this._pending = null;
        const subject = kind === eFleetReport.Illuminate ? inputs.Tracks.find((track) => track.number === inputs.Lock)?.pos ?? null : null;
        this._outgoing = new FleetReport(kind, inputs.Id, time, inputs.Pos, inputs.Vel, subject);
        this._lastReport = time;
        this.Burst(time);
    }

    public Receive(report: FleetReport): void
    {
        this._heard.set(report.From, report);
    }

    /** The guard receiver decoded an SOS call. */
    public ReceiveDistress(call: FleetReport): void
    {
        this._distress.set(call.From, call);
    }

    /**
     * The SOS calls current at `time`: a beacon repeats every `repeat_s`, so a call not renewed by
     * then has stopped or gone out of reach. Nothing is decoded while the terminal is down.
     */
    public Distress(time: number): FleetReport[]
    {
        if (!this.CanLink) return [];
        return [...this._distress.values()].filter((call) => call.Age(time) <= BandPlan.Beacon.repeat_s);
    }

    /** Key one burst on the net now. */
    public Burst(time: number): void
    {
        if (this.CanLink) this._lastBurst = time;
    }

    /**
     * What the terminal transmits now: a burst keyed since the previous ESM look. A burst is keyed
     * after the tick's snapshot, so it shows in the snapshots of the following ESM interval, where
     * every ESM in range hears it once whatever the simulation step.
     */
    public Transmissions(time: number, fingerprint: IFingerprint): ITransmission[]
    {
        if (!this.CanLink || !(time > this._lastBurst && time - this._lastBurst <= SensorTuning.esm.update_s)) return [];
        const model = this.Transmitter;
        return [{ kind: eEmitterKind.Datalink, power: RadarEquation.EsmPowerOfEirp(RadarEquation.Eirp_W(model.burstPower_kW, model.gain_dBi), this.Band_GHz),
            params: Emission.Transmit(BandPlan.BurstEmission(this._net!), fingerprint) }];
    }

    /** The receiver's leak as an equipment line, scaled by the unit's effectiveness like every other. */
    public LeakLines(): readonly EquipmentLine[]
    {
        if (this._net === null || this.Model.leak_W <= 0) return [];
        return [{ band_GHz: this.Band_GHz, eirp_W: this.Model.leak_W, thrustEirp_W: 0 }];
    }

    /** Store the units' damage states; true when one changed since the last tick. */
    private RecordStatuses(units: readonly SubSystem[]): boolean
    {
        if (this._statuses === null || this._statuses.length !== units.length)
        {
            const first = this._statuses === null;
            this._statuses = units.map((unit) => unit.status);
            return !first;
        }
        let changed = false;
        for (let index = 0; index < units.length; index++)
        {
            const status = units[index].status;
            if (status !== this._statuses[index])
            {
                this._statuses[index] = status;
                changed = true;
            }
        }
        return changed;
    }

    private Event(inputs: ReportInputs, statusChanged: boolean): eFleetReport | null
    {
        if (inputs.Launches > this._launches) return eFleetReport.Launch;
        if (inputs.Lock !== null && inputs.Lock !== this._lock) return eFleetReport.Illuminate;
        if (statusChanged) return eFleetReport.Status;
        if (inputs.Thrusting !== this._thrusting) return eFleetReport.Maneuver;
        return null;
    }

    public override copy(): CommsTerminal
    {
        const unit = this.copyStateTo(new CommsTerminal(this.spec));
        unit._net = this._net;
        unit._lastBurst = this._lastBurst;
        unit._lastReport = this._lastReport;
        unit._pending = this._pending;
        unit._thrusting = this._thrusting;
        unit._lock = this._lock;
        unit._launches = this._launches;
        unit._statuses = this._statuses === null ? null : [...this._statuses];
        unit._outgoing = this._outgoing;
        unit._heard = new Map(this._heard);
        unit._distress = new Map(this._distress);
        return unit;
    }
}
