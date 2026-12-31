import { setTube } from '../fixtures/bay';
import { expect, test } from 'vitest';
import { radarSelectionOrder, salvoOrder, tubeOrder, visibleSelection, weaponControls, type ContactSelection } from '../../src/game/contactSelection';
import { SHIPS } from '../../src/sim/blueprints';
import { eTrackStatus } from '../../src/sim/sensors/enums';
import { RadarControls } from '../../src/sim/sensors/units/RadarControls';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { eSide } from '../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView } from '../../src/sim/ship/view';
import { WEAPON_TUNING } from '../../src/sim/weapons/tuning';
import { navContactDetails } from '../../src/ui/navContactCard';
import { wpnContactDetails } from '../../src/ui/wpnContactCard';
import { duel, FOUR_TUBES, raiderTrack } from '../fixtures/weapons';

test('a crossing contact stays selected and ready through repeated fire-control updates at ×60', () =>
{
    const helm = new PlayerHelm();
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, helm);
    const other = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: SHIPS.swift }, new PlayerHelm());
    player.helm.s = { ...player.helm.s, pos: { x: 0, y: 0 }, vel: { x: 7.1, y: -4.44 }, heading: 0 };
    other.helm.s = { ...other.helm.s, pos: { x: 5200, y: 0 }, vel: { x: 0, y: 0 }, heading: 0 };
    for (const [i, ship] of [player, other].entries())
    {
        applyOrder(ship, { kind: 'channel', channel: i });
        applyOrder(ship, { kind: 'transponder', on: false });
        applyOrder(ship, { kind: 'radar', on: true });
    }
    applyOrder(player, { kind: 'fireControl', on: true });
    applyOrder(player, { kind: 'radarRange', km: 13000 });
    const encounter = createEncounter(10, [player, other]);
    let selected: ContactSelection = null;
    let assignedAt = 0;
    let readyAt = 0;
    const gaps: number[] = [];
    // One game second per displayed frame. Keep the initial selection even when the range goes away.
    for (let time = 1; time <= 240; time++)
    {
        stepEncounter(encounter, 1);
        const view = shipView(player, null, time);
        if (!selected)
        {
            const contact = view.tracks.find(row => row.status === eTrackStatus.Confirmed);
            if (!contact) continue;
            selected = visibleSelection(view, { kind: 'track', number: contact.number });
        }
        const order = radarSelectionOrder(view, selected);
        if (order)
        {
            if (order.track !== null) assignedAt ||= time;
            helm.push(order);
        }
        const controls = weaponControls(view, selected);
        if (controls.tubeFires[0]) readyAt ||= time;
        else if (readyAt) gaps.push(time);
    }
    expect(readyAt).toBeGreaterThan(0);
    // A small hull this far off takes the search a few turns.
    expect(assignedAt).toBeLessThan(90);
    // The first dwells shrink the ellipse of the search into the beam.
    expect(readyAt - assignedAt).toBeGreaterThanOrEqual(RadarControls.LockInterval_s(player.sensors.radar));
    expect(readyAt - assignedAt).toBeLessThanOrEqual(3 * RadarControls.LockInterval_s(player.sensors.radar));
    expect(gaps).toEqual([]);

    helm.push({ kind: 'fireControl', on: false });
    stepEncounter(encounter, 1);
    const off = shipView(player, null, 241);
    expect(off.lock).toBeNull();
    expect(weaponControls(off, selected)).toMatchObject({ tubeFires: [false, true], tubeNoChannel: [true, false] });
    expect(tubeOrder(off, selected, 0)).toBeNull();
    expect(salvoOrder(off, selected)?.ready).toEqual([false, true]);
});

