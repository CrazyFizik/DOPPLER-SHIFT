import { expect, test } from 'vitest';
import { visibleSelection } from '../../../src/game/contactSelection';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { FireControlRadar } from '../../../src/sim/sensors/units/FireControlRadar';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import { RadarEcho } from '../../../src/sim/sensors/radar/RadarEcho';
import { eTrackSource } from '../../../src/sim/sensors/enums';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at } from '../../fixtures/sensors';
import { Scene } from '../contact/scene';

const marker = { key: 1_000_001, range_km: 600, bearing: 0.04, radial_kms: -0.5 };
const lifetime = 300;

function dots(age_s: number, distance = marker.range_km, speed = marker.radial_kms)
{
    const offset = { ...marker, range_km: distance, radial_kms: speed };
    const ship = at(2, 4000, 0, { drfm: [offset], markerMotion: { age_s, duration_s: lifetime } });
    return SearchRadar.Scan({ ...RadarControls.Create(0, REFERENCE_RADAR), on: true }, at(1, 0, 0), [ship], emptyEnvironment(),
        1, 1, () => 0.25).filter(plot => plot.objectId !== null);
}

test('the pull starts inside the original cell without an additional confidence vote', () =>
{
    for (const age of [0, 1 / 60, 1, 10])
    {
        const plot = dots(age);
        expect(plot).toHaveLength(1);
        expect(plot[0].objectId).toBe(2);
        expect(Math.abs(plot[0].range - 4000)).toBeLessThan(REFERENCE_RADAR.rangeResolution_km);
        expect(Math.abs(plot[0].radial!)).toBeLessThan(RadarEcho.SearchResolution_kms(REFERENCE_RADAR));
    }
    expect(dots(lifetime - 1, 0)).toHaveLength(1);
    expect(dots(lifetime - 1, 600, 0)).toHaveLength(1);
    expect(dots(lifetime)).toHaveLength(1);
});

test.each([600, -600, 18, -18])('a signed travel allowance of %s km produces continuous distance and speed on one bearing', limit =>
{
    const sample = (age: number) =>
    {
        const plots = dots(age, limit);
        return plots.find(plot => plot.objectId === marker.key) ?? plots.find(plot => plot.objectId === 2)!;
    };
    const sign = Math.sign(limit);
    let previous = 0;
    let speed = 0;
    // Accelerates smoothly over ramp_s (30 s), then cruises steadily up to the travel limit.
    for (const age of [5, 10, 15, 20, 25, 30, 120, 240, 299])
    {
        const dot = sample(age);
        expect(dot).toBeDefined();
        const distance = (dot.range - 4000) * sign;
        expect(distance).toBeGreaterThan(previous);
        expect(distance).toBeLessThanOrEqual(Math.abs(limit) + 1e-9);
        if (age <= 30) expect(dot.radial! * sign).toBeGreaterThan(speed);
        else expect(dot.radial! * sign).toBeCloseTo(speed, 9);
        expect(Math.abs(dot.radial!)).toBeLessThanOrEqual(Math.abs(marker.radial_kms) + 1e-9);
        expect(dot.bearing).toBeCloseTo(0, 9);
        const derivative = (sample(age + 1 / 60).range - sample(age - 1 / 60).range) * 30;
        expect(dot.radial).toBeCloseTo(derivative, 6);
        previous = distance;
        speed = dot.radial! * sign;
    }
    // Tactical RGPO clears a 5 km proximity fuse within 30 s when travel allowance permits.
    if (Math.abs(limit) >= 600) expect((sample(30).range - 4000) * sign).toBeGreaterThan(5);
});

