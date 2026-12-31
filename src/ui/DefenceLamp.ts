/** Mounts fire for a few ship seconds, a blink at ×60. The bridge holds the sight of it on the wall clock. */
export class DefenceLamp
{
    private static readonly Hold_ms = 2_000;
    private _until = -Infinity;

    /** Lit from the first shot until two seconds after the last one. */
    public Observe(firing: boolean, now: number): boolean
    {
        if (firing) this._until = now + DefenceLamp.Hold_ms;
        return now < this._until;
    }
}
