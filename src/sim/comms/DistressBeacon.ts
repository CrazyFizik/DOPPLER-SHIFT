import { Emission, type IFingerprint } from '../sensors/signals/Emission';
import { eEmitterKind } from '../sensors/enums';
import { RadarEquation } from '../sensors/radar/RadarEquation';
import type { ITransmission } from '../sensors/signals/Signature';
import { SensorTuning } from '../sensors/SensorTuning';
import type { Vec2 } from '../vec';
import { BandPlan } from './BandPlan';
import type { CommsTerminal } from './CommsTerminal';
import { eFleetReport } from './enums';
import { FleetReport } from './FleetReport';
import { LinkBudget } from './LinkBudget';

/**
 * The SOS beacon: battery-backed, apart from the comms
 * terminal, so it calls whatever the ship's power and radio. While on it repeats an open call on the
 * shared distress channel every `repeat_s`; every working terminal's guard receiver within the link
 * budget decodes it, and every ESM in range hears its burst.
 */
export class DistressBeacon
{
    private _on = false;
    private _lastCall = -Infinity;
    private _outgoing: FleetReport | null = null;

    public get On(): boolean
    {
        return this._on;
    }

    /** The call sent this tick, if any. */
    public get Outgoing(): FleetReport | null
    {
        return this._outgoing;
    }

    /** Switching on calls at once; switching off silences it. */
    public Switch(on: boolean): void
    {
        if (on && !this._on) this._lastCall = -Infinity;
        this._on = on;
    }

    /** Send this tick's call when one is due. */
    public Call(id: number, pos: Vec2, vel: Vec2, caller: string, time: number): void
    {
        this._outgoing = null;
        if (!this._on || time - this._lastCall < BandPlan.Beacon.repeat_s) return;
        this._lastCall = time;
        this._outgoing = new FleetReport(eFleetReport.Distress, id, time, pos, vel, null, caller);
    }

    /** Whether `receiver`'s guard receiver, `distance_km` away, decodes the call. */
    public Reaches(receiver: CommsTerminal, distance_km: number): boolean
    {
        return receiver.CanLink && LinkBudget.Delivers(BandPlan.Beacon, BandPlan.Distress_GHz, distance_km, receiver.Model.gain_dBi, receiver.Model.noiseTemperature_K);
    }

    /** Whether a base's station, `distance_km` away, decodes a call. */
    public ReachesStation(distance_km: number): boolean
    {
        return this._on && LinkBudget.Delivers(BandPlan.Beacon, BandPlan.Distress_GHz, distance_km, BandPlan.Station.gain_dBi, BandPlan.Station.noiseTemperature_K);
    }

    /** The call keyed since the previous ESM look, as the terminal's bursts are heard. */
    public Transmissions(time: number, fingerprint: IFingerprint): ITransmission[]
    {
        if (!this._on || !(time > this._lastCall && time - this._lastCall <= SensorTuning.esm.update_s)) return [];
        const model = BandPlan.Beacon;
        return [{ kind: eEmitterKind.Datalink, power: RadarEquation.EsmPowerOfEirp(RadarEquation.Eirp_W(model.burstPower_kW, model.gain_dBi), BandPlan.Distress_GHz),
            params: Emission.Transmit(BandPlan.DistressEmission(), fingerprint) }];
    }

    public Clone(): DistressBeacon
    {
        const copy = new DistressBeacon();
        copy._on = this._on;
        copy._lastCall = this._lastCall;
        copy._outgoing = this._outgoing;
        return copy;
    }
}
