import { expect, test } from 'vitest';
import { AiCaptain, HUNTER_TUNING } from '../../../src/sim/ai/hunter';
import { SHIPS } from '../../../src/sim/blueprints';
import { eCategory, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { radarFrame } from '../../../src/sim/sensors/radar';
import { eSide } from '../../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { contact, fixture, onWatchDuel } from '../../fixtures/hunter';
import { bridgeFixture } from '../../fixtures/sensors';

test('captains preset search MTI on capable sets without transmitting or changing the player preset', () =>
{
    const { player, raider } = onWatchDuel();
    expect(player.sensors.radar.mti).toBe(false);
    expect(raider.sensors.radar.mti).toBe(true);
    expect(raider.sensors.radar.on).toBe(false);
    expect(raider.sensors.radar.fireControlOn).toBe(false);
    const swift = createSpaceShip(3, { side: eSide.Red, hullNumber: 73, blueprint: SHIPS.swift }, new AiCaptain([], 0, 1));
    expect(swift.sensors.radar.mti).toBe(false);
    const manual = createSpaceShip(4, { side: eSide.Red, hullNumber: 74, blueprint: SHIPS.herald }, new PlayerHelm());
    expect(manual.sensors.radar.mti).toBe(false);
});

function watch(seed: number, tracks: ReturnType<typeof contact>[])
{
    const { captain, ship, patrol } = fixture({ seed });
    captain.command({ kind: 'patrol', route: patrol, leads: () => true });
    const picture = bridgeFixture(ship);
    const frame = radarFrame(ship.sensors.radar);
    const changed: { at: number; on: boolean }[] = [];
    const step = HUNTER_TUNING.decide_s;
    for (let at = 0; at < 10 * frame; at += step)
    {
        // Keep the supplied live observations fresh. Coasting records receive no more hits.
        picture.tracks = tracks.map(track => track.status !== eTrackStatus.Confirmed ? track : {
            ...track, lastUpdate: at, sourceSeen: Object.fromEntries(track.sources.map(source => [source, at])),
        });
        for (const order of captain.orders(ship, step))
        {
            if (order.kind === 'mti') changed.push({ at, on: order.on });
            applyOrder(ship, order);
        }
    }
    return { frame, changed };
}

test('unanswered bearings can prompt a whole unfiltered sweep, with filtered scans in between', () =>
{
    const bearing = contact(17, { sources: [eTrackSource.Esm], pos: null });
    let opened = 0;
    let first = 0;
    for (let seed = 1; seed <= 24; seed++)
    {
        const { frame, changed } = watch(seed, [bearing]);
        if (!changed.length) continue;
        opened++;
        if (changed[0].at < 2 * frame) first++;
        let last = 0;
        for (const [i, change] of changed.entries())
        {
            expect(change.on).toBe(i % 2 === 1);
            expect(change.at - last).toBeGreaterThanOrEqual(frame);
            if (change.on) expect(change.at - last).toBeLessThan(frame + HUNTER_TUNING.decide_s);
            last = change.at;
        }
    }
    expect(opened).toBeGreaterThan(12);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(16);
});

test('a fading potential vessel merits a check, held contacts and known clutter do not', () =>
{
    const fading = contact(42, { status: eTrackStatus.Coasting, category: eCategory.Vessel });
    const inert = contact(43, { status: eTrackStatus.Coasting, category: eCategory.Rock, categorySure: true, inert: true });
    let checked = false;
    for (let seed = 1; seed <= 6; seed++)
    {
        expect(watch(seed, [inert, contact(17, {})]).changed).toHaveLength(0);
        if (watch(seed, [fading]).changed.length) checked = true;
    }
    expect(checked).toBe(true);
});
