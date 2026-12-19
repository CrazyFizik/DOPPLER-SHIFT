import { expect, test } from 'vitest';
import { pickContact, radarSelectionOrder, salvoOrder, selectionAfterStep, tubeOrder, visibleSelection, weaponControls, type ContactSelection } from '../../src/game/contactSelection';
import { SHIPS } from '../../src/sim/blueprints';
import { eCategory, eTrackStatus } from '../../src/sim/sensors/enums';
import { lockInterval } from '../../src/sim/sensors/radar';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { eSide } from '../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView } from '../../src/sim/ship/view';
import { WEAPON_TUNING } from '../../src/sim/weapons/tuning';
import { contactRows } from '../../src/ui/hud';
import { navContactDetails } from '../../src/ui/navContactCard';
import { wpnContactDetails } from '../../src/ui/wpnContactCard';
import { duel, FOUR_TUBES, raiderTrack } from '../fixtures/weapons';

test('a crossing contact stays selected and ready through repeated fire-control updates at ×60', () =>
{
    const helm = new PlayerHelm();
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, helm);
    const other = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: SHIPS.swift }, new PlayerHelm());
    player.helm.s = { ...player.helm.s, pos: { x: 0, y: 0 }, vel: { x: 7.1, y: -4.44 }, heading: 0 };
    other.helm.s = { ...other.helm.s, pos: { x: 6000, y: 0 }, vel: { x: 0, y: 0 }, heading: 0 };
    for (const ship of [player, other])
    {
        applyOrder(ship, { kind: 'transponder', on: false });
        applyOrder(ship, { kind: 'radar', on: true });
    }
    applyOrder(player, { kind: 'fireControl', on: true });
    applyOrder(player, { kind: 'radarRange', km: 13000 });
    const encounter = createEncounter(9, [player, other]);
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
    expect(assignedAt).toBeLessThan(60);
    expect(readyAt - assignedAt).toBe(3 * lockInterval(player.sensors.radar));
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

test('one shared plot borrows the selected number, then the stronger echo keeps the selection and the round', () =>
{
    const { helm, player, small, large, encounter, advance, target, neighbour } = nearbyTracks(200);
    const view = () => shipView(player);
    let selected = visibleSelection(view(), { kind: 'track', number: target.number });
    helm.push(radarSelectionOrder(view(), selected)!);
    advance(3 * lockInterval(player.sensors.radar));
    const follow = (seconds: number) =>
    {
        for (let i = 0; i < seconds; i++)
        {
            advance(1);
            const frame = view();
            selected = selectionAfterStep(frame, selected);
            expect(selected?.number).toBe(frame.lock);
            expect(radarSelectionOrder(frame, selected)).toBeNull();
            expect(weaponControls(frame, selected).tubeFires[0]).toBe(true);
        }
    };
    follow(20);
    expect(view().lock).toBe(target.number);
    expect(view().tracks).toHaveLength(2);
    large.helm.s.pos.x = small.helm.s.pos.x + 0.05;
    follow(70);
    const merged = view();
    expect(merged.tracks).toHaveLength(1);
    const [shared] = merged.tracks;
    expect(shared.number).toBe(target.number);
    expect(shared.reference).not.toBe(target.reference);
    expect(selected?.reference).toBe(shared.reference);
    expect(pickContact(merged, shared.pos!, 1)).toEqual({ kind: 'track', number: shared.number });
    for (const station of ['navigation', 'weapon'] as const)
    {
        const rows = contactRows(merged, station);
        expect(rows).toHaveLength(1);
        expect(rows[0].selection.number).toBe(shared.number);
    }
    expect(player.sensors.radar.illuminated).toBe(large.id);
    helm.push(tubeOrder(merged, selected, 0)!);
    advance(1);
    expect(encounter.torpedoes[0].trackNumber).toBe(shared.number);
    small.helm.s.pos.y = 300;
    advance(30);
    const split = view();
    selected = selectionAfterStep(split, selected);
    expect(split.tracks).toHaveLength(2);
    expect(split.lock).toBe(neighbour.number);
    expect(selected).toMatchObject({ number: neighbour.number, reference: neighbour.reference });
    expect(encounter.torpedoes[0].trackNumber).toBe(neighbour.number);
    expect(player.sensors.radar.illuminated).toBe(large.id);
});