test('one selected ship retains its statement and history through an episode, with no copied label or new reading after expiry', () =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const vessel = createSpaceShip(2, { side: eSide.Blue, hullNumber: 12, name: 'Aster' }, new PlayerHelm());
    vessel.helm.s.pos = { x: 1000, y: 0 };
    applyOrder(observer, { kind: 'radar', on: true });
    observer.sensors.radar.range_km = 3000;
    applyOrder(vessel, { kind: 'transponder', on: true });
    const encounter = createEncounter(7, [observer, vessel]);
    const picture = observer.sensors.contacts;
    for (let t = 1; t <= 60; t++) stepEncounter(encounter, 1);
    const { reference, number, createdAt, iff } = picture.RecordByKey(vessel.id)!;
    expect(iff?.pennant).toBe('F12');
    const selected = { kind: 'track' as const, number, reference };
    applyOrder(vessel, { kind: 'drfm' });
    const fresh = new Set<number>();
    let seen = false;
    let until = 0;
    let keys: number[] = [];
    for (let t = 61; t <= 380; t++)
    {
        stepEncounter(encounter, 1);
        if (t === 61)
        {
            keys = vessel.ew.drfm.ghosts.map(item => item.key);
            expect(keys.length).toBeGreaterThan(0);
            until = vessel.ew.drfm.until;
        }
        expect(visibleSelection(shipView(observer, null, t), selected)).toEqual(selected);
        const parent = picture.RecordByKey(vessel.id)!;
        expect(parent.number).toBe(number);
        if (parent.nContacts === 1) expect(parent).toMatchObject({ reference, createdAt });
        else expect(picture.BearingOwners.get(reference)).toBe(parent.reference);
        // A pulled range can miss the IFF gate. The last authenticated identity must survive.
        expect((parent.iff ?? parent.lastIff)?.pennant).toBe(iff!.pennant);
        expect((parent.iff ?? parent.lastIff)?.name).toBe(iff!.name);
        for (const look of observer.units.avionics.cms.Looks)
        {
            if (!look.Detected || look.Source === null || !keys.includes(look.Source)) continue;
            expect(look.Sensor).toBe(eTrackSource.Radar);
            expect(t).toBeGreaterThan(61 + 10);
            expect(t).toBeLessThan(until);
            fresh.add(look.Source);
        }
        for (const key of keys)
        {
            const row = picture.RecordByKey(key);
            if (!row?.number || row === parent) continue;
            seen = true;
            expect(row.number).not.toBe(number);
            expect(row.createdAt).toBeGreaterThan(createdAt);
            expect(row.hull).toBeUndefined();
            expect(row.lastIff).toBeUndefined();
            expect(row.claim).toBeUndefined();
            expect(row.idSide).toBeUndefined();
        }
    }
    expect(seen).toBe(true);
    expect(fresh.size).toBeGreaterThan(0);
    expect(picture.RecordByKey(vessel.id)).toMatchObject({ reference, createdAt, number, nContacts: 1 });
});

test('a continuous in-gate return to the designated echo keeps fire control until the gate empties', () =>
{
    const scene = new Scene([{ Pos: { x: 6000, y: 0 }, Vel: { x: 0, y: .25 } }], 7);
    scene.Listen({ irst: true });
    scene.Order({ kind: 'radar', on: true });
    scene.Order({ kind: 'fireControl', on: true });
    scene.Run(65);
    const { number, reference } = scene.Record()!;
    scene.Order({ kind: 'lock', track: number, reference });
    scene.Run(235);
    const fc = scene.Own.Cms.FireControl;
    expect(fc.HasSolution).toBe(true);
    applyOrder(scene.Others[0], { kind: 'drfm' });
    let diverted = false, returned = false;
    scene.Run(60, () =>
    {
        expect(fc.LockedTrack).toBe(number);
        expect(scene.Own.sensors.radar.illuminated).toBe(scene.Others[0].id);
        if (fc.EchoTrack !== number)
        {
            // End the replay while the original is still in the beam. A precise duplicate can otherwise hold it.
            if (!diverted) scene.Others[0].ew.drfm.until = scene.Time;
            diverted = true;
        }
        else if (diverted) returned = true;
        expect(fc.HasSolution).toBe(true);
    });
    expect(diverted).toBe(true);
    expect(returned).toBe(true);
});

test('the velocity of the delayed return includes rotation of each observer’s sight line', () =>
{
    const ship = at(2, 1000, 0, { vel: { x: 0, y: 4 }, drfm: [marker], markerMotion: { age_s: 240, duration_s: lifetime } });
    // After 30 s ramp at 0.5 km/s: distance = 0.5 * (240 - 15) = 112.5 km, radial = 0.5 km/s.
    for (const observer of [at(1, 0, 0), at(3, 2000, 0, { vel: { x: 0, y: 1 } })])
    {
        const aim = RadarEcho.DrfmAim(observer, ship, marker)!;
        const direction = Math.sign(ship.pos.x - observer.pos.x);
        expect(aim.pos.x).toBeCloseTo(ship.pos.x + direction * 112.5, 8);
        expect(aim.vel.x).toBeCloseTo(direction * 0.5, 8);
        expect(aim.vel.y).toBeCloseTo(ship.vel.y + (ship.vel.y - observer.vel.y) * 112.5 / 1000, 8);
    }
});

