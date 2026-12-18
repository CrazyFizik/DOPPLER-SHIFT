import { describe, expect, test } from 'vitest';
import { contactIdentity } from '../../../src/game/contactIdentity';
import { advanceSectorFrame, createSectorRun } from '../../../src/game/sector';
import { SHIPS } from '../../../src/sim/blueprints';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide, eStandardIdentity } from '../../../src/sim/ship/enums';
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
        for (let tick = 0; tick < 60; tick++)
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

    test('a shared row keeps the signed name only while it holds its sender, including the split tick', () =>
    {
        const run = createSectorRun(undefined, 1958);
        const player = run.duel.player;
        const leader = run.duel.encounter.ships.find(ship => ship.identity.pennant === 'F13')!;
        run.imperial.sail(run.imperial.groupOf(leader.id)!, [{ ...leader.helm.s.pos }, { x: -675, y: 200 }], 0.2);
        applyOrder(player, { kind: 'radar', on: true });
        applyOrder(player, { kind: 'radarRange', km: 5_000 });
        const picture = player.sensors.contacts;
        advanceSectorFrame(run, 1);
        const group = picture.RecordByKey(leader.id)!;
        expect(group.nContacts).toBe(2);
        expect(group.pos).toBeNull();
        expect(group.iff).toBeFalsy();
        let split = false;
        for (let tick = 2; tick <= 150; tick++)
        {
            advanceSectorFrame(run, 1);
            const owner = picture.RecordByKey(leader.id)!;
            const signed = picture.BridgeRecords.filter(r => (r.iff ?? r.lastIff)?.pennant === 'F13');
            expect(signed.map(r => r.reference)).toEqual([owner.reference]);
            if (owner.reference === group.reference) continue;
            split = true;
            expect(picture.RecordByNumber(group.number)).toBeUndefined();
            expect(owner.nContacts).toBe(1);
        }
        expect(split).toBe(true);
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
        let separate = 0;
        for (let tick = 1; tick <= 240; tick++)
        {
            stepEncounter(encounter, 1);
            const picture = observer.sensors.contacts;
            const owner = picture.RecordByKey(ally.id);
            const opponent = picture.RecordByKey(enemy.id);
            if (opponent?.pos && owner?.pos && opponent !== owner) separate++;
            for (const row of picture.BridgeRecords)
            {
                if (row === owner) continue;
                expect((row.iff ?? row.lastIff)?.pennant).not.toBe('F13');
            }
        }
        expect(separate).toBeGreaterThan(0);
    });
});
