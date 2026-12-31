import { expect, test } from 'vitest';
import { shipView } from '../../src/sim/ship/view';
import { duel } from '../fixtures/sensors';
import { eObjectKind } from '../../src/sim/sensors/enums';

test('each accepted CHAFF command costs one pack and an empty dispenser releases nothing', () =>
{
    const { encounter, player } = duel();
    const { packs, interval_s, charges } = player.blueprint.cmee;
    expect(shipView(player).cmee.packs).toBe(packs);
    for (let i = 0; i <= packs; ++i)
    {
        player.ApplyOrder({ kind: 'chaff' });
        for (let s = 0; s < interval_s * (charges + 1); ++s)
            player.Cmee.Advance(encounter.environment, player.helm.s, s, 1, () => 0.5);
    }
    expect(shipView(player).cmee).toMatchObject({ packs: 0, busy: false });
    const objects = encounter.environment.objects;
    expect(objects.filter(o => o.kind === eObjectKind.Chaff)).toHaveLength(packs * charges);
    expect(objects.filter(o => o.kind === eObjectKind.Flare)).toHaveLength(packs * charges);
    expect(new Set(objects.map(o => o.id)).size).toBe(2 * packs * charges);
    player.Cmee.Supply(1);
    expect(player.Cmee.Packs).toBe(1);
    player.Cmee.Supply(packs);
    expect(player.Cmee.Packs).toBe(packs);
});
