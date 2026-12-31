import { eDefenceReason } from '../sensors/enums';
import type { IDefenceContact } from '../sensors/picture/DefencePicture';
import { RadarControls } from '../sensors/units/RadarControls';
import type { Order, SpaceShip } from '../ship/spaceShip';

/** Trade distant sweeps for quicker looks at an approaching return. Only captains own this control. */
export class DefenceSearch
{
    private _check?: { readonly Reference: number; readonly Restore_km: number };

    public Clone(): DefenceSearch
    {
        const copy = new DefenceSearch();
        copy._check = this._check;
        return copy;
    }

    /** React to the last local picture between helm decisions. Never switch on an emitter or authorize fire. */
    public Review(ship: SpaceShip, orders: Order[]): Order[]
    {
        const radar = ship.Cms.Search;
        const pds = ship.Pds;
        if (!this._check && (!radar.On || !ship.Cms.Defence.length)) return orders;
        const near = Math.max(RadarControls.MinimumRange_km, pds.Range);
        const searching = radar.On && radar.effectiveness() > 0 && ship.Cms.effectiveness() > 0
            && !orders.some(order => order.kind === 'radar' && !order.on);
        const cue = searching && pds.Total > 0 && pds.effectiveness() > 0
            ? ship.Cms.Defence.find(plot => this.Check(plot, pds.Range, near)) : undefined;
        if (cue)
        {
            if (this._check?.Reference !== cue.reference)
                this._check = { Reference: cue.reference, Restore_km: this._check?.Restore_km ?? radar.Range_km };
            if (radar.Range_km > near) orders.push({ kind: 'radarRange', km: near });
        }
        else if (this._check)
        {
            if (radar.Range_km === near && this._check.Restore_km > near)
                orders.push({ kind: 'radarRange', km: this._check.Restore_km });
            this._check = undefined;
        }
        return orders;
    }

    private Check(plot: IDefenceContact, reach: number, near: number): boolean
    {
        if (plot.range === null || plot.radial !== null && plot.radial >= 0) return false;
        const continuing = this._check?.Reference === plot.reference;
        // A corrected range just outside the mounts still fits on the short sweep.
        if (plot.range > (continuing ? near : reach)) return false;
        // Fire authority can expire between sweeps. A continuing range hold still merits another look.
        if (plot.reason === eDefenceReason.Stale) return continuing && plot.rangeHeld;
        return plot.reason === eDefenceReason.Inbound || plot.reason === eDefenceReason.NoClosure
            || plot.reason === eDefenceReason.Unclassified || plot.reason === eDefenceReason.Other && plot.number === null;
    }
}