function nearbyTracks(spacing = 10)
{
    const helm = new PlayerHelm();
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, helm);
    const small = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: SHIPS.swift }, new PlayerHelm());
    const large = createSpaceShip(3, { side: eSide.Red, hullNumber: 13, blueprint: SHIPS.trader }, new PlayerHelm());
    for (const [i, ship] of [player, small, large].entries())
    {
        ship.helm.s = { ...ship.helm.s, pos: { x: [0, 4205, 4205 + spacing][i], y: 0 }, vel: { x: 0, y: 0 }, heading: 0 };
        applyOrder(ship, { kind: 'channel', channel: i });
        applyOrder(ship, { kind: 'transponder', on: false });
        applyOrder(ship, { kind: 'radar', on: true });
    }
    applyOrder(player, { kind: 'fireControl', on: true });
    applyOrder(player, { kind: 'radarRange', km: 13000 });
    const encounter = createEncounter(1, [player, small, large]);
    const advance = (seconds: number) =>
    {
        for (let i = 0; i < seconds; i++) stepEncounter(encounter, 1);
    };
    advance(100);
    const target = player.sensors.contacts.RecordByKey(small.id)!;
    const neighbour = player.sensors.contacts.RecordByKey(large.id)!;
    return { helm, player, small, large, encounter, advance, target, neighbour };
}

test('an explicit new selection cannot redirect an existing salvo or an earlier round', () =>
{
    const { helm, player, encounter, advance, target, neighbour } = nearbyTracks(200);
    const selected = visibleSelection(shipView(player), { kind: 'track', number: target.number });
    helm.push(radarSelectionOrder(shipView(player), selected)!);
    advance(3 * RadarControls.LockInterval_s(player.sensors.radar));
    helm.push(salvoOrder(shipView(player), selected)!);
    advance(1);
    expect(player.Wcs.Salvo?.pending).toEqual([1]);
    helm.push({ kind: 'lock', track: neighbour.number });
    advance(WEAPON_TUNING.tubes.salvoInterval_s);
    expect(shipView(player).lock).toBe(neighbour.number);
    expect(encounter.torpedoes.map(round => round.trackNumber)).toEqual([target.number, target.number]);
});

test('a mixed salvo includes ARM on a radar-only contact even when both passive sets are offline', () =>
{
    const { player, raider, encounter, order } = duel(4000, FOUR_TUBES, SHIPS.burevestnik);
    player.units.avionics.esm.SetSwitchedOff(true);
    player.units.avionics.irst.SetSwitchedOff(true);
    order({ kind: 'radar', on: true });
    order({ kind: 'fireControl', on: true });
    order({ kind: 'radarRange', km: 13_000 });
    for (let time = 0; time < 120; time++) stepEncounter(encounter, 1);
    const track = raiderTrack(player, raider);
    order({ kind: 'lock', track });
    // The first dwell can miss a noisy search estimate. Wait for actual support.
    for (let time = 0; time < 6 * RadarControls.LockInterval_s(player.sensors.radar) && !shipView(player).radar.fireControlReady; time++)
        stepEncounter(encounter, 1);
    expect(shipView(player).radar.fireControlReady).toBe(true);
    const selected = { kind: 'track', number: track } as const;
    const view = shipView(player);
    expect(view.tracks.find(row => row.number === track)).toMatchObject({ activeInfrared: false, activeEmitters: [] });
    expect(weaponControls(view, selected)).toMatchObject({ readyForTarget: 2, tubeFires: [true, true] });
    expect(tubeOrder(view, selected, 1)).toMatchObject({ track, tube: 1 });
    const group = salvoOrder(shipView(player), selected);
    expect(group?.ready).toEqual([true, true]);
    order(group!);
    stepEncounter(encounter, 1);
    expect(weaponControls(shipView(player), selected).state).toBe('SALVO ACTIVE');
    for (let time = 0; time < WEAPON_TUNING.tubes.salvoInterval_s; time++) stepEncounter(encounter, 1);
    expect(player.Wcs.TotalLaunches).toBe(2);
    expect(player.Wcs.Salvo).toBeNull();
    expect(encounter.torpedoes.find(round => round.type === 'arm'))
        .toMatchObject({ trackNumber: track, seekerOn: true, launchNumber: 2 });
    expect(weaponControls(shipView(player), selected).state).toBe('LOADING');
});

