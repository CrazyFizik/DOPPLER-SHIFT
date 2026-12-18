import { expect, test } from 'vitest';
import { visibleSelection } from '../../../src/game/contactSelection';
import { createRadar, stepLockDwell, stepRadar } from '../../../src/sim/sensors/radar';
import { drfmAim } from '../../../src/sim/sensors/radarEcho';
import { eTrackSource } from '../../../src/sim/sensors/enums';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at } from '../../fixtures/sensors';

const marker = { key: 1_000_001, range_km: 600, bearing: 0.04, radial_kms: -0.5 };
const lifetime = 300;

function dots(age_s: number, distance = marker.range_km, speed = marker.radial_kms)
{
    const offset = { ...marker, range_km: distance, radial_kms: speed };
    const ship = at(2, 4000, 0, { drfm: [offset], markerMotion: { age_s, duration_s: lifetime } });
    return stepRadar({ ...createRadar(0, REFERENCE_RADAR), on: true }, at(1, 0, 0), [ship], emptyEnvironment(),
        1, 1, () => 0.25).filter(plot => plot.objectId !== null);
}

test('a timed marker starts in the same dot and adds no separate reading until it moves away', () =>
{
    for (const age of [0, 1 / 60, 1, 10])
    {
        const plot = dots(age);
        expect(plot).toHaveLength(1);
        expect(plot[0].objectId).toBe(2);
        expect(plot[0].range).toBeCloseTo(4000);
        expect(plot[0].radial).toBeCloseTo(0);
    }
    expect(dots(lifetime - 1, 0)).toHaveLength(1);
    expect(dots(lifetime - 1, 600, 0)).toHaveLength(1);
    expect(dots(lifetime)).toHaveLength(1);
});

test.each([600, -600, 18, -18])('a signed travel allowance of %s km produces continuous distance and speed on one bearing', limit =>
{
    const sample = (age: number) => dots(age, limit).find(plot => plot.objectId === marker.key)!;
    const sign = Math.sign(limit);
    let previous = 0;
    let speed = 0;
    for (const age of [150, 180, 200, 240, 280, 299])
    {
        const dot = sample(age);
        expect(dot).toBeDefined();
        const distance = (dot.range - 4000) * sign;
        expect(distance).toBeGreaterThan(previous);
        expect(distance).toBeLessThanOrEqual(Math.abs(limit));
        expect(dot.radial! * sign).toBeGreaterThan(speed);
        expect(Math.abs(dot.radial!)).toBeLessThanOrEqual(Math.abs(marker.radial_kms));
        expect(dot.bearing).toBeCloseTo(0, 9);
        const derivative = (sample(age + 1 / 60).range - sample(age - 1 / 60).range) * 30;
        expect(dot.radial).toBeCloseTo(derivative, 7);
        previous = distance;
        speed = dot.radial! * sign;
    }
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
        expect(parent.iff?.pennant).toBe(iff!.pennant);
        expect(parent.iff?.name).toBe(iff!.name);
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

test('a scheduled pull-off has one apparent range and velocity for search, the FC dwell and a seeker', () =>
{
    const own = at(1, 0, 0);
    const ship = at(2, 4000, 0, { heading: 0, drfm: [marker], markerMotion: { age_s: 150, duration_s: lifetime } });
    const search = dots(150).find(plot => plot.objectId === marker.key)!;
    const radar = { ...createRadar(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 };
    const [plot] = stepLockDwell(radar, own, [ship], 1, () => 0.25, ship.id,
        { pos: { x: 4014, y: 0 }, uncertainty: 2 });
    expect(plot?.objectId).toBe(marker.key);
    expect(plot.range).toBeCloseTo(search.range, 8);
    expect(plot.radial).toBeCloseTo(search.radial!, 8);
    const aim = drfmAim(own.pos, ship, marker)!;
    expect(aim.pos.x).toBeCloseTo(search.range, 8);
    expect(aim.vel.x).toBeCloseTo(search.radial!, 8);
});
