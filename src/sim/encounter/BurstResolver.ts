import type { HullState } from '../flight/hull';
import { wrapAngle, type Vec2 } from '../vec';
import type { FragmentWarhead } from '../weapons/torpedo/FragmentWarhead';
import type { RoundOutcome } from '../weapons/torpedo/Torpedo';
import { eRoundEnd } from '../weapons/enums';
import { positionAt } from '../weapons/physics/stepGeometry';

/** One physical burst, shared by damage resolution and the bridge's permitted visual effects. */
export interface TorpedoDetonation
{
    readonly id: number;
    readonly ownerId: number;
    readonly homing: number | null;
    readonly pos: Vec2;
    readonly time: number;
}

/** Referee-only damage recipients. A display flash carries no casualty information. */
export interface ResolvedDetonation extends TorpedoDetonation
{
    readonly affected: readonly number[];
}

export interface HullInterval
{
    readonly id: number;
    readonly start: Readonly<HullState>;
    readonly end: Readonly<HullState>;
    readonly destroyed: boolean;
}

export interface Exposure
{
    readonly id: number;
    readonly damage: number;
    readonly pose: HullState;
}

export interface FragmentField
{
    readonly poses: ReadonlyMap<number, HullState>;
    readonly exposed: readonly Exposure[];
}

/** Sample every hull at one instant before applying the first casualty. Allegiance is immaterial. */
export class BurstResolver
{
    private constructor() {}

    public static Trace(outcome: RoundOutcome, warhead: FragmentWarhead, hulls: readonly HullInterval[]): FragmentField
    {
        if (outcome.kind !== eRoundEnd.Burst) throw new Error('Only a burst produces a fragment field');
        const poses = new Map<number, HullState>();
        const exposed: Exposure[] = [];
        const at = outcome.fraction;
        for (const { id, start, end, destroyed } of hulls)
        {
            const pose = {
                ...end,
                pos: positionAt(start.pos, end.pos, at),
                vel: positionAt(start.vel, end.vel, at),
                heading: start.heading + wrapAngle(end.heading - start.heading) * at,
            };
            poses.set(id, pose);
            if (destroyed) continue;
            const damage = warhead.Exposure(outcome, pose);
            if (damage > 0) exposed.push({ id, damage, pose });
        }
        return { poses, exposed };
    }
}