test('an explicit new selection cannot redirect an existing salvo or an earlier round', () =>
{
    const { helm, player, encounter, advance, target, neighbour } = nearbyTracks(200);
    const selected = visibleSelection(shipView(player), { kind: 'track', number: target.number });
    helm.push(radarSelectionOrder(shipView(player), selected)!);
    advance(3 * lockInterval(player.sensors.radar));
    helm.push(salvoOrder(shipView(player), selected)!);
    advance(1);
    expect(player.weapons.salvo?.pending).toEqual([1]);
    helm.push({ kind: 'lock', track: neighbour.number });
    advance(WEAPON_TUNING.tubes.salvoInterval_s);
    expect(shipView(player).lock).toBe(neighbour.number);
    expect(encounter.torpedoes.map(round => round.trackNumber)).toEqual([target.number, target.number]);
});

test.each([374, 4205])('a chaff return can take the lock at %i km and remains selectable with the vessel filter on', distance =>
{
    const { player, raider, encounter, order } = duel(distance, SHIPS.burevestnik, SHIPS.burevestnik);
    for (const ship of [player, raider])
    {
        ship.helm.s = { ...ship.helm.s, pos: { x: ship === player ? 0 : distance, y: 0 }, vel: { x: 0, y: 0 }, heading: 0 };
        applyOrder(ship, { kind: 'transponder', on: false });
        applyOrder(ship, { kind: 'radar', on: true });
    }
    order({ kind: 'fireControl', on: true });
    order({ kind: 'radarRange', km: 13000 });
    for (let i = 0; i < 100; i++) stepEncounter(encounter, 1);
    const ship = raiderTrack(player, raider);
    let selected = visibleSelection(shipView(player), { kind: 'track', number: ship });
    order(radarSelectionOrder(shipView(player), selected)!);
    for (let i = 0; i < 3 * lockInterval(player.sensors.radar); i++) stepEncounter(encounter, 1);
    applyOrder(raider, { kind: 'chaff' });
    for (let i = 0; i < 10; i++)
    {
        stepEncounter(encounter, 1);
        const view = shipView(player);
        selected = selectionAfterStep(view, selected);
        expect(weaponControls(view, selected).tubeFires[0]).toBe(true);
    }
    const cloud = encounter.environment.objects.find(object => object.rcs > 0)!;
    const decoy = player.sensors.contacts.RecordByKey(cloud.id)!;
    expect(player.sensors.radar.illuminated).toBe(cloud.id);
    expect(decoy.number).not.toBe(raiderTrack(player, raider));
    expect(selected?.number).toBe(decoy.number);
    const initial = shipView(player).tracks.find(track => track.number === decoy.number)!;
    expect(initial.inert).toBeFalsy();
    expect(initial.sideSure).toBe(false);
    expect(initial.hull ?? initial.lastIff ?? initial.iff ?? null).toBeNull();
    // Neither a split nor a single profile comparison identifies the cloud.
    for (let i = 0; i < 10; i++)
    {
        stepEncounter(encounter, 1);
        selected = selectionAfterStep(shipView(player), selected);
    }
    const split = shipView(player);
    const held = split.tracks.find(track => track.number === decoy.number)!;
    expect(held.inert).toBeFalsy();
    expect(held.category).toBe(eCategory.Vessel);
    expect(held.idSide).toBe(initial.idSide);
    expect(held.pennantGuess).toBe(initial.pennantGuess);
    expect(held.sideSure).toBe(false);
    expect(tubeOrder(split, selected, 0)?.track).toBe(decoy.number);
    order({ kind: 'fireControl', on: false });
    stepEncounter(encounter, 1);
    expect(shipView(player).lock).toBeNull();
    expect(shipView(player).radar.fireControlReady).toBe(false);
    // The last narrow fix persists briefly. The next search sweep sees one group.
    for (let i = 1; i < shipView(player).radar.frame_s; i++) stepEncounter(encounter, 1);
    const off = shipView(player);
    const merged = player.sensors.contacts.RecordByKey(cloud.id)!;
    expect(merged.number).toBe(raiderTrack(player, raider));
    expect(merged.nContacts).toBeGreaterThan(1);
    for (const station of ['navigation', 'weapon'] as const)
    {
        const visible = contactRows(split, station, true);
        expect(visible.map(row => row.selection.number)).toContain(decoy.number);
        const released = contactRows(off, station, true);
        expect(released.map(row => row.selection.number)).toEqual([merged.number]);
    }
});

