import { describe, expect, it } from 'vitest';
import { createCeresRun, createSectorRun, type SectorRun } from '../src/game/sector';
import { eStreamPurpose } from '../src/sim/enums';
import { streamFor } from '../src/sim/ship/encounter';

function damageRolls(run: SectorRun): number[]
{
    const { encounter, player } = run.duel;
    const draw = streamFor(encounter, player.id, eStreamPurpose.Damage);
    return [draw(), draw(), draw()];
}

describe.each([
    { name: 'Ceres', start: createCeresRun },
    { name: 'Alpha', start: createSectorRun },
])('$name encounter', ({ start }) =>
{
    it('keeps the sector seed in the encounter', () =>
    {
        const run = start(undefined, 42);
        expect(run.duel.encounter.seed).toBe(42);
    });

    it('replays damage rolls for the same seed and varies them between runs with different seeds', () =>
    {
        const rolls = damageRolls(start(undefined, 3));
        expect(damageRolls(start(undefined, 3))).toEqual(rolls);
        expect(damageRolls(start(undefined, 42))).not.toEqual(rolls);
    });
});
