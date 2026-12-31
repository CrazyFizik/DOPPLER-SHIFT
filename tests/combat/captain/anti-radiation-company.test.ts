import { describe, expect, test } from 'vitest';
import { bridgeFixture } from '../../fixtures/sensors';
import { contact, decisions, fixture, KESTREL_IFF } from '../../fixtures/hunter';
import { FleetCommand } from '../../../src/sim/ai/fleetCommand';
import { antiRadiationChance, AiCaptain } from '../../../src/sim/ai/hunter';
import { eGroupRole } from '../../../src/sim/ai/enums';
import { eEmitterKind, eTrackSource } from '../../../src/sim/sensors/enums';
import { SHIPS } from '../../../src/sim/blueprints';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip } from '../../../src/sim/ship/spaceShip';

const DEGREE = Math.PI / 180;

/** A captain with anti-radiation rounds only and an identified enemy radar heard on one bearing. */
function listener(seed: number, company: () => number)
{
    const { ship, captain, patrol } = fixture({ seed, reaction_s: 0 });
    ship.Bay.Issue({ arm: 6 });
    captain.command({ kind: 'patrol', route: patrol, company });
    const target = contact(9, { pos: null, sources: [eTrackSource.Esm], emitter: eEmitterKind.Radar, errCross: 0.2 * DEGREE, iff: KESTREL_IFF });
    bridgeFixture(ship).tracks = [target];
    /** Whether the captain fires within `count` decisions. The transmitter stays on the air. */
    const fires = (count: number, from = 0) =>
    {
        for (let i = 0; i < count; i++)
        {
            target.emitterSeen = { [eEmitterKind.Radar]: (from + i) * 5 };
            if (decisions(captain, ship, 1).some(order => order.kind === 'launch')) return true;
        }
        return false;
    };
    return { fires };
}

describe('an anti-radiation round is a risk to the ships in company', () =>
{
    test('the chance falls with the square of the ships sailing together', () =>
    {
        expect([1, 2, 3, 4].map(ships => antiRadiationChance(1, ships))).toEqual([1, 1 / 4, 1 / 9, 1 / 16]);
        expect(antiRadiationChance(0.68, 2)).toBeCloseTo(0.17, 6);
    });

    test.each([1, 2, 3])('of the captains in a company of %i one in its square fires, however long they wait', ships =>
    {
        const runs = 300;
        let early = 0;
        let late = 0;
        for (let seed = 1; seed <= runs; seed++)
        {
            const { fires } = listener(seed, () => ships);
            const soon = fires(10);
            if (soon) early++;
            if (soon || fires(60, 10)) late++;
        }
        expect(Math.abs(late / runs - 1 / ships ** 2)).toBeLessThan(0.06);
        expect(late).toBe(early);
    });

    test('a captain who has lost the company fires like a lone one', () =>
    {
        let ships = 3;
        const seed = Array.from({ length: 50 }, (_, i) => i + 1).find(n => !listener(n, () => 3).fires(20))!;
        const { fires } = listener(seed, () => ships);
        expect(fires(20)).toBe(false);
        ships = 1;
        expect(fires(20, 20)).toBe(true);
    });

    test('every captain of a group counts the ships left and the one they guard', () =>
    {
        const ship = (id: number) => createSpaceShip(id, { side: eSide.Red, hullNumber: id, blueprint: SHIPS.sentinel }, new AiCaptain([], 0, id));
        const members = [ship(1), ship(2), ship(3)];
        const heard = new Map<number, () => number>();
        for (const member of members)
        {
            const captain = member.controller as AiCaptain;
            const command = captain.command.bind(captain);
            captain.command = order => { if (order.company) heard.set(member.id, order.company); command(order); };
        }
        const fleet = new FleetCommand(eSide.Red, { x: 0, y: 0 }, () => 0.5);
        const group = fleet.form(members, eGroupRole.Patrol, { kind: 'patrol', route: [{ x: 1, y: 0 }] });
        expect([...heard.values()].map(count => count())).toEqual([3, 3, 3]);
        fleet.forget(2);
        expect([...heard.values()].map(count => count())).toEqual([2, 2, 2]);
        group.guarded = 9;
        expect(heard.get(1)!()).toBe(3);
    });
});