test.each([false, true])('an accepted action follows a transfer on the execution tick, salvo %s', salvo =>
{
    const { helm, player, small, large, encounter, advance, target, neighbour } = nearbyTracks(200);
    const picked = visibleSelection(shipView(player), { kind: 'track', number: target.number });
    helm.push(radarSelectionOrder(shipView(player), picked)!);
    advance(4 * lockInterval(player.sensors.radar) - 1);
    // A stronger return enters the beam after confirmation and before execution.
    large.helm.s.pos.x = small.helm.s.pos.x + 10;
    const view = shipView(player);
    expect(view.lock).toBe(target.number);
    const action = salvo ? salvoOrder(view, picked) : tubeOrder(view, picked, 0);
    expect(action?.track).toBe(target.number);
    helm.push(action!);
    advance(1);
    expect(shipView(player).lock).toBe(neighbour.number);
    expect(encounter.torpedoes).toHaveLength(1);
    expect(encounter.torpedoes[0]).toMatchObject({ type: 'sarh', trackNumber: neighbour.number });
    if (salvo)
    {
        expect(player.weapons.salvo).toMatchObject({ track: neighbour.number, reference: neighbour.reference, pending: [1] });
        advance(WEAPON_TUNING.tubes.salvoInterval_s);
        expect(player.weapons.salvo).toBeNull();
        expect(encounter.torpedoes.map(round => round.trackNumber)).toEqual([neighbour.number, neighbour.number]);
    }
});

test.each([1, 4, 15])('a stronger echo takes the selection without interrupting the available channel (%i ticks/frame)', ticks =>
{
    const { helm, player, small, large, advance, target, neighbour } = nearbyTracks(200);
    expect(target.number).not.toBe(neighbour.number);
    let selected = visibleSelection(shipView(player), { kind: 'track', number: target.number });
    const first = radarSelectionOrder(shipView(player), selected);
    expect(first?.track).toBe(target.number);
    helm.push(first!);
    advance(3 * lockInterval(player.sensors.radar));
    expect(weaponControls(shipView(player), selected).tubeFires[0]).toBe(true);
    large.helm.s.pos.x = small.helm.s.pos.x + 10;
    const transfers: number[] = [];
    for (let elapsed = ticks; elapsed <= 160; elapsed += ticks)
    {
        advance(ticks);
        const view = shipView(player);
        const previous = selected;
        selected = selectionAfterStep(view, selected);
        if (previous?.number !== selected?.number) transfers.push(selected!.number);
        expect(selected?.number).toBe(view.lock);
        expect(selected?.reference).toBe(view.tracks.find(t => t.number === view.lock)?.reference);
        expect(radarSelectionOrder(view, selected)).toBeNull();
        expect(weaponControls(view, selected).tubeFires[0]).toBe(true);
    }
    expect(transfers).toEqual([neighbour.number]);
    const held = shipView(player);
    const label = 'T' + String(neighbour.number).padStart(2, '0');
    expect(navContactDetails(held, selected)?.id).toContain(label);
    expect(wpnContactDetails(held, selected)?.id).toContain(label);
    expect(tubeOrder(held, selected, 0)).toMatchObject({ track: neighbour.number, reference: neighbour.reference });
    expect(salvoOrder(held, selected)).toMatchObject({ track: neighbour.number, reference: neighbour.reference });

    // The old contact leaves the shared gate. The next dwell stays on the stronger echo.
    small.helm.s.pos = { ...small.helm.s.pos, y: 300 };
    advance(30);
    const apart = shipView(player);
    expect(apart.lock).toBe(neighbour.number);
    expect(player.sensors.radar.illuminated).toBe(large.id);
    expect(radarSelectionOrder(apart, selected)).toBeNull();

    // An explicit click wins over the previous lock, even before another tick has run.
    const picked = visibleSelection(apart, { kind: 'track', number: target.number });
    expect(picked?.number).toBe(target.number);
    expect(weaponControls(apart, picked).tubeNoChannel[0]).toBe(true);
    const change = radarSelectionOrder(apart, picked);
    expect(change).toEqual({ kind: 'lock', track: target.number });
    helm.push(change!);
    advance(1);
    expect(shipView(player).lock).toBe(target.number);
    expect(selectionAfterStep(shipView(player), picked)).toEqual(picked);
    const clear = radarSelectionOrder(shipView(player), null);
    expect(clear).toEqual({ kind: 'lock', track: null });
    helm.push(clear!);
    advance(1);
    expect(shipView(player).lock).toBeNull();
    expect(selectionAfterStep(shipView(player), null)).toBeNull();
});

