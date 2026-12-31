import type { eSide } from '../../ship/enums';
import type { Vec2 } from '../../vec';
import type { eCategory } from '../enums';

/** A published installation. Its chart location stays independent of any simulated movement. */
export interface IChartEntry
{
    readonly category: eCategory.Beacon | eCategory.JammerBuoy;
    readonly pos: Readonly<Vec2>;
    readonly side?: eSide;
}

/** Copy the public chart into a bridge snapshot without exposing a simulation object or a live owner. */
export class ChartedIdentity
{
    private constructor() {}

    public static Entries(objects: readonly { readonly chart?: IChartEntry }[]): readonly IChartEntry[]
    {
        const entries: IChartEntry[] = [];
        for (const { chart } of objects)
        {
            if (!chart) continue;
            const { category, pos, side } = chart;
            entries.push({ category, pos: { x: pos.x, y: pos.y }, side });
        }
        return entries;
    }
}
