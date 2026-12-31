import { shadowed, type SpaceObject } from '../../environment';
import type { Vec2 } from '../../vec';
import { eBroadcastRole } from '../enums';
import { RadarEquation } from '../radar/RadarEquation';
import type { ISignature } from '../signals/Signature';

interface IIntegrationWindow
{
    readonly Channel: number;
    readonly Period: number;
    Remaining: number;
    Seen: number;
    readonly Energy: Map<number, number>;
}

/** Integrate received illumination once per transmitter. Evaluate range loss and aspect at readout. */
export class PclIntegration
{
    private readonly _windows = new Map<number, IIntegrationWindow>();

    public Clear(): void { this._windows.clear(); }

    /** Absence, a blocked direct signal or shutdown breaks the coherent reference. */
    public End(time: number): void
    {
        for (const [id, window] of this._windows)
            if (window.Seen !== time) this._windows.delete(id);
    }

    public Copy(): PclIntegration
    {
        const copy = new PclIntegration();
        for (const [id, window] of this._windows) copy._windows.set(id, { ...window, Energy: new Map(window.Energy) });
        return copy;
    }

    /** Return the completed exposure in joules per steradian for each clear echo path. */
    public Integrate(source: ISignature, targets: readonly ISignature[], receiver: Vec2, bodies: readonly SpaceObject[],
        time: number, dt: number, efficiency: number, random: () => number): ReadonlyMap<number, number> | undefined
    {
        const tx = source.radar!;
        const period = RadarEquation.PassiveLook_s(tx);
        let window = this._windows.get(source.id);
        if (!window || window.Channel !== tx.channel || window.Period !== period)
        {
            // At sector entry a transmitter may already be partway through its cycle.
            // Accumulate only what the receiver actually hears from now on.
            const phase = time <= dt && dt < period ? random() * period : 0;
            window = { Channel: tx.channel, Period: period, Remaining: period - phase, Seen: time, Energy: new Map() };
            this._windows.set(source.id, window);
        }
        window.Seen = time;
        const seconds = Math.min(dt, window.Remaining);
        window.Remaining -= seconds;
        const complete = window.Remaining <= PclIntegration.TimeTolerance_s;
        const flux = efficiency * tx.power_W / tx.solidAngle_sr;
        const next = complete ? new Map<number, number>() : undefined;
        for (const target of targets)
        {
            if (target === source || target.broadcastRole === eBroadcastRole.Nav || target.rcs <= 0) continue;
            if (shadowed(bodies, source.pos, target.pos, source.id, target.id)
                || shadowed(bodies, target.pos, receiver, target.id)) continue;
            window.Energy.set(target.id, (window.Energy.get(target.id) ?? 0) + flux * seconds);
            if (next && dt > seconds) next.set(target.id, flux * (dt - seconds));
        }
        if (!next) return undefined;
        this._windows.set(source.id, { ...window, Remaining: period - (dt - seconds), Energy: next });
        return window.Energy;
    }

    /** Accommodate fractional simulation ticks at the exact boundary. */
    private static readonly TimeTolerance_s = 1e-8;
}
