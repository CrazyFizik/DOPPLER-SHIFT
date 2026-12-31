import { eStandardIdentity } from '../../../src/sim/sensors/enums';
import { describe, expect, test } from 'vitest';
import { contactIdentity } from '../../../src/game/contactIdentity';
import { advanceSectorFrame, createSectorRun } from '../../../src/game/sector';
import { SHIPS } from '../../../src/sim/blueprints';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';

describe('contact picture', () =>
{
    test('the sector bridge shows a fresh friendly reply, pennant and affiliation on the same tick', () =>
    {
        const run = createSectorRun(undefined, 7);
        const player = run.duel.player;
        applyOrder(player, { kind: 'radar', on: true });
        const seen = new Set<number>();
        for (let tick = 0; tick < 360; tick++)
        {
            advanceSectorFrame(run, 1);
            for (const track of shipView(player).tracks)
            {
                if (!track.iff || track.iff.side !== player.identity.side) continue;
                expect(track.identity).toBe(eStandardIdentity.Friend);
                expect(track.idSide).toBe(player.identity.side);
                expect(contactIdentity(track)).toMatchObject({
                    compact: track.iff.pennant,
                    full: `${track.iff.pennant} ${track.iff.name}`,
                    stale: false, conflict: false,
                });
                seen.add(track.number);
            }
        }
        expect(seen.size).toBeGreaterThan(0);
    });

    test('overlapping reply gates do not give a resolved enemy the identity of an adjacent ally', () =>
    {
        const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
        const enemy = createSpaceShip(2, { side: eSide.Red, hullNumber: 21, blueprint: SHIPS.sentinel }, new PlayerHelm());
        const ally = createSpaceShip(3, { side: eSide.Blue, hullNumber: 13 }, new PlayerHelm());
        enemy.helm.s.pos = { x: 2451, y: 0 };
        ally.helm.s.pos = { x: 2454, y: 0 };
        enemy.helm.s.heading = ally.helm.s.heading = 0;
        for (const ship of [observer, enemy, ally]) applyOrder(ship, { kind: 'transponder', on: false });
        applyOrder(observer, { kind: 'radar', on: true });
        applyOrder(observer, { kind: 'radarRange', km: 13_000 });
        enemy.ew.drfm.ghosts = [{ key: 1_020_000, range_km: 3.25, radial_kms: 0, bearing: 0 }];
        enemy.ew.drfm.until = 480;
        const encounter = createEncounter(7, [observer, enemy, ally]);
        const silentTicks = 120;
        let sawBearing = false;
        let separate = 0;
        for (let tick = 1; tick <= 2 * silentTicks; tick++)
        {
            if (tick === silentTicks + 1) applyOrder(ally, { kind: 'transponder', on: true });
            stepEncounter(encounter, 1);
            const picture = observer.sensors.contacts;
            const owner = picture.RecordByKey(ally.id);
            const opponent = picture.RecordByKey(enemy.id);
            // The ally has no resolved echo. A decoy on its line cannot supply a position.
            if (tick <= silentTicks && opponent?.pos && owner)
            {
                expect(owner.pos).toBeNull();
                sawBearing = true;
            }
            if (opponent?.pos && owner?.pos && opponent !== owner && owner.iff?.pennant === 'F13') separate++;
            for (const row of picture.BridgeRecords)
            {
                if (row === owner) continue;
                expect((row.iff ?? row.lastIff)?.pennant).not.toBe('F13');
            }
        }
        expect(sawBearing).toBe(true);
        expect(separate).toBeGreaterThan(0);
    });
});
