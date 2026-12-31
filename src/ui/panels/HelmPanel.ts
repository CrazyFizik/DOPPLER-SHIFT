import { FuelReserve } from '../../game/FuelReserve';
import type { ShipView } from '../../sim/ship/view';
import { angleOf, length, toBearingDeg } from '../../sim/vec';
import { Dom } from '../Dom';
import type { IFlightReadout } from '../models/IFlightReadout';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface IHelmModel
{
    readonly View: ShipView;
    readonly Flight: IFlightReadout;
}

/** HELM on NAV: the least a captain needs to fly. Acceleration, rotation, mass and the jets are on ENG. */
export class HelmPanel implements IPanel<IHelmModel>
{
    public readonly Box: HTMLElement;
    private readonly _speed: HTMLElement;
    private readonly _course: HTMLElement;
    private readonly _deltaV: HTMLElement;
    private readonly _target: HTMLElement;

    public constructor()
    {
        this.Box = PanelBox.Create('nav', 'HELM').Box;
        this._speed = PanelBox.Row(this.Box, 'SPD', 'Current linear speed');
        this._course = PanelBox.Row(this.Box, 'CRS', 'Direction of travel');
        this._deltaV = PanelBox.Row(this.Box, 'ΔV', 'Remaining and full-tank delta-v using the main engine');
        this._target = PanelBox.Row(this.Box, 'TV', 'Target velocity: the speed the autopilot is taking the ship to (its peak, or the speed it brakes to), from the flown preview');
    }

    public Update({ View: view, Flight: flight }: IHelmModel): void
    {
        const speed = length(view.own.vel);
        Dom.Text(this._speed, `${speed.toFixed(3)} KM/S`);
        Dom.Text(this._course, speed > 0.001 ? String(Math.round(toBearingDeg(angleOf(view.own.vel))) % 360).padStart(3, '0') : '---');
        Dom.Text(this._deltaV, `${flight.DeltaV_kms.toFixed(2)} / ${flight.FullDeltaV_kms.toFixed(2)} KM/S`);
        Dom.Class(this._deltaV, 'warn', FuelReserve.Low(view));
        Dom.Class(this._deltaV, 'alarm', FuelReserve.Empty(view));
        const target = flight.Target;
        const bound = target?.open ? target.speedingUp ? '≥ ' : '≤ ' : '';
        Dom.Text(this._target, target === null ? '---' : `${bound}${length(target.velocity).toFixed(3)} KM/S`);
    }
}
