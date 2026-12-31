/** The one face of the bridge, for text on a plot. The style sheets name the same family (style.css). */
export class Typeface
{
    private static readonly Family = "'Cascadia Mono', Consolas, 'Courier New', monospace";

    public static Of(size_px: number, bold = false): string
    {
        return (bold ? '700 ' : '') + size_px + 'px ' + Typeface.Family;
    }
}
