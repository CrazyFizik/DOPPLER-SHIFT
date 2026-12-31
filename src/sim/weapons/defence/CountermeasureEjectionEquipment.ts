import { TICKS_PER_SECOND } from '../../clock';
import type { Environment, SpaceObject } from '../../environment';
import { eObjectKind } from '../../sensors/enums';
import { SensorTuning } from '../../sensors/SensorTuning';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { add, fromAngle, type Vec2 } from '../../vec';
import type { ICmeeBlueprint } from '../catalog/CmeeBlueprints';

type Mount = UnitSpec & { readonly set: ICmeeBlueprint };
type Pose = { readonly pos: Vec2; readonly vel: Vec2; readonly heading: number };

/** The two broadside banks share one magazine and one guarded firing cycle. */
export class CountermeasureEjectionEquipment extends SubSystem<Mount>
{
    private _packs: number;
    private _ticks = 0;
    private _ticksSinceRelease = Infinity;
    private _slots: number[] = [];

    public constructor(spec: Mount)
    {
        super(spec);
        this._packs = spec.set.packs;
    }

    public get Packs(): number { return this._packs; }
    public get Missing(): number { return this.spec.set.packs - this._packs; }
    public get Busy(): boolean { return this._ticks > 0; }
    public get Ready(): boolean { return this._packs > 0 && !this.Busy && this.effectiveness() > 0; }
    public get ReadyIn_s(): number { return this._ticks / TICKS_PER_SECOND + this._slots.length * this.spec.set.interval_s; }
    /** Age of the last pair actually ejected, even after a power loss or change of captain. */
    public get SinceRelease_s(): number { return this._ticksSinceRelease / TICKS_PER_SECOND; }

    public Supply(packs: number): void
    {
        if (Number.isSafeInteger(packs) && packs > 0) this._packs += Math.min(packs, this.Missing);
    }

    public Start(): void
    {
        if (!this.Ready) return;
        --this._packs;
        const set = this.spec.set;
        for (let slot = 0; slot < set.charges; ++slot) this._slots.push(slot);
        this._ticks = set.interval_s * TICKS_PER_SECOND;
    }

    /** The opened pack is spent. Restoring power must never fire the remaining charges. */
    public Abort(): void
    {
        this._slots.length = 0;
        this._ticks = 0;
    }

    public Advance(field: Environment, ship: Pose, time: number, dt: number, random: () => number): void
    {
        this._ticksSinceRelease += dt * TICKS_PER_SECOND;
        if (!this.Busy) return;
        const drive = this.effectiveness();
        if (!drive) return this.Abort();
        this._ticks -= dt * TICKS_PER_SECOND;
        if (this._ticks > 0) return;
        if (!this._slots.length) return this.Abort(); // End of the trailing guard.

        const set = this.spec.set;
        this._ticks += set.interval_s * TICKS_PER_SECOND;
        // Sample sectors without replacement so a pack cannot cluster along one ray.
        // The bow and stern quadrants stay clear even if the ship turns between charges.
        const [slot] = this._slots.splice(Math.floor(random() * this._slots.length), 1);
        const perSide = set.charges / 2;
        const side = slot < perSide ? -1 : 1;
        const fraction = (slot % perSide + random()) / perSide;
        const angle = ship.heading + side * (Math.PI / 4 + fraction * Math.PI / 2);
        const velocity = add(ship.vel, fromAngle(angle, set.eject_kms * drive));
        const release = (): Pick<SpaceObject, 'id' | 'born' | 'pos' | 'vel'> => ({ id: field.nextId++, born: time, pos: { ...ship.pos }, vel: { ...velocity } });
        const cloud = release();
        const { flare } = SensorTuning;
        this._ticksSinceRelease = 0;
        field.objects.push(
            { ...cloud, kind: eObjectKind.Chaff, rcs: 0, ir: 0, initial: set.rcs_m2, expires: time + set.chaffLife_s },
            { ...release(), kind: eObjectKind.Flare, reflectorId: cloud.id, rcs: 0, ir: flare.ir, initial: flare.ir, expires: time + set.flareLife_s },
        );
    }

    public override copy(): CountermeasureEjectionEquipment
    {
        const copy = this.copyStateTo(new CountermeasureEjectionEquipment(this.spec));
        copy._packs = this._packs;
        copy._ticks = this._ticks;
        copy._ticksSinceRelease = this._ticksSinceRelease;
        copy._slots = [...this._slots];
        return copy;
    }
}
