import { VesselSection, type ISectionHit } from '../../VesselSection';
import type { ISectionIntegrity } from '../../IVessel';
import type { eTorpedoComponent } from '../enums';
import type { RoundState } from './RoundState';
import type { TorpedoComponent } from './TorpedoComponent';

/** A single frame and an ordered list of the actual installations. Missing parts never cost a draw. */
export class TorpedoHull
{
    private readonly _frame: VesselSection;
    private readonly _sections: readonly ISectionIntegrity[];
    private readonly _parts: readonly TorpedoComponent[];

    public constructor(structureKg: number, parts: readonly (TorpedoComponent | null)[], state: Readonly<RoundState>)
    {
        this._frame = new VesselSection(VesselSection.Rating(structureKg / 1000), state.frameIntegrity);
        if (this.Broken) throw new RangeError('A live round needs positive frame integrity');
        this._sections = Object.freeze([this._frame]);
        this._parts = parts.filter((part): part is TorpedoComponent => part !== null);
        for (const key of state.FailedComponents ?? [])
        {
            const part = this._parts.find(item => item.Kind === key);
            if (!part || part.Failed) throw new RangeError('Absent or repeated torpedo component');
            part.Fail();
        }
    }

    public get Sections(): readonly ISectionIntegrity[] { return this._sections; }
    public get Integrity(): number { return this._frame.Integrity; }
    public get Broken(): boolean { return this._frame.Integrity === 0; }
    public get Installed(): readonly eTorpedoComponent[] { return Object.freeze(this._parts.map(part => part.Kind)); }
    public get Failed(): readonly eTorpedoComponent[]
    {
        return Object.freeze(this._parts.filter(part => part.Failed).map(part => part.Kind));
    }

    public TakeHit(points: number, draw: () => number): ISectionHit
    {
        const hit = this._frame.TakeHit(points, draw());
        if (hit.failureProbability > 0)
        {
            const working = this._parts.filter(part => !part.Failed);
            for (const { unit } of VesselSection.Faults(working, hit.failureProbability, draw)) unit.Fail();
        }
        return hit;
    }
}
