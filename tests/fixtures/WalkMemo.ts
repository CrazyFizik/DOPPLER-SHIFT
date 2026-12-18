/**
 * Cache one exact argument tuple per numeric key in the reference calculation.
 * A collision replaces one cached result and cannot substitute a different answer.
 * Copy vectors only on insertion so callers can reuse their input arrays.
 */
export class WalkMemo
{
    private readonly _up: readonly number[];
    private readonly _fresh: readonly number[];
    private readonly _persistent: readonly number[];

    public constructor(private readonly _start: number, up: readonly number[], private readonly _down: number,
        fresh: readonly number[], persistent: readonly number[], private readonly _result: number)
    {
        this._up = up.slice();
        this._fresh = fresh.slice();
        this._persistent = persistent.slice();
    }

    public Match(start: number, up: readonly number[], down: number, fresh: readonly number[],
        persistent: readonly number[]): number | undefined
    {
        if (start !== this._start || down !== this._down || !WalkMemo.Equal(this._up, up)
            || !WalkMemo.Equal(this._fresh, fresh) || !WalkMemo.Equal(this._persistent, persistent)) return undefined;
        return this._result;
    }

    private static Equal(a: readonly number[], b: readonly number[]): boolean
    {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++)
        {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }
}
