import { TorpedoComponent } from './TorpedoComponent';
import { eTorpedoComponent } from '../enums';
import type { VesselMotion } from '../../IVessel';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';
import { fragmentDamage } from '../physics/fragmentation';

type Payload = Pick<TorpedoBlueprint, 'fuse' | 'warhead'>;

/** One field may expose several bodies at the same instant. */
export class FragmentWarhead extends TorpedoComponent
{
    private readonly _payload: Payload;

    public constructor(payload: Payload)
    {
        super(eTorpedoComponent.Warhead);
        this._payload = payload;
    }

    public get FragmentationRadius(): number { return this._payload.warhead.fragmentRadius_km; }

    /** The same point-field exposure for any two poses at the instant of the burst. */
    public Exposure(burst: VesselMotion, recipient: VesselMotion): number
    {
        const distance = Math.hypot(burst.pos.x - recipient.pos.x, burst.pos.y - recipient.pos.y);
        const speed = Math.hypot(burst.vel.x - recipient.vel.x, burst.vel.y - recipient.vel.y);
        return this.DamageAt(distance, speed);
    }

    public DamageAt(distance: number, relativeSpeed: number): number
    {
        return fragmentDamage(this._payload, distance, relativeSpeed);
    }
}
