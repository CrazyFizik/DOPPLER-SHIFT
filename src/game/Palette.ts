import palettes from '../../data/palettes.json';

export type PaletteId = keyof typeof palettes;
export type InkName = keyof typeof palettes.green.colors;

/**
 * The sixteen colours of the bridge: seven steps of the phosphor and nine signals. Plots read them while
 * they draw. The style sheets read CSS variables of the same names (ui/displaySettings.ts). A bridge
 * colour comes from here and from nowhere else.
 */
export class Palette
{
    public static readonly Ids = Object.keys(palettes) as PaletteId[];
    private static _id: PaletteId = 'green';

    public static get Id(): PaletteId { return Palette._id; }
    public static get Inks(): Readonly<Record<InkName, string>> { return palettes[Palette._id].colors; }

    /** The glass, the ground of a column, hairlines and the edge of a key. */
    public static get Ground(): string { return Palette.Inks.ground; }
    public static get Panel(): string { return Palette.Inks.panel; }
    public static get Line(): string { return Palette.Inks.line; }
    public static get Edge(): string { return Palette.Inks.edge; }

    /** Labels, running text, values. */
    public static get Dim(): string { return Palette.Inks.dim; }
    public static get Text(): string { return Palette.Inks.text; }
    public static get Bright(): string { return Palette.Inks.bright; }

    /** A radar return. */
    public static get Echo(): string { return Palette.Inks.echo; }
    /** Neutral, and a flash. */
    public static get White(): string { return Palette.Inks.white; }
    /** Unknown. */
    public static get Grey(): string { return Palette.Inks.grey; }
    /** Threat and failure. */
    public static get Red(): string { return Palette.Inks.red; }
    /** Attention: a lock on us, our rounds, a draft, a busy key. */
    public static get Amber(): string { return Palette.Inks.amber; }
    /** Ours. */
    public static get Blue(): string { return Palette.Inks.blue; }
    /** An infrared bearing. */
    public static get Violet(): string { return Palette.Inks.violet; }
    /** A radio bearing and the spectrum. */
    public static get Magenta(): string { return Palette.Inks.magenta; }
    /** The order: zone, route, task. */
    public static get Teal(): string { return Palette.Inks.teal; }

    public static NameOf(id: PaletteId): string
    {
        return palettes[id].name;
    }

    public static Select(id: PaletteId): void
    {
        Palette._id = id;
    }

    /** The same colour, let through: 0 clear, 1 solid. */
    public static Fade(color: string, opacity: number): string
    {
        return color + Math.round(255 * Math.min(1, Math.max(0, opacity))).toString(16).padStart(2, '0');
    }
}
