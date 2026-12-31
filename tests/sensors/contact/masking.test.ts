import { describe, expect, test } from 'vitest';
import { radarSelectionOrder, visibleSelection, weaponControls } from '../../../src/game/contactSelection';
import { eStreamPurpose } from '../../../src/sim/enums';
import { lockAim } from '../../../src/sim/encounter/scene';
import { SHIPS } from '../../../src/sim/blueprints';
import { eGuidanceMode, eRoundEnd } from '../../../src/sim/weapons/enums';
import { eObjectKind, eObservationChannel } from '../../../src/sim/sensors/enums';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { shipView } from '../../../src/sim/ship/view';
import { applyOrder } from '../../../src/sim/ship/spaceShip';
import { Scene } from './scene';

const DEG = Math.PI / 180;
const polar = (km: number, deg: number) => ({ x: km * Math.cos(deg * DEG), y: km * Math.sin(deg * DEG) });
const pair = (km: number, apart: number, seed: number): Scene =>
{
    const scene = new Scene([{ Pos: polar(km, 0) }, { Pos: polar(km, apart) }], seed);
    scene.Listen({});
    scene.Order({ kind: 'radar', on: true });
    return scene;
};
const rows = (scene: Scene): number => scene.Picture.Records.length;

describe('one contact hides another', () =>
{
    test('a geometric shadow admits no unseen member and leaves a known one on its own forecast', () =>
    {
        const scene = new Scene([{ Pos: polar(3000, 0), Vel: { x: 0, y: 0.25 }, Radar: true }]);
        scene.Listen({ irst: true, esm: true });
        scene.Order({ kind: 'radar', on: true });
        const rock = { id: 1500, kind: eObjectKind.Asteroid as const, pos: polar(1500, 0), vel: polar(0, 0),
            rcs: 0, ir: 0, radius_km: 100 };
        scene.Encounter.environment.objects.push(rock);
        scene.Run(60);
        expect(scene.Contact()).toBeUndefined();
        rock.pos.y = 500;
        scene.Run(90);
        const row = scene.Record()!;
        expect(row.pos).not.toBeNull();
        const { reference, lastUpdate, lastRange } = row;
        const turn = Math.ceil(scene.Contact()!.RangePeriod!);
        const initial = row.pos!.y;
        rock.pos.y = 0;
        // Let the already received frame finish. Every subsequent tick is pure prediction.
        scene.Run(turn);
        const quality = row.quality!;
        scene.Run(70, () => expect(row.quality!).toBeLessThanOrEqual(quality));
        expect(scene.Record()).toMatchObject({ reference, lastUpdate, lastRange });
        expect(row.pos!.y).toBeGreaterThan(initial);
        expect(row.quality).toBeLessThan(quality!);
        rock.pos.y = 500;
        scene.Run(80);
        expect(scene.Record()?.reference).toBe(reference);
        expect(row.lastRange).toBeGreaterThan(lastRange);
    });

    test('two ships inside the beam at one distance are one contact, and stay one', () =>
    {
        for (let seed = 1; seed <= 4; seed++)
        {
            const scene = pair(4_000, 3, seed);
            scene.Run(300);
            expect(rows(scene)).toBe(1);
            scene.Run(900, () => expect(rows(scene)).toBe(1));
            expect(scene.Picture.Records[0].nContacts).toBe(1);
            expect(scene.Picture.OccupiedSlots).toBe(1);
        }
    });

    test('a covered neighbour cannot move the visible mark or broaden its error', () =>
    {
        const reference = new Scene([{ Pos: polar(4_000, 0) }], 1);
        reference.Listen({});
        reference.Order({ kind: 'radar', on: true });
        const covered = pair(4_000, 6, 1);
        reference.Run(300);
        covered.Run(300);
        const row = covered.Record()!;
        expect(covered.Record(1)).toBeUndefined();
        expect(row.updates).toBeGreaterThan(3);
        expect(row.errCross).toBeCloseTo(reference.Record()!.errCross, 9);
        expect(row.quality).toBeCloseTo(reference.Record()!.quality!, 9);
        expect(row.pos).toEqual(reference.Record()!.pos);
        expect(covered.Own.PublishPicture(covered.Time).Tracks[0].uncertainty).toBeCloseTo(row.uncertainty, 10);
    });

    test('a beam on the same visible ship inherits the search drift and refines radial precision', () =>
    {
        const scene = pair(4_000, 6, 1);
        scene.Run(200);
        const row = scene.Record()!;
        scene.Order({ kind: 'fireControl', on: true });
        scene.Order({ kind: 'lock', track: row.number });
        let first: number | undefined;
        scene.Run(80, time =>
        {
            const target = scene.Own.PublishPicture(time).SupportedTarget;
            if (!target && first === undefined) return;
            expect(target?.reference).toBe(row.reference);
            const aim = lockAim(scene.Own, time + 1)!;
            expect(aim.uncertainty).toBeLessThan(10);
            expect(aim.radialSigma).toBeCloseTo(Math.sqrt(row.radialVariance!), 12);
            if (first === undefined)
            {
                first = time;
                expect(Number.isFinite(aim.radialSigma)).toBe(true);
                expect(Number.isFinite(row.velocityVariance)).toBe(true);
            }
            if (row.lastRange > first) expect(Number.isFinite(row.velocityVariance)).toBe(true);
        });
        expect(first).toBeDefined();
        expect(row.lastRange).toBeGreaterThan(first!);
    });

    test('a held beam measures a single return through intervening wide sweeps until release', () =>
    {
        const scene = pair(4_000, 6, 1);
        scene.Run(200);
        const row = scene.Record()!;
        const width = row.errCross;
        scene.Order({ kind: 'fireControl', on: true });
        scene.Order({ kind: 'lock', track: row.number });
        scene.Run(200);
        let sweeps = 0;
        scene.Run(100, time =>
        {
            if (scene.Own.Cms.Looks.some(look => look.Channel === eObservationChannel.Search && look.Detected)) sweeps++;
            expect(scene.Own.PublishPicture(time).SupportedTarget?.reference).toBe(row.reference);
            expect(scene.Record()!.errCross).toBeLessThan(width / 10);
            expect(rows(scene)).toBe(1);
        });
        expect(sweeps).toBeGreaterThan(1);
        scene.Order({ kind: 'fireControl', on: false });
        scene.Run(1);
        // Releasing the beam adds no fictitious change of source or loss of past precision.
        expect(scene.Record()!.errCross).toBeLessThan(width / 10);
        expect(scene.Record()!.reference).toBe(row.reference);
        const last = row.lastRange;
        for (let i = 0; i < 60 && row.lastRange === last; i++) scene.Run(1);
        expect(row.lastRange).toBeGreaterThan(last);
        expect(row.motionKnown).toBe(true);
        expect(Math.abs(row.vel.y)).toBeLessThan(0.1);
    });

    test.each([0, 1])('a held point survives its first split with Swift at slot %i', small =>
    {
        const large = 1 - small;
        const scene = new Scene([0, 1].map(i => ({
            Ship: i === small ? 'swift' : 'trader', Pos: { x: 4205 + i * 0.05, y: 0 }
        })), 1);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        scene.Run(300);
        const row = scene.Record(large)!;
        expect(row.rcs).toBeGreaterThan(0);
        expect(row.nContacts).toBe(1);
        expect(scene.Record(small)).toBeUndefined();
        scene.Order({ kind: 'fireControl', on: true });
        scene.Order({ kind: 'lock', track: row.number });
        const recipients = new Set<number>();
        scene.Run(160, () =>
        {
            for (const look of scene.Own.Cms.Looks)
                if (look.Plot && 'lock' in look.Plot && look.Plot.lock) recipients.add(look.Source!);
        });
        expect(recipients).toEqual(new Set([scene.Others[large].id]));
        const current = scene.Own.PublishPicture(scene.Time).SupportedTarget!;
        expect(current.rcs).toBeGreaterThan(0);
        const beamMeasurements = row.rcsLooks!;
        expect(scene.Record(small)).toBeUndefined();
        expect(current).not.toHaveProperty('key');
        scene.Order({ kind: 'launch', tube: 0, track: row.number, reference: row.reference });
        scene.Run(1);
        const shot = scene.Encounter.torpedoes[0];
        expect(shot.seekerOn).toBe(true);
        expect(shot.aim).not.toHaveProperty('pos');
        scene.Others[small].helm.s.pos.y = 1200;
        scene.Run(100, time =>
        {
            expect(scene.Own.PublishPicture(time).SupportedTarget?.reference).toBe(row.reference);
            expect(shot.trackReference).toBe(row.reference);
            expect(shot.RangedAt).toBeNull();
            expect(scene.Record(large)!.rcsLooks).toBeGreaterThanOrEqual(beamMeasurements);
        });
        expect(rows(scene)).toBe(2);
        expect(scene.Record(large)?.number).toBe(row.number);
        expect(scene.Record(small)?.reference).not.toBe(row.reference);
    });

    test('the same two are two contacts beyond the beam, or 30 km apart in distance', () =>
    {
        const wide = pair(6_000, 20, 1);
        wide.Run(600);
        expect(rows(wide)).toBe(2);
        const deep = new Scene([{ Pos: { x: 6_000, y: 0 } }, { Pos: { x: 6_030, y: 0 } }], 1);
        deep.Listen({});
        deep.Order({ kind: 'radar', on: true });
        deep.Run(600);
        expect(rows(deep)).toBe(2);
    });

    test('one broad range waits for confirmation and preserves both independent thermal references', () =>
    {
        const scene = new Scene([{ Pos: polar(10_000, 0), Ship: 'trader' }, { Pos: polar(10_000, 6), Ship: 'trader' }], 1);
        scene.Listen({ irst: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Run(32);
        const refs = scene.Picture.Records.map(row => row.reference);
        expect(refs).toHaveLength(2);
        expect(scene.Picture.Records.every(row => row.pos === null)).toBe(true);
        const before = visibleSelection(shipView(scene.Own), { kind: 'track', number: scene.Record(1)!.number });
        for (let i = 0; i < 120 && scene.Picture.Records.every(r => !r.pos); i++)
        {
            scene.Run(1);
            expect(scene.Picture.Records.map(r => r.reference)).toEqual(refs);
        }
        const point = scene.Picture.Records.find(r => r.pos !== null)!;
        const ray = scene.Picture.Records.find(r => r.pos === null)!;
        expect(rows(scene)).toBe(2);
        expect(point.nContacts).toBe(1);
        expect(ray.updates).toBe(0);
        const during = visibleSelection(shipView(scene.Own), before);
        expect(during).toEqual(before);
        scene.Run(650);
        expect(scene.Picture.Records.map(r => r.reference)).toEqual(refs);
        expect(scene.Picture.Records.filter(r => r.pos !== null)).toEqual([point]);
        const last = point.lastRange;
        scene.Order({ kind: 'radar', on: false });
        scene.Run(1);
        expect(scene.Picture.Records.map(r => r.reference)).toEqual(refs);
        expect(point.lastRange).toBe(last);
        expect(ray.pos).toBeNull();
        expect(visibleSelection(shipView(scene.Own), during)).toEqual(before);
    });

    test.each([[0, 6000], [1, 6000], [0, 10000], [1, 10000]])('a distinctive radar echo belongs only to the matching thermal direction at slot %i and %i km', (large, distance) =>
    {
        const scene = new Scene([0, 1].map(i => ({
            Pos: polar(distance, i * 6), Ship: i === large ? 'trader' : 'burevestnik'
        })), 1);
        scene.Listen({ irst: true });
        scene.Order({ kind: 'radar', on: true });
        // The weaker long-range run needs three consecutive successes at 97, 113 and 129 s.
        scene.Run(129);
        const point = scene.Record(large)!;
        const ray = scene.Record(1 - large)!;
        expect(rows(scene)).toBe(2);
        expect(point.pos).not.toBeNull();
        expect(point.nContacts).toBe(1);
        expect(point.rcs).toBeGreaterThan(0);
        expect(ray.pos).toBeNull();
        expect(ray.updates).toBe(0);
        expect(scene.Own.PublishPicture(scene.Time).Tracks.find(t => t.number === point.number)?.uncertainty)
            .toBeCloseTo(point.uncertainty, 10);
        scene.Run(80, () =>
        {
            expect(scene.Record(large)?.reference).toBe(point.reference);
            expect(scene.Record(1 - large)?.pos).toBeNull();
        });
    });

    test('an unambiguous beam resolves one of two rays without sharing its range', () =>
    {
        const scene = new Scene([{ Pos: polar(6_000, 0), Ship: 'trader' }, { Pos: polar(6_000, 6), Ship: 'trader' }], 1);
        scene.Listen({ irst: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Run(100);
        const echo = scene.Record()!;
        expect(echo.nContacts).toBe(1);
        scene.Order({ kind: 'fireControl', on: true });
        scene.Order({ kind: 'lock', track: echo.number, reference: echo.reference });
        scene.Run(60);
        const beam = scene.Own.PublishPicture(scene.Time).SupportedTarget!;
        const hit = scene.Picture.RecordByKey(scene.Own.sensors.radar.illuminated!)!;
        expect(beam.reference).toBe(hit.reference);
        expect(beam.uncertainty).toBeCloseTo(hit.uncertainty, 10);
        expect(beam).not.toHaveProperty('key');
        expect(rows(scene)).toBe(2);
        expect(scene.Picture.Records.filter(row => row.pos !== null)).toEqual([hit]);
    });

    test('a single search cell crossing the azimuth seam never trains two children', () =>
    {
        const scene = new Scene([{ Pos: { x: 4_000, y: -400 }, Vel: { x: 0, y: 1 } }, { Pos: { x: 4_000, y: 400 }, Vel: { x: 0, y: -1 } }], 2);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        scene.Run(150);
        const record = scene.Picture.Records[0];
        expect(record.number).toBeGreaterThan(0);
        scene.Run(600, () =>
        {
            expect(scene.Picture.Contacts).toHaveLength(1);
            expect(scene.Picture.Records[0]).toBe(record);
        });
    });

    test('a first radar split leaves the current target available while its neighbour qualifies', () =>
    {
        const scene = new Scene([
            { Ship: 'trader', Pos: { x: 4_000, y: -400 }, Vel: { x: 0, y: 1 } },
            { Ship: 'trader', Pos: { x: 4_000, y: 400 }, Vel: { x: 0, y: -1 } }
        ], 1);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        scene.Run(849);
        const original = scene.Own.PublishPicture(scene.Time).Tracks[0];
        expect(original.fireControlEligible).toBe(true);
        const selected = visibleSelection(shipView(scene.Own), { kind: 'track', number: original.number });
        scene.Run(80, time =>
        {
            const picture = scene.Own.PublishPicture(time);
            const current = picture.Resolve(original.number, original.reference);
            expect(current?.fireControlEligible).toBe(true);
            expect(visibleSelection(shipView(scene.Own), selected)).toEqual(selected);
        });
        const separate = scene.Own.PublishPicture(scene.Time);
        expect(separate.Tracks).toHaveLength(2);
        expect(separate.Tracks.every(track => track.fireControlEligible)).toBe(true);
    });

    test('two established tracks cross without sharing measurements or changing numbers', () =>
    {
        // Start outside the beam, pass through one cell and leave inside the retention window.
        const scene = new Scene([{ Pos: { x: 4_000, y: -1000 }, Vel: { x: 0, y: 2 } }, { Pos: { x: 4_000, y: 1000 }, Vel: { x: 0, y: -2 } }], 2);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        scene.Run(150);
        const numbers = [scene.Record(0)!.number, scene.Record(1)!.number];
        expect(numbers[0]).not.toBe(numbers[1]);
        let covered = false;
        scene.Run(700, () =>
        {
            expect(rows(scene)).toBe(2);
            expect(scene.Picture.BearingOwners.size).toBe(0);
            if (scene.Time > 400 && scene.Time < 600 && scene.Picture.Records.some(r => !r.rangeHeld)) covered = true;
        });
        expect(covered).toBe(true);
        expect([scene.Record(0)!.number, scene.Record(1)!.number]).toEqual(numbers);
    });

    test('a wide return with a marginal companion cannot reverse a thermal crossing', () =>
    {
        const scene = new Scene([
            { Pos: { x: 4_000, y: -1000 }, Vel: { x: 0, y: 2 }, Ship: 'trader' },
            { Pos: { x: 4_000, y: 1000 }, Vel: { x: 0, y: -2 }, Ship: 'trader' }
        ], 16);
        scene.Order({ kind: 'radar', on: true });
        scene.Run(200);
        const original = scene.Others.map((_, i) => scene.Record(i)!.reference);
        let swept = false;
        scene.Run(200, () =>
        {
            const echoes = scene.Own.Cms.Looks.filter(look => look.Range_km !== null);
            if (scene.Time > 320 && echoes.length)
            {
                expect(echoes).toHaveLength(1);
                swept = true;
            }
            expect(scene.Record(0)!.vel.y).toBeGreaterThan(0);
            expect(scene.Record(1)!.vel.y).toBeLessThan(0);
        });
        expect(swept).toBe(true);
        scene.Run(100);
        expect(rows(scene)).toBe(2);
        scene.Run(400);
        expect(rows(scene)).toBe(2);
        expect(scene.Others.map((_, i) => scene.Record(i)!.reference)).toEqual(original);
    });

    test('the beam goes to the stronger echo, and the selection and the lock stay with the captain', () =>
    {
        const scene = new Scene([{ Pos: { x: 6_205, y: 0 }, Ship: 'swift', Radar: true }, { Pos: { x: 6_405, y: 0 }, Ship: 'trader', Radar: true }], 1);
        scene.Listen({ irst: true, esm: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Order({ kind: 'fireControl', on: true });
        // So far off the search does not tell the type of either. Known for two types, the beam would come back.
        scene.Run(100);
        const [small, large] = [scene.Record(0)!, scene.Record(1)!];
        let selected = visibleSelection(shipView(scene.Own), { kind: 'track', number: small.number });
        // The bridge loop: the selected contact is designated whenever the lock is on another one.
        const follow = (seconds: number): void => scene.Run(seconds, () =>
        {
            const view = shipView(scene.Own);
            selected = visibleSelection(view, selected);
            const order = radarSelectionOrder(view, selected);
            if (order) scene.Order(order);
        });
        // A small hull this far off takes the beam a few dwells more than the three of a certain echo.
        follow(1 + 6 * RadarControls.LockInterval_s(scene.Own.sensors.radar));
        expect(selected?.number).toBe(small.number);
        expect(weaponControls(shipView(scene.Own), selected).tubeFires[0]).toBe(true);
        scene.Others[1].helm.s.pos.x = scene.Others[0].helm.s.pos.x + 0.05;
        follow(90);
        expect(rows(scene)).toBe(2);
        expect(shipView(scene.Own).lock).toBe(small.number);
        expect(selected).toEqual({ kind: 'track', number: small.number, reference: small.reference });
        expect(scene.Own.Cms.FireControl.EchoTrack).toBe(large.number);
        scene.Others[0].helm.s.pos.y = 400;
        follow(30);
        expect(rows(scene)).toBe(2);
        expect(selected?.number).toBe(small.number);
        expect(shipView(scene.Own).lock).toBe(small.number);
        expect(scene.Own.Cms.FireControl.EchoTrack).toBe(large.number);
        expect(scene.Own.sensors.radar.illuminated).toBe(scene.Others[1].id);
        // A precise disputed echo cannot establish its own identity. An independent reply can.
        expect(small.classSure).toBe(true);
        expect(large.classSure).toBeFalsy();
        scene.Others[1].transponder.Switch(true);
        follow(1);
        expect(large).toMatchObject({ classSure: true, classGuess: 'Merchant' });
        expect(large.classGuess).not.toBe(small.classGuess);
        follow(2);
        expect(shipView(scene.Own).lock).toBe(small.number);
        expect(scene.Own.Cms.FireControl.EchoTrack).toBe(small.number);
        expect(scene.Own.sensors.radar.illuminated).toBe(scene.Others[0].id);
    });

    test('the first dwell finds a far target wherever the mark lies on its ellipse', () =>
    {
        for (let seed = 1; seed <= 12; seed++)
        {
            const scene = new Scene([{ Pos: { x: 6_205, y: 0 }, Ship: 'swift' }], seed);
            scene.Listen({});
            scene.Order({ kind: 'radar', on: true });
            scene.Order({ kind: 'fireControl', on: true });
            scene.Run(120);
            scene.Order({ kind: 'lock', track: scene.Record()!.number });
            scene.Run(4 * RadarControls.LockInterval_s(scene.Own.sensors.radar));
            expect(scene.Own.Cms.FireControl.HasSolution, `seed ${seed}`).toBe(true);
        }
    });

    test('a larger echo 30 km behind the target is outside the range gate of the lock', () =>
    {
        const scene = new Scene([{ Pos: { x: 2_860, y: 0 }, Ship: 'swift' }, { Pos: { x: 2_890, y: 0 }, Ship: 'trader' }], 3);
        scene.Listen({ irst: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Order({ kind: 'fireControl', on: true });
        scene.Run(150);
        const { number } = scene.Record(0)!;
        scene.Order({ kind: 'lock', track: number });
        scene.Run(300, () => expect(shipView(scene.Own).lock).toBe(number));
    });

    test.each([374, 4_205])('chaff dropped at %i km takes the beam, and the bridge believes that it holds the ship', distance =>
    {
        const scene = new Scene([{ Pos: { x: distance, y: 0 }, Radar: true }], 9);
        // Bow on a ship returns less than its own fresh chaff.
        scene.Others[0].helm.s.heading = 0;
        scene.Order({ kind: 'radar', on: true });
        scene.Order({ kind: 'fireControl', on: true });
        scene.Run(100);
        const ship = scene.Record()!.number;
        scene.Order({ kind: 'lock', track: ship });
        scene.Run(3 * RadarControls.LockInterval_s(scene.Own.sensors.radar));
        applyOrder(scene.Others[0], { kind: 'chaff' });
        scene.Run(20);
        const cloud = scene.Encounter.environment.objects.find(o => o.id === scene.Own.sensors.radar.illuminated)!;
        expect(cloud?.kind).toBe(eObjectKind.Chaff);
        const decoy = scene.Picture.RecordByKey(cloud.id)!;
        expect(scene.Own.sensors.radar.illuminated).toBe(cloud.id);
        expect(decoy.number).not.toBe(ship);
        expect(shipView(scene.Own).lock).toBe(ship);
        expect(shipView(scene.Own).radar.fireControlReady).toBe(true);
        expect(scene.Own.Cms.FireControl.EchoTrack).toBe(decoy.number);
        expect(scene.Record()?.number).toBe(ship);
        expect(decoy.hull ?? decoy.lastIff ?? decoy.iff ?? null).toBeNull();
    });

    function steal(range: number, releaseBeforeCloud_s = 0, fullPack = false): Scene
    {
        const scene = new Scene([{ Pos: { x: range, y: 0 }, Radar: true }], 9);
        scene.Others[0].helm.s.heading = 0;
        scene.Order({ kind: 'radar', on: true });
        scene.Order({ kind: 'fireControl', on: true });
        scene.Run(100);
        scene.Order({ kind: 'lock', track: scene.Record()!.number });
        scene.Run(3 * RadarControls.LockInterval_s(scene.Own.sensors.radar));
        if (releaseBeforeCloud_s > 0)
        {
            scene.Order({ kind: 'launch', track: scene.Record()!.number, tube: 0 });
            scene.Run(releaseBeforeCloud_s);
        }
        if (!fullPack)
        {
            // Hold the first charge just aft of the beam to isolate one-cloud FCR recovery.
            const draws = [0.3, 0.5];
            scene.Encounter.streams.set(`${scene.Others[0].id}:${eStreamPurpose.Cmee}`, () => draws.shift()!);
        }
        applyOrder(scene.Others[0], { kind: 'chaff' });
        const delay = scene.Others[0].blueprint.cmee.interval_s;
        scene.Run(delay);
        if (!fullPack) scene.Others[0].Cmee.Abort(); // Isolate the transfer back from one cloud.
        scene.Run(20 - delay);
        // The ship leaves its cloud behind.
        scene.Others[0].helm.s = { ...scene.Others[0].helm.s, pos: { x: range + 30, y: 0 }, vel: { x: 1, y: 0 } };
        scene.Run(20);
        return scene;
    }

    test.each([
        { lead: 0, recovered: true, burstAtCloud: false },
        { lead: 310, recovered: true, burstAtCloud: false },
        { lead: 390, recovered: true, burstAtCloud: true },
        { lead: 450, recovered: false, burstAtCloud: true },
    ])('beam recovery and burst at 2400 km, launch lead $lead s', ({ lead, recovered, burstAtCloud }) =>
    {
        const scene = steal(2400, lead);
        const integrity = scene.Others[0].Hull;
        const ship = scene.Record()!.number;
        const control = scene.Own.Cms.FireControl;
        const cloud = scene.Encounter.environment.objects.find(o => o.id === scene.Own.sensors.radar.illuminated)!;
        expect(cloud?.kind).toBe(eObjectKind.Chaff);
        const decoy = scene.Picture.RecordByKey(cloud.id)!;
        expect(control.LockedTrack).toBe(ship);
        expect(control.EchoTrack).toBe(decoy.number);
        expect(scene.Own.sensors.radar.illuminated).toBe(cloud.id);
        if (!lead) scene.Order({ kind: 'launch', track: ship, tube: 0 });
        scene.Run(1);
        const round = scene.Encounter.torpedoes[0];
        expect(round.seekerOn).toBe(true);
        expect(round.trackNumber).toBe(ship);
        expect(round.LastShipUpdate).toBeNull();
        expect(round.SourceTime).toBe(scene.Time);
        const hull = scene.Others[0].helm;
        expect(round.aim).not.toHaveProperty('pos');
        expect(round.mode).toBe(eGuidanceMode.SemiActive);
        expect(round.homing).toBe(cloud.id);
        const startRcs = cloud.rcs;
        let autonomous = false;
        let backOnShip = false;
        for (let i = 0; i < 1000 && !round.Outcome; i++)
        {
            if (!scene.Picture.RecordByKey(cloud.id)?.inert) expect(control.EchoTrack).toBe(decoy.number);
            scene.Run(1);
            if (round.mode === eGuidanceMode.Active)
            {
                expect(round.LastShipUpdate).toBeNull();
                autonomous = true;
            }
            if (autonomous && round.mode === eGuidanceMode.SemiActive && round.homing === scene.Others[0].id)
            {
                expect(round.LastShipUpdate).toBeNull();
                if (!backOnShip) expect(round.SourceTime).toBe(scene.Time);
                backOnShip = true;
            }
        }
        expect(round.Outcome?.kind).toBe(eRoundEnd.Burst);
        expect(cloud.rcs).toBeLessThan(startRcs);
        const miss = (point: { x: number; y: number }) => Math.hypot(round.pos.x - point.x, round.pos.y - point.y);
        expect(autonomous).toBe(recovered);
        expect(backOnShip).toBe(recovered);
        expect(cloud.rcs).toBeGreaterThan(0);
        expect(scene.Time).toBeLessThan(cloud.expires!);
        expect(!!scene.Picture.RecordByKey(cloud.id)?.inert).toBe(recovered);
        expect(control.EchoTrack).toBe(recovered ? ship : decoy.number);
        expect(round.mode).toBe(eGuidanceMode.SemiActive);
        expect(scene.Own.sensors.radar.illuminated).toBe(recovered ? scene.Others[0].id : cloud.id);
        // A late transfer can restore the beam without saving the approach.
        expect(miss(burstAtCloud ? cloud.pos : hull.s.pos)).toBeLessThan(round.FragmentationRadius);
        expect(miss(burstAtCloud ? hull.s.pos : cloud.pos)).toBeGreaterThan(round.FragmentationRadius);
        if (burstAtCloud) expect(scene.Others[0].Hull).toBe(integrity);
        else expect(scene.Others[0].Hull).toBeLessThan(integrity);
    });

    test.each([310, 390, 450])('a complete pack can keep the beam off the ship through burst, launch lead %i s', lead =>
    {
        const scene = steal(2400, lead, true);
        const target = scene.Others[0];
        const integrity = target.Hull;
        const round = scene.Encounter.torpedoes[0];
        const clouds = scene.Encounter.environment.objects.filter(o => o.kind === eObjectKind.Chaff);
        expect(clouds).toHaveLength(target.blueprint.cmee.charges);
        const ids = new Set(clouds.map(c => c.id));
        expect(ids.has(scene.Own.sensors.radar.illuminated!)).toBe(true);
        // The seeker may favour a different cloud in the illuminated sector.
        expect(ids.has(round.homing!)).toBe(true);
        for (let i = 0; i < 1000 && !round.Outcome; i++) scene.Run(1);
        expect(round.Outcome?.kind).toBe(eRoundEnd.Burst);
        expect(target.Hull).toBe(integrity);
        expect(Math.min(...clouds.map(c => Math.hypot(c.pos.x - round.pos.x, c.pos.y - round.pos.y)))).toBeLessThan(round.FragmentationRadius);
    });

    test('a semi-active round goes for the chaff, and the beam returns when the chaff is recognised or the captain orders it', () =>
    {
        // Release while the fresh cloud still holds the beam.
        const scene = steal(800);
        const { FireControl: control } = scene.Own.Cms;
        const cloud = scene.Encounter.environment.objects.find(o => o.id === scene.Own.sensors.radar.illuminated)!;
        expect(cloud?.kind).toBe(eObjectKind.Chaff);
        const ship = scene.Record()!.number;
        expect(scene.Own.sensors.radar.illuminated).toBe(cloud.id);
        expect(control.LockedTrack).toBe(ship);
        scene.Order({ kind: 'launch', track: ship, tube: 0 });
        let homing: number | null = null;
        // Before the cloud is recognised for what it is.
        scene.Run(90, () => { homing = scene.Encounter.torpedoes[0]?.homing ?? homing; });
        expect(homing).toBe(cloud.id);
        const known = (): boolean => !!scene.Picture.RecordByKey(cloud.id)?.inert;
        for (let i = 0; i < 1_200 && !known(); i++) scene.Run(1);
        expect(known()).toBe(true);
        scene.Run(3 * RadarControls.LockInterval_s(scene.Own.sensors.radar));
        expect(control.EchoTrack).toBe(ship);
        expect(scene.Own.sensors.radar.illuminated).toBe(scene.Others[0].id);

        const again = steal(800);
        again.Order({ kind: 'lock', track: null });
        again.Order({ kind: 'lock', track: again.Record()!.number });
        again.Run(20);
        expect(again.Own.sensors.radar.illuminated).toBe(again.Others[0].id);
    });

    test('a full CMS gives up what nobody holds before it refuses a new contact', () =>
    {
        const blueprint = SHIPS.burevestnik;
        expect(blueprint).toBeDefined();
        const scene = new Scene([{ Pos: { x: 3_000, y: 0 } }, { Pos: { x: 0, y: 3_000 } }], 6);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        scene.Run(200);
        expect(scene.Picture.OccupiedSlots).toBe(2);
        scene.Picture.Retain(record => record.number === scene.Record(0)!.number);
        expect(scene.Picture.OccupiedSlots).toBe(1);
        expect(scene.Record(1)).toBeUndefined();
        scene.Run(200);
        expect(scene.Record(1)!.number).toBe(3);
    });
});