test('a mixed salvo and a direct request both respect the unavailable ARM key on a radar-only contact', () =>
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
    for (let time = 0; time < 3 * lockInterval(player.sensors.radar); time++) stepEncounter(encounter, 1);
    const selected = { kind: 'track', number: track } as const;
    expect(weaponControls(shipView(player), selected)).toMatchObject({ readyForTarget: 1, tubeFires: [true, false] });
    const group = salvoOrder(shipView(player), selected);
    expect(group?.ready).toEqual([true, false]);
    order(group!);
    stepEncounter(encounter, 1);
    expect(weaponControls(shipView(player), selected).state).toBe('LOADING');
    for (let time = 0; time < WEAPON_TUNING.tubes.salvoInterval_s; time++) stepEncounter(encounter, 1);
    expect(player.weapons.totalLaunches).toBe(1);
    expect(player.weapons.salvo).toBeNull();
    order({ kind: 'launch', track, tube: 1 });
    stepEncounter(encounter, 1);
    expect(player.weapons.totalLaunches).toBe(1);
    expect(player.weapons.tubes[1].loaded).toBe('arm');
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
    for (let time = 0; time < 3 * lockInterval(player.sensors.radar); time++) stepEncounter(encounter, 1);
    const now = encounter.tick;
    player.weapons.tubes[1].readyAt = now + 3;
    player.weapons.tubes[3].readyAt = now + 5;
    const selected = { kind: 'track', number: track } as const;
    expect(weaponControls(shipView(player), selected).tubeFires).toEqual([true, false, true, false]);
    const group = salvoOrder(shipView(player), selected)!;
    // One position changes between rendering and order acceptance. Another changes while waiting.
    player.weapons.tubes[3].readyAt = now;
    order(group);
    stepEncounter(encounter, 1);
    expect(player.weapons.totalLaunches).toBe(1);
    expect(shipView(player).weapons.salvo).toBe(true);
    expect(salvoOrder(shipView(player), selected)).toBeNull();
    for (let i = 0; i < WEAPON_TUNING.tubes.salvoInterval_s; i++) stepEncounter(encounter, 1);
    expect(player.weapons.tubes[1].readyAt).toBe(now + 3);
    expect(player.weapons.tubes[2].readyAt).toBeGreaterThan(now + WEAPON_TUNING.tubes.salvoInterval_s);
    expect(weaponControls(shipView(player), selected).tubeFires).toEqual([false, true, false, true]);
    expect(shipView(player).weapons.salvo).toBe(false);
    for (let i = 0; i < 2 * WEAPON_TUNING.tubes.salvoInterval_s; i++) stepEncounter(encounter, 1);
    expect(player.weapons.totalLaunches).toBe(2);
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
    expect(player.weapons.totalLaunches).toBe(1);
    expect(player.weapons.salvo).toBeNull();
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
    const view = shipView(player, null, 121, encounter.environment, encounter.torpedoes);
    expect(view.torpedoes[0]).toMatchObject({ type: 'arm', targetTrack: track, trackAvailable: true });
    const selected = { kind: 'ownTorpedo', number: 1 } as const;
    const label = 'T' + String(track).padStart(2, '0');
    expect(navContactDetails(view, selected)?.fields.find(f => f.label === 'TARGET')?.value).toBe(label);
    expect(wpnContactDetails(view, selected)?.fields.find(f => f.label === 'TGT')?.value).toBe(label);
});
