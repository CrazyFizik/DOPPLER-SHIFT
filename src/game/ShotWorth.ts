import { seekerChance } from '../sim/ai/weaponChoice';
import type { SpaceShip } from '../sim/ship/spaceShip';
import type { TrackView } from '../sim/ship/view';
import type { TorpedoType } from '../sim/weapons/catalog/TorpedoBlueprint';
import { eShotWorth } from './enums';

/**
 * How good a shot is, in one word. The number under it is the one that every captain weighs before firing: the
 * share of the warhead that this round is expected to put on this contact now (sim/ai/weaponChoice.ts).
 */
export class ShotWorth
{
    private constructor() {}

    /** The best of the rounds that can leave now, or `null` when none can. */
    public static Read(ship: SpaceShip, track: TrackView | undefined, loads: readonly (TorpedoType | null)[], fires: readonly boolean[]): eShotWorth | null
    {
        let best: number | null = null;
        if (!track) return null;
        for (const [tube, load] of loads.entries())
        {
            if (load && fires[tube]) best = Math.max(best ?? 0, seekerChance(load, track, ship));
        }
        return best === null ? null : ShotWorth.Word(best);
    }

    /** Thirds of the warhead. */
    public static Word(share: number): eShotWorth
    {
        return share >= 2 / 3 ? eShotWorth.Good : share >= 1 / 3 ? eShotWorth.Fair : eShotWorth.Poor;
    }
}
