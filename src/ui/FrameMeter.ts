import { Dom } from './Dom';

/** Counts the frames of the page and writes their rate twice a second. */
export class FrameMeter
{
    private static readonly Window_ms = 500;

    private _since: number;
    private _frames = 0;

    public constructor(private readonly _badge: HTMLElement, now: number)
    {
        this._since = now;
    }

    /** Browsers can stop the frames of a hidden page. Such a gap is no slow frame. */
    public Restart(now: number): void
    {
        this._since = now;
        this._frames = 0;
    }

    public Tick(now: number): void
    {
        this._frames++;
        const elapsed = now - this._since;
        if (elapsed < FrameMeter.Window_ms) return;
        if (!this._badge.hidden)
        {
            const rate = Math.round(this._frames * 1000 / elapsed);
            Dom.Text(this._badge, `${rate} FPS`);
            Dom.Title(this._badge, `Render frame rate: ${rate} FPS (${(elapsed / this._frames).toFixed(1)} ms/frame)`);
            Dom.Attribute(this._badge, 'data-level', rate < 30 ? 'alarm' : rate < 50 ? 'warn' : 'ok');
        }
        this.Restart(now);
    }
}
