import { describe, expect, test, vi } from 'vitest';
import { bridgeFixture } from '../../fixtures/sensors';
import { contact, decisions, fixture, KESTREL_IFF } from '../../fixtures/hunter';
import { fightWill, HUNTER_TUNING } from '../../../src/sim/ai/hunter';
import { flightDeltaV, setFlightStep, stepFlightState } from '../../../src/sim/ship/flightState';
import { CRUISE_DISTANCE_km } from '../../../src/sim/flight/speedLimit';
import { applyOrder } from '../../../src/sim/ship/spaceShip';

const ENEMY = { x: 3_000, y: 0 };

/** A captain at the origin with `aboard` of its 16 torpedoes and an identified enemy at `at`. */
function captainWith(aboard: number, seed: number, at = ENEMY)
{
    const { ship, captain } = fixture({ seed, reaction_s: 0 });
    ship.Bay.Issue({ sarh: aboard });
    captain.command({ kind: 'patrol', route: [{ x: 0, y: 90_000 }] });
    bridgeFixture(ship).tracks = [contact(17, { pos: at, iff: KESTREL_IFF, bearing: Math.atan2(at.y, at.x) })];
    return { ship, captain };
}

describe('the torpedoes left decide whether a captain fights', () =>
{
    test('the will to fight is whole at a full load, fades below a quarter and is gone with the last torpedo', () =>
    {
        expect(fightWill(16, 16)).toBeCloseTo(1, 6);
        expect(fightWill(8, 16)).toBeCloseTo(0.98, 2);
        expect(fightWill(4, 16)).toBeCloseTo(0.63, 2);
        expect(fightWill(2, 16)).toBeCloseTo(0.22, 2);
        expect(fightWill(0, 16)).toBe(0);
        expect(fightWill(0, 0)).toBe(0);
    });

    test.each([[16, 1], [4, 0.63], [2, 0.22], [0, 0]])('with %i of 16 aboard a share of %f goes into contact', (aboard, share) =>
    {
        const runs = 200;
        let fights = 0;
        for (let seed = 1; seed <= runs; seed++)
        {
            const { ship, captain } = captainWith(aboard, seed);
            decisions(captain, ship, 1, true);
            if (captain.engaged) fights++;
        }
        if (share === 0 || share === 1) expect(fights / runs).toBe(share);
        else expect(Math.abs(fights / runs - share)).toBeLessThan(0.1);
    });

    test('an empty ship opens the range and never enters contact, however long the enemy stays', () =>
    {
        for (let seed = 1; seed <= 20; seed++)
        {
            const { ship, captain } = captainWith(0, seed);
            for (let i = 0; i < 60; i++)
            {
                decisions(captain, ship, 1, true);
                expect(captain.engaged).toBe(false);
                expect(ship.helm.route!.points.at(-1)!.x).toBeLessThan(0);
            }
        }
    });

    test('one decision holds for the whole encounter', () =>
    {
        for (let seed = 1; seed <= 40; seed++)
        {
            const { ship, captain } = captainWith(4, seed);
            // Weapons stay on cooldown, so the stock does not change under the decision.
            vi.spyOn(ship, 'Wcs', 'get').mockReturnValue(Object.freeze({ ...ship.Wcs, LastLaunch: Infinity }));
            decisions(captain, ship, 1, true);
            const fights = captain.engaged;
            for (let i = 0; i < 120; i++)
            {
                decisions(captain, ship, 1, true);
                expect(captain.engaged).toBe(fights);
            }
        }
    });

    // In cruise speeds of 4.2 km/s. From afar: one burn onto the tangent and one turn. From close by: straight out,
    // onto the tangent and onto its own course, 1 + √2 + √2. Trims may add a third.
    test.each([[-30_000, 0, 16], [-4_000, 500, 22]])('an empty ship from (%i, %i) goes round the enemy to its destination within %i km/s', (x, y, budget) =>
    {
        const { ship, captain } = captainWith(0, 3, { x: 0, y: 0 });
        const goal = { x: 60_000, y: 1_000 };
        captain.command({ kind: 'patrol', route: [goal], speed_kms: 4 });
        Object.assign(ship.helm.s.pos, { x, y });
        setFlightStep(ship.helm, 1);
        const start = flightDeltaV(ship.helm);
        let near = Infinity;
        let t = 0;
        for (; t < 60_000 && Math.hypot(ship.helm.s.pos.x - goal.x, ship.helm.s.pos.y - goal.y) > 3_000; t++)
        {
            for (const order of captain.orders(ship, 1)) applyOrder(ship, order, t, CRUISE_DISTANCE_km);
            stepFlightState(ship.helm, 1);
            near = Math.min(near, Math.hypot(ship.helm.s.pos.x, ship.helm.s.pos.y));
        }
        expect(t).toBeLessThan(60_000);
        expect(near).toBeGreaterThan(Math.min(0.85 * HUNTER_TUNING.fireRange_km, 0.95 * Math.hypot(x, y)));
        expect(start - flightDeltaV(ship.helm)).toBeLessThan(budget);
    });

    test('an empty wing keeps station on a leader under way instead of leaving alone', () =>
    {
        for (let seed = 1; seed <= 20; seed++)
        {
            const { ship, captain } = captainWith(0, seed);
            captain.command({ kind: 'escort', offset: { x: 0, y: 140 }, transit: 3,
                leader: () => ({ x: 0, y: 0, motion: { leader: 9, velocity: { x: 0, y: 3 } } }) });
            const orders = decisions(captain, ship, 30, true);
            expect(captain.engaged).toBe(false);
            expect(orders.some(order => order.kind === 'station')).toBe(true);
            expect(orders.some(order => order.kind === 'stop' || order.kind === 'goTo')).toBe(false);
        }
    });

    test('a captain who fires its last torpedo in contact breaks off within minutes', () =>
    {
        for (let seed = 1; seed <= 40; seed++)
        {
            const { ship, captain } = captainWith(16, seed);
            decisions(captain, ship, 1, true);
            expect(captain.engaged).toBe(true);
            ship.Bay.Issue({});
            decisions(captain, ship, 5 * HUNTER_TUNING.dwell_s / HUNTER_TUNING.decide_s, true);
            expect(captain.engaged).toBe(false);
        }
    });
});
