import type { eTorpedoComponent } from '../enums';

/** One installed part. A round has no crew, repair queue or component hit points. */
export abstract class TorpedoComponent
{
    private readonly _kind: eTorpedoComponent;
    private _failed = false;

    protected constructor(kind: eTorpedoComponent)
    {
        this._kind = kind;
    }

    public get Kind(): eTorpedoComponent { return this._kind; }
    public get Failed(): boolean { return this._failed; }

    public Fail(): void
    {
        this._failed = true;
    }
}
