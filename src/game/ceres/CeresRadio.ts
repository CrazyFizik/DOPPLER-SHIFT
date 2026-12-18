import { BandPlan } from '../../sim/comms/BandPlan';
import { LinkBudget } from '../../sim/comms/LinkBudget';
import { shadowed } from '../../sim/environment';
import { eSide } from '../../sim/ship/enums';
import { powerAvailable } from '../../sim/ship/units';
import type { SpaceShip } from '../../sim/ship/spaceShip';
import type { SectorRun } from '../sector';
import { eReport } from '../enums';
import { reportLine } from '../reports';
import { eDispatch } from './enums';
import { CERES } from './tuning';

/** Ship 0 is the public port desk. A ship's own flag selects its private net. */
export interface Dispatch<T = unknown>
{
    readonly Id: number;
    readonly Time: number;
    readonly Side: eSide;
    readonly Ship: number;
    readonly Group: number | null;
    readonly Order: number;
    readonly Kind: eDispatch;
    readonly Body: T;
    readonly ReplyTo: number | null;
}

/** Addressed dispatches are distinct from public transponder replies and automatic telemetry. */
export class CeresRadio
{
    private _serial = 0;
    private readonly _history: Dispatch[] = [];

    public constructor(private readonly _run: SectorRun) {}

    public get History(): readonly Dispatch[] { return this._history; }

    public Connected(ship: SpaceShip): boolean
    {
        const terminal = ship.units.avionics.comms;
        if (ship.weapons.destroyed || !powerAvailable(ship.units) || !terminal.CanLink || terminal.Net !== BandPlan.NetOf(ship.identity.side)) return false;
        const from = ship.helm.s.pos;
        const station = BandPlan.Station;
        // Common-carrier ports relay addressed traffic without exposing the fleet net.
        for (const port of this._run.map.bases)
        {
            if (port.side !== eSide.Neutral && port.side !== ship.identity.side) continue;
            const range = Math.hypot(from.x - port.pos.x, from.y - port.pos.y);
            if (LinkBudget.Delivers(terminal.Transmitter, terminal.Band_GHz, range, station.gain_dBi, station.noiseTemperature_K)
                && !shadowed(this._run.duel.encounter.environment.objects, from, port.pos)) return true;
        }
        return false;
    }

    public Send<T>(ship: SpaceShip, time: number, order: number, kind: eDispatch, body: T,
        replyTo: number | null = null): Dispatch<T> | null
    {
        if (!this.Connected(ship)) return null;
        if (kind === eDispatch.Report || kind === eDispatch.Request) ship.units.avionics.comms.Burst(time);
        return this.Record(ship.identity.side, ship.id, time, order, kind, body, replyTo);
    }

    public Notice(time: number, text: string): void
    {
        this.Record(eSide.Neutral, 0, time, 0, eDispatch.Notice, text, null);
        if (this.Connected(this._run.duel.player)) this.Display(time, 'PORT', text);
    }

    /** Local bridge output. Caller supplies only facts the player is entitled to read. */
    public Display(time: number, desk: string, call: string): void
    {
        this._run.bulletins.push({ time, ...reportLine(eReport.CeresDispatch, { desk, call }) });
        if (this._run.bulletins.length > CERES.newsLimit) this._run.bulletins.shift();
    }

    private Record<T>(side: eSide, ship: number, time: number, order: number, kind: eDispatch,
        body: T, replyTo: number | null): Dispatch<T>
    {
        const fleet = side === eSide.Blue ? this._run.imperial : this._run.command;
        const group = side === eSide.Neutral ? ship || null : fleet.groupOf(ship)?.id ?? null;
        const signal = Object.freeze({ Id: ++this._serial, Ship: ship, Group: group, Side: side, Order: order,
            Time: time, Kind: kind, Body: body, ReplyTo: replyTo });
        this._history.push(signal);
        if (this._history.length > CERES.historyLimit * 4) this._history.shift();
        return signal;
    }
}
