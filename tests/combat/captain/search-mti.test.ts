import { expect, test, vi } from 'vitest';
import { AiCaptain, HUNTER_TUNING } from '../../../src/sim/ai/hunter';
import { SHIPS } from '../../../src/sim/blueprints';
import { SIM_DT } from '../../../src/sim/clock';
import { eCategory, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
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

function watch(seed: number, tracks: ReturnType<typeof contact>[], formed = true, exposure?: number,
    range = 60_000, dt = 1, escort = false)
{
    const { captain, ship, patrol } = fixture({ seed });
    // A silent wing has no search time. Raise the group alert to compare equal exposure.
    if (escort) captain.command({ kind: 'escort', leader: () => patrol[0], offset: { x: 0, y: 5 }, alert: () => true });
    else captain.command({ kind: 'patrol', route: patrol, leads: () => formed });
    applyOrder(ship, { kind: 'radar', on: true });
    applyOrder(ship, { kind: 'radarRange', km: range });
    const picture = bridgeFixture(ship);
    const frame = RadarControls.Frame_s(ship.sensors.radar);
    const changed: { at: number; on: boolean }[] = [];
    const step = HUNTER_TUNING.decide_s;
    const end = exposure === undefined ? 10 * frame : Math.ceil(frame / step) * step + exposure;
    for (let at = 0; at < end; at += step)
    {
        // Keep the supplied live observations fresh. Coasting records receive no more hits.
        picture.tracks = tracks.map(track => track.status !== eTrackStatus.Confirmed ? track : {
            ...track, lastUpdate: at, sourceSeen: Object.fromEntries(track.sources.map(source => [source, at])),
        });
        for (let i = 0; i < step / dt; i++)
        {
            for (const order of captain.orders(ship, dt))
            {
                if (order.kind === 'mti') changed.push({ at: at + i * dt, on: order.on });
                applyOrder(ship, order);
            }
        }
    }
    return { frame, changed };
}

test('unanswered bearings can prompt three unfiltered sweeps, with filtered scans in between', () =>
{
    const bearing = contact(17, { sources: [eTrackSource.Esm], pos: null });
    let opened = 0;
    let first = 0;
    for (let seed = 1; seed <= 24; seed++)
    {
        const { frame, changed } = watch(seed, [bearing], false);
        if (!changed.length) continue;
        opened++;
        if (changed[0].at < 2 * frame) first++;
        let last = 0;
        for (const [i, change] of changed.entries())
        {
            expect(change.on).toBe(i % 2 === 1);
            expect(change.at - last).toBeGreaterThanOrEqual(frame);
            if (change.on)
            {
                expect(change.at - last).toBeGreaterThanOrEqual(3 * frame);
                expect(change.at - last).toBeLessThan(3 * frame + HUNTER_TUNING.decide_s);
            }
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
    for (let seed = 1; seed <= 12; seed++)
    {
        const passiveFix = contact(18, { sources: [eTrackSource.Passive] });
        expect(watch(seed, [inert, contact(17, {}), passiveFix], false).changed).toHaveLength(0);
        const { changed } = watch(seed, [fading], false);
        // Re-reading the same extrapolation must not buy another chance.
        expect(changed.filter(change => !change.on).length).toBeLessThanOrEqual(1);
        if (changed.length) checked = true;
    }
    expect(checked).toBe(true);
});

test('a formation is less likely to open the filter than a detached hunter on the same gap', () =>
{
    const fading = contact(42, { status: eTrackStatus.Coasting, category: eCategory.Vessel });
    let formation = 0;
    let detached = 0;
    for (let seed = 1; seed <= 128; seed++)
    {
        const check = (formed: boolean, range = 60_000) => watch(seed, [fading], formed, 180, range).changed.length > 0;
        // One decision stream per captain independent of sweep rate.
        expect(check(false, 20_000)).toBe(check(false));
        if (check(true)) formation++;
        if (check(false)) detached++;
    }
    expect(formation).toBeGreaterThan(0);
    expect(formation).toBeLessThan(16);
    expect(detached).toBeGreaterThan(32);
    expect(detached).toBeLessThan(96);
});

test('the captain gets one chance on either simulation clock regardless of bearing count', () =>
{
    const tracks = [11, 12, 13, 14].map(n => contact(n, { sources: [eTrackSource.Esm], pos: null }));
    for (let seed = 1; seed <= 12; seed++)
    {
        const single = watch(seed, [tracks[0]], false);
        expect(watch(seed, tracks, false).changed).toEqual(single.changed);
        expect(watch(seed, tracks, false, undefined, 60_000, SIM_DT).changed).toEqual(single.changed);
        const wing = watch(seed, tracks, true, undefined, 60_000, 1, true);
        expect(wing.changed).toEqual(watch(seed, tracks, true).changed);
    }
});

test('a failed identification probe loses its persistence even when passive range keeps updating', () =>
{
    // Only the receiver verdict differs. Both captains see the same continuous unclassified fix.
    function firstProbe(seed: number, failed: boolean)
    {
        const { ship, captain, patrol } = fixture({ seed });
        captain.command({ kind: 'patrol', route: patrol, leads: () => true });
        const picture = bridgeFixture(ship);
        const step = HUNTER_TUNING.decide_s;
        const window = 3 * RadarControls.LockInterval_s(ship.sensors.radar);
        let aimed = 0;
        vi.spyOn(ship.units.avionics.fireControl, 'AcquisitionFailed', 'get')
            .mockImplementation(() => failed && aimed >= window);
        for (let at = 0; at < 1_200; at += step)
        {
            picture.tracks = [contact(17, { sources: [eTrackSource.Passive], lastUpdate: at })];
            for (const order of captain.orders(ship, step)) applyOrder(ship, order);
            if (ship.sensors.radar.lock !== null) aimed += step;
            else if (aimed) break;
            if (aimed >= 300) break;
        }
        return aimed;
    }

    let retained = 0;
    let abandoned = 0;
    for (let seed = 1; seed <= 24; seed++)
    {
        if (firstProbe(seed, false) >= 300) retained++;
        if (firstProbe(seed, true) < 300) abandoned++;
    }
    expect(retained).toBeGreaterThan(12);
    expect(abandoned).toBeGreaterThan(20);
});

test('a captain leaves a carrier that another radar drowns, and keeps a quiet one', () =>
{
    // A leader keeps the search on for his group.
    const { captain, ship, patrol } = fixture({ seed: 4 });
    captain.command({ kind: 'patrol', route: patrol, leads: () => true });
    applyOrder(ship, { kind: 'radar', on: true });
    bridgeFixture(ship);
    let background = 0;
    vi.spyOn(ship.units.avionics.radar, 'Background', 'get').mockImplementation(() => background);
    const changes = (seconds: number): number[] =>
    {
        const out: number[] = [];
        for (let t = 0; t < seconds; t++) for (const order of captain.orders(ship, 1))
        {
            if (order.kind === 'channel') out.push(order.channel);
            applyOrder(ship, order);
        }
        return out;
    };
    expect(changes(1_200)).toEqual([]);
    background = 5;
    const before = ship.sensors.radar.channel;
    const moved = changes(1_200);
    expect(moved.length).toBeGreaterThan(0);
    expect(moved[0]).not.toBe(before);
    for (const channel of moved) expect([0, 1, 2, 3]).toContain(channel);
});
