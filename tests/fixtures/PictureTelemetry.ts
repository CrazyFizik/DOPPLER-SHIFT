/** One published row, reduced to what the plot and the card show. Every contact core publishes these fields. */
export interface IShownRow
{
    readonly number: number;
    readonly key: number;
    readonly mode: string;
    readonly pos: { readonly x: number; readonly y: number } | null;
    readonly vel: { readonly x: number; readonly y: number };
    readonly bearing: number;
    readonly errCross: number;
    readonly uncertainty: number;
    readonly quality?: number;
    readonly category?: string;
    readonly rankGuess?: string;
    readonly classGuess?: string;
    readonly designGuess?: string;
    readonly idSide?: string;
}

interface IPoint { readonly x: number; readonly y: number }

/** The history of one display number. */
interface ILife
{
    Row: IShownRow;
    At: number;
    /** Mode before the present one and when it ended. */
    Before: string;
    Since: number;
    /** Last visible correction of the mark, px. */
    Step: IPoint;
}

/** Everything a watch counts. Corrections are in pixels of the plot. */
export interface ITelemetry
{
    Seconds: number;
    /** Rows shown at once, on average and at most. */
    Rows: number;
    MostRows: number;
    Numbers: number;
    /** Corrections of a mark beyond its own drawn motion. */
    Steps: number;
    LargestStep: number;
    /** Two visible corrections in a row that point against each other. */
    Shakes: number;
    /** A mode left and taken up again within a real second. */
    Flickers: number;
    ModeChanges: number;
    /** A number that was off the plot for a while and returned. */
    Gaps: number;
    /** A learned field that went blank or was replaced. */
    Retractions: number;
    /** Root mean square of miss over ERR on points. */
    Honesty: number;
    /** Largest miss of a point drawn, km. */
    LargestMiss: number;
    /** Share of point seconds in which the miss is over three times ERR. */
    Misleading: number;
}

/**
 * Watch one picture as the player sees it, once per game second. At ×60 that is once per frame.
 * It reads published rows only. The real place of a source serves to score them.
 */
export class PictureTelemetry
{
    /** A correction the eye can notice, px. */
    private static readonly Visible_px = 1;
    /** One real second at ×60. */
    private static readonly Moment_s = 60;
    private static readonly Learned = ['category', 'rankGuess', 'classGuess', 'designGuess', 'idSide'] as const;

    private readonly _lives = new Map<number, ILife>();
    private readonly _count = { Seconds: 0, Rows: 0, MostRows: 0, Steps: 0, LargestStep: 0, Shakes: 0, Flickers: 0, ModeChanges: 0,
        Gaps: 0, Retractions: 0, Points: 0, Ratio: 0, LargestMiss: 0, Misleading: 0 };

    /** `_pixel_km` is the scale of the plot, `_ring_px` the radius at which a bearing is judged. */
    public constructor(private readonly _pixel_km: number, private readonly _ring_px = 500) {}

    public Sample(time: number, rows: readonly IShownRow[], place: (key: number) => IPoint | undefined): void
    {
        const count = this._count;
        const shown = rows.filter(row => row.number > 0 && row.mode !== 'LOST');
        count.Seconds++;
        count.Rows += shown.length;
        count.MostRows = Math.max(count.MostRows, shown.length);
        for (const row of shown)
        {
            const life = this._lives.get(row.number);
            const copy = { ...row, pos: row.pos && { ...row.pos }, vel: { ...row.vel } };
            if (!life) this._lives.set(row.number, { Row: copy, At: time, Before: '', Since: time, Step: { x: 0, y: 0 } });
            else
            {
                if (time - life.At > 1) count.Gaps++;
                else this.Compare(life, copy, time);
                this.Learn(life.Row, copy);
                life.Row = copy;
                life.At = time;
            }
            const real = place(row.key);
            if (row.pos && real) this.Score(row, Math.hypot(row.pos.x - real.x, row.pos.y - real.y));
        }
    }

    public get Result(): ITelemetry
    {
        const { Seconds, Rows, Points, Ratio, Misleading, ...rest } = this._count;
        return { ...rest, Seconds, Rows: Rows / Math.max(1, Seconds), Numbers: this._lives.size,
            Honesty: Points ? Math.sqrt(Ratio / Points) : 0, Misleading: Points ? Misleading / Points : 0 };
    }

    private Compare(life: ILife, row: IShownRow, time: number): void
    {
        const count = this._count;
        const old = life.Row;
        if (old.mode !== row.mode)
        {
            count.ModeChanges++;
            if (life.Before === row.mode && time - life.Since <= PictureTelemetry.Moment_s) count.Flickers++;
            life.Before = old.mode;
            life.Since = time;
        }
        const step = this.Correction(old, row);
        const size = Math.hypot(step.x, step.y);
        if (size < PictureTelemetry.Visible_px) return;
        count.Steps++;
        count.LargestStep = Math.max(count.LargestStep, size);
        if (step.x * life.Step.x + step.y * life.Step.y < 0) count.Shakes++;
        life.Step = step;
    }

    /** What the mark did beside moving on at its published velocity, px. The first range of a bearing is news, not a correction. */
    private Correction(old: IShownRow, row: IShownRow): IPoint
    {
        if (old.pos && row.pos)
            return { x: (row.pos.x - old.pos.x - old.vel.x) / this._pixel_km, y: (row.pos.y - old.pos.y - old.vel.y) / this._pixel_km };
        if (old.pos || row.pos) return { x: 0, y: 0 };
        const turn = Math.atan2(Math.sin(row.bearing - old.bearing), Math.cos(row.bearing - old.bearing));
        return { x: turn * this._ring_px, y: 0 };
    }

    private Learn(old: IShownRow, row: IShownRow): void
    {
        for (const field of PictureTelemetry.Learned)
            if (old[field] !== undefined && old[field] !== row[field]) this._count.Retractions++;
    }

    private Score(row: IShownRow, miss: number): void
    {
        const count = this._count;
        const error = Math.max(row.uncertainty, 1);
        count.Points++;
        count.Ratio += (miss / error) ** 2;
        count.LargestMiss = Math.max(count.LargestMiss, miss);
        if (miss > 3 * error) count.Misleading++;
    }
}
