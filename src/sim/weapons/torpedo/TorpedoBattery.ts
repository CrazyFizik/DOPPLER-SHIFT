import { eTorpedoComponent } from '../enums';
import { TorpedoComponent } from './TorpedoComponent';

/** The battery powers the charge and its fuse. The flight lifetime is a separate game deadline. */
export class TorpedoBattery extends TorpedoComponent
{
    private readonly _massKg: number;

    public constructor(massKg: number)
    {
        super(eTorpedoComponent.Battery);
        this._massKg = massKg;
    }

    public get MassKg(): number { return this._massKg; }
    public get Powered(): boolean { return !this.Failed; }
}