test('a group action cannot pick up a key which finishes loading after the click', () =>
{
    const { player, raider, encounter, order } = duel();
    order({ kind: 'radar', on: true });
    order({ kind: 'fireControl', on: true });
    order({ kind: 'radarRange', km: 13_000 });
    for (let time = 0; time < 120; time++) stepEncounter(encounter, 1);
    const track = raiderTrack(player, raider);
    order({ kind: 'lock', track });
    for (let time = 0; time < 3 * RadarControls.LockInterval_s(player.sensors.radar); time++) stepEncounter(encounter, 1);
    const now = encounter.tick;
    setTube(player, 1, { readyAt: now + 3 });
    setTube(player, 3, { readyAt: now + 5 });
    const selected = { kind: 'track', number: track } as const;
    expect(weaponControls(shipView(player), selected).tubeFires).toEqual([true, false, true, false]);
    const group = salvoOrder(shipView(player), selected)!;
    // One position changes between rendering and order acceptance. Another changes while waiting.
    setTube(player, 3, { readyAt: now });
    order(group);
    stepEncounter(encounter, 1);
    expect(player.Wcs.TotalLaunches).toBe(1);
    expect(shipView(player).weapons.salvo).toBe(true);
    expect(salvoOrder(shipView(player), selected)).toBeNull();
    for (let i = 0; i < WEAPON_TUNING.tubes.salvoInterval_s; i++) stepEncounter(encounter, 1);
    expect(player.Bay.Tubes[1].readyAt).toBe(now + 3);
    expect(player.Bay.Tubes[2].readyAt).toBeGreaterThan(now + WEAPON_TUNING.tubes.salvoInterval_s);
    expect(weaponControls(shipView(player), selected).tubeFires).toEqual([false, true, false, true]);
    expect(shipView(player).weapons.salvo).toBe(false);
    for (let i = 0; i < 2 * WEAPON_TUNING.tubes.salvoInterval_s; i++) stepEncounter(encounter, 1);
    expect(player.Wcs.TotalLaunches).toBe(2);
});

test('a direct order consuming the only compatible load cannot leave an empty salvo active', () =>
{
    const { player, raider, encounter, order } = duel(4000, FOUR_TUBES, SHIPS.burevestnik);
    order({ kind: 'radar', on: true });
    order({ kind: 'radarRange', km: 13_000 });
    for (let time = 0; time < 120; time++) stepEncounter(encounter, 1);
    const track = raiderTrack(player, raider);
    const selected = { kind: 'track', number: track } as const;
    expect(weaponControls(shipView(player), selected).tubeFires).toEqual([false, true]);
    order({ kind: 'launch', track, tube: 1 });
    order({ kind: 'salvo', track });
    stepEncounter(encounter, 1);
    expect(player.Wcs.TotalLaunches).toBe(1);
    expect(player.Wcs.Salvo).toBeNull();
    expect(weaponControls(shipView(player), selected).state).toBe('LOADING');
});

test('the own card does not label a live bearing lost just because it has no range', () =>
{
    const { player, raider, encounter, order } = duel(6000, FOUR_TUBES, SHIPS.burevestnik);
    applyOrder(raider, { kind: 'transponder', on: false });
    applyOrder(raider, { kind: 'radar', on: true });
    order({ kind: 'radarRange', km: 13_000 });
    for (let time = 0; time < 120; time++) stepEncounter(encounter, 1);
    const track = raiderTrack(player, raider);
    expect(player.sensors.contacts.RecordByNumber(track)?.pos).toBeNull();
    order({ kind: 'launch', track, tube: 1 });
    stepEncounter(encounter, 1);
    const view = shipView(player, null, 121, encounter.environment);
    expect(view.torpedoes[0]).toMatchObject({ type: 'arm', targetTrack: track, trackAvailable: true });
    const selected = { kind: 'ownTorpedo', number: 1 } as const;
    const label = 'T' + String(track).padStart(2, '0');
    expect(navContactDetails(view, selected)?.fields.find(f => f.label === 'TARGET')?.value).toBe(label);
    expect(wpnContactDetails(view, selected)?.fields.find(f => f.label === 'TGT')?.value).toBe(label);
});
