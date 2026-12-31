import '../../fixtures/coldShips';
import { expect, test } from 'vitest';
import { contact, decisions, fixture, KESTREL_IFF } from '../../fixtures/hunter';
import { bridgeFixture, preparedSolution } from '../../fixtures/sensors';
import { placedRound } from '../../fixtures/weapons';
import { createEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder } from '../../../src/sim/ship/spaceShip';
import { RoundReadout } from '../../../src/sim/weapons/reports/RoundReadout';

function engagement(seed: number)
{
    const { captain, ship } = fixture({ reaction_s: 0, seed });
    const first = contact(17, { reference: 117, pos: { x: 6000, y: 0 }, iff: KESTREL_IFF });
    const second = contact(18, { reference: 118, pos: { x: 2000, y: 0 }, iff: { ...KESTREL_IFF, pennant: 'F12' } });
    const picture = bridgeFixture(ship);
    picture.tracks = [first, second];
    preparedSolution(ship);
    const encounter = createEncounter(seed, [ship]);
    const dependent = (serial: number, type: 'sarh' | 'dual', trackNumber = first.number) =>
        RoundReadout.Capture(placedRound(encounter, ship.id, { x: 1000, y: 0 }, 5,
            { launchNumber: serial, type, trackNumber, seekerOn: true }));
    const decide = () => decisions(captain, ship, 1, true);
    ship.rwr.seeker = true;
    return { ship, picture, first, second, dependent, decide };
}

test('two live SARH rounds bind the captain to one lifetime until the last ends', () =>
{
    for (const seed of [1, 2, 9, 42])
    {
        const { ship, dependent, decide } = engagement(seed);
        const a = dependent(1, 'sarh');
        const b = dependent(2, 'sarh');
        const other = dependent(3, 'dual', 18);
        for (const rounds of [[other, a, b], [other, b]])
        {
            ship.PublishTelemetry(rounds);
            for (let n = 0; n < 6; n++)
            {
                const orders = decide();
                expect(orders).not.toContainEqual({ kind: 'fireControl', on: false });
                expect(ship.Cms.FireControl.Designated).toBe(117);
                expect(ship.Cms.DesignatedTrack).toBe(17);
                for (const order of orders)
                    if (order.kind === 'launch') expect(order).toMatchObject({ track: 17, reference: 117 });
            }
        }
    }
});

test('a broken hold can be reacquired only with power, position and the same lifetime', () =>
{
    const { ship, first, second, picture, dependent, decide } = engagement(2);
    ship.PublishTelemetry([dependent(1, 'sarh')]);
    decide();
    expect(ship.Cms.FireControl.Designated).toBe(117);
    ship.Cms.FireControl.SetSwitchedOff(true);
    expect(decide().some(o => o.kind === 'lock' || o.kind === 'launch')).toBe(false);
    ship.Cms.FireControl.SetSwitchedOff(false);
    applyOrder(ship, { kind: 'lock', track: null });
    picture.tracks = [second, { ...first, reference: 119 }];
    expect(decide().some(o => o.kind === 'lock' || o.kind === 'launch')).toBe(false);
    picture.tracks = [second, contact(17, { reference: 117, pos: null })];
    expect(decide().some(o => o.kind === 'lock' || o.kind === 'launch')).toBe(false);
    picture.tracks = [second, first];
    expect(decide()).toContainEqual({ kind: 'lock', track: 17, reference: 117 });
    expect(ship.Cms.FireControl.Designated).toBe(117);
    // Player commands go straight to the ship and may still transfer the beam.
    applyOrder(ship, { kind: 'lock', track: 18, reference: 118 });
    expect(ship.Cms.DesignatedTrack).toBe(18);
    decide();
    expect(ship.Cms.DesignatedTrack).toBe(17);
});

test.each(['single', 'salvo'])('a pending SARH %s cannot lose the beam to a second target', kind =>
{
    const { ship, decide } = engagement(9);
    applyOrder(ship, { kind: 'fireControl', on: true });
    applyOrder(ship, { kind: 'lock', track: 17, reference: 117 });
    applyOrder(ship, kind === 'single' ? { kind: 'launch', track: 17, reference: 117, tube: 0 }
        : { kind: 'salvo', track: 17, reference: 117 });
    expect(ship.Wcs.Launches.length > 0 || ship.Wcs.Salvo !== null).toBe(true);
    for (let n = 0; n < 10; n++)
    {
        decide();
        expect(ship.Cms.FireControl.Designated).toBe(117);
    }
});

test('DUAL support is a weighted choice even after the last dependent round ends', () =>
{
    const outcomes = new Set<number | null>();
    for (let seed = 1; seed <= 20; seed++)
    {
        const { ship, dependent, decide } = engagement(seed);
        ship.Bay.Issue({ dual: 4 });
        const dual = dependent(1, 'dual');
        ship.PublishTelemetry([dual, dependent(2, 'sarh')]);
        decide();
        expect(ship.Cms.DesignatedTrack).toBe(17);
        ship.PublishTelemetry([dual]);
        for (let n = 0; n < 5; n++)
        {
            decide();
            outcomes.add(ship.Cms.DesignatedTrack);
        }
    }
    expect(outcomes).toEqual(new Set([17, 18, null]));
});