test('a separated repeater preserves the skin echo on search while walking fire control off onto the ghost', () =>
{
    const ship = at(2, 1000, 0, { drfm: [marker], markerMotion: { age_s: 240, duration_s: lifetime } });
    for (const own of [at(1, 0, 0), at(3, 2000, 0)])
    {
        const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, fireControlOn: true, lockPhase: 10 };
        radar.phase = Math.atan2(ship.pos.y - own.pos.y, ship.pos.x - own.pos.x);
        const plots = SearchRadar.Scan(radar, own, [ship], emptyEnvironment(), 1, 1, () => .25);
        const aim = RadarEcho.DrfmAim(own, ship, marker)!;
        const fc = FireControlRadar.Dwell(radar, own, [ship], 1, () => .25, ship.id, { pos: aim.pos, uncertainty: 1 });
        // Search sees both the physical skin echo and the separated DRFM ghost (no 300 s hull erasure).
        expect(plots.map(p => p.objectId).sort((a, b) => a! - b!)).toEqual([ship.id, marker.key]);
        const ghost = plots.find(p => p.objectId === marker.key)!;
        expect(ghost.ghost).toBe('drfm');
        expect(ghost.range).toBeCloseTo(1112.5, 8);
        expect(ghost.radial).toBeCloseTo(.5, 8);
        // Single-gate FCR walked onto the ghost sees only the ghost inside its gate.
        expect(fc.map(p => p.objectId)).toEqual([marker.key]);
        expect(fc[0].ghost).toBe('drfm');
        expect(fc[0].range).toBeCloseTo(1112.5, 8);
        expect(fc[0].radial).toBeCloseTo(.5, 8);
    }
});

test('a scheduled pull-off has one apparent range and velocity for search, the FC dwell and a seeker, and tags in-cell capture as spoofed', () =>
{
    const own = at(1, 0, 0);
    // While still inside one search cell (age = 1 s), the capture is tagged as drfm so registration cannot leak.
    const captured = dots(1)[0];
    expect(captured.objectId).toBe(2);
    expect(captured.ghost).toBe('drfm');

    const ship = at(2, 4000, 0, { heading: 0, drfm: [marker], markerMotion: { age_s: 150, duration_s: lifetime } });
    const aim = RadarEcho.DrfmAim(own, ship, marker)!;
    const search = dots(150).find(plot => plot.objectId === marker.key)!;
    const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 };
    const [plot] = FireControlRadar.Dwell(radar, own, [ship], 1, () => 0.25, ship.id,
        { pos: aim.pos, uncertainty: 2 });
    expect(plot?.objectId).toBe(marker.key);
    expect(plot.range).toBeCloseTo(search.range, 8);
    expect(plot.radial).toBeCloseTo(search.radial!, 8);
    expect(aim.pos.x).toBeCloseTo(search.range, 8);
    expect(aim.vel.x).toBeCloseTo(search.radial!, 8);
});

test('DRFM emits an ESM-detectable repeater signal only under active radar illumination and burns through at close range', () =>
{
    const defender = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const radarShip = createSpaceShip(2, { side: eSide.Red, hullNumber: 21 }, new PlayerHelm());
    radarShip.helm.s.pos = { x: 4_000, y: 0 };
    applyOrder(defender, { kind: 'transponder', on: false });
    applyOrder(radarShip, { kind: 'transponder', on: false });
    applyOrder(defender, { kind: 'drfm' });
    const encounter = createEncounter(9, [defender, radarShip]);
    stepEncounter(encounter, 1);
    // Unilluminated: DRFM is armed, but emits no repeater jammer transmission into empty space.
    expect(encounter.snapshot.find(s => s.id === defender.id)!.transmissions!.some(t => t.kind === 'jammer')).toBe(false);
    // Illuminated by enemy search radar: DRFM actively repeats and becomes ESM-detectable.
    applyOrder(radarShip, { kind: 'radar', on: true });
    stepEncounter(encounter, 1);
    expect(encounter.snapshot.find(s => s.id === defender.id)!.transmissions!.some(t => t.kind === 'jammer')).toBe(true);
    // Close-range FCR burn-through: when saturated repeater EIRP falls below hull skin reflection, skin wins.
    const burned = at(2, 1, 0, { rcs: 256, aspectDependent: false, drfm: [marker],
        markerMotion: { age_s: 20, duration_s: lifetime, power: 1, eirp_W: 50_000 } });
    const fcrPlots = FireControlRadar.Dwell(
        { ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 },
        at(1, 0, 0), [burned], 1, () => 0.25, burned.id, { pos: burned.pos, uncertainty: 1 });
    expect(fcrPlots).toHaveLength(1);
    expect(fcrPlots[0].objectId).toBe(burned.id);
    expect(fcrPlots[0].ghost).toBeUndefined();
});
