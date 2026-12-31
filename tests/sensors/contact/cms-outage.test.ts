import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { expect, test } from 'vitest';
import { eTrackMode, eTrackStatus } from '../../../src/sim/sensors/enums';
import { applyUnitConsequences, toggleUnit } from '../../../src/sim/ship/damage';
import { commandView, shipView } from '../../../src/sim/ship/view';
import { Scene } from './scene';

function acquired()
{
    const scene = new Scene([{ Pos: { x: 1000, y: 0 }, Vel: { x: 0.4, y: 0.1 } }]);
    scene.Listen({});
    scene.Order({ kind: 'radar', on: true });
    scene.Run(90);
    expect(scene.Record()?.pos).toBeTruthy();
    scene.Order({ kind: 'radar', on: false });
    return scene;
}

test.each([1, 1 / 60])('a disabled CMS publishes nothing and cannot coast on a cached fix at step %f', dt =>
{
    const scene = acquired();
    const { Own: own, Picture: picture, Encounter: world } = scene;
    const { number, reference, lastUpdate } = scene.Record()!;
    toggleUnit(own, own.Cms);
    const blank = own.PublishPicture(scene.Time);
    expect(blank.Tracks).toEqual([]);
    expect(commandView(own, blank)).toMatchObject({ cmsAvailable: false, lock: null, tracks: [] });
    expect(shipView(own).tracks).toEqual([]);
    expect(picture.RecordByNumber(number)).toBeUndefined();
    expect(scene.Record()).toBeUndefined();
    expect(picture.BearingOwners.size).toBe(0);
    expect(picture.Preliminary).toEqual([]);
    for (let i = 0; i < 2 / dt; i++) world.Step(dt);
    const copy = world.Clone(() => ({ orders: () => [] }));
    for (const branch of [world, copy])
    {
        const ship = branch.FindShip(own.id)!;
        expect(ship.sensors.contacts.Records).toEqual([]);
        toggleUnit(ship, ship.Cms);
        branch.Step(dt);
        const row = ship.sensors.contacts.RecordByNumber(number);
        expect(row).toMatchObject({ reference, lastUpdate, mode: eTrackMode.Lost, status: eTrackStatus.Lost,
            pos: null, motionKnown: false, bearingAvailable: false, hasBearingHistory: false, vel: { x: 0, y: 0 }, sources: [] });
        expect(row?.radialReading).toBeUndefined();
        expect(row?.datum).toBeUndefined();
        expect(ship.Cms.Defence).toEqual([]);
        expect(ship.PublishPicture(scene.Time + 2 + dt).Lock).toBeNull();
    }
});

test('damage followed by a clean thermal bearing cannot restore the former range or course', () =>
{
    const scene = acquired();
    const { Own: own } = scene;
    const { reference, number } = scene.Record()!;
    own.Cms.ApplyFault(5);
    applyUnitConsequences(own);
    expect(scene.Picture.Records).toEqual([]);
    scene.Run(8);
    expect(scene.Record()?.mode).toBe(eTrackMode.Lost);
    scene.Listen({ irst: true });
    scene.Run(30);
    const row = scene.Record()!;
    expect(row).toMatchObject({ number, reference, pos: null, motionKnown: false, bearingAvailable: true });
    expect(row.lastBearing).toBeGreaterThan(98);
    expect(row.lastRange).toBe(-Infinity);
    expect(own.Cms.Defence).toEqual([]);
    scene.Order({ kind: 'radar', on: true });
    scene.Run(60);
    expect(scene.Record()?.pos).toBeTruthy();
    expect(scene.Record()?.reference).toBe(reference);
});

test('another shutdown does not restart the retention clock and the old lifetime cannot receive a new echo', () =>
{
    const scene = acquired();
    const { Own: own } = scene;
    const { reference } = scene.Record()!;
    const start = scene.Time;
    own.Cms.SetSwitchedOff(true);
    scene.Run(2);
    own.Cms.SetSwitchedOff(false);
    scene.Run(1);
    expect(scene.Record()?.lostAt).toBe(start);
    own.Cms.SetSwitchedOff(true);
    scene.Run(CmsTuning.Retention_s - 4);
    own.Cms.SetSwitchedOff(false);
    scene.Run(1);
    expect(scene.Time).toBe(start + CmsTuning.Retention_s);
    expect(scene.Record()).toBeUndefined();
    scene.Order({ kind: 'radar', on: true });
    scene.Run(60);
    expect(scene.Record()?.reference).toBeGreaterThan(reference);
});

test('a tentative detection never reserves a contact through an outage', () =>
{
    const scene = new Scene([{ Pos: { x: 500, y: 0 } }]);
    scene.Listen({});
    scene.Order({ kind: 'radar', on: true });
    while (!scene.Contact() && scene.Time < 30) scene.Run(1);
    expect(scene.Contact()?.Confirmed).toBe(false);
    const first = scene.Contact()!.Reference;
    scene.Own.Cms.SetSwitchedOff(true);
    scene.Run(1);
    scene.Own.Cms.SetSwitchedOff(false);
    scene.Run(1);
    expect(scene.Record()).toBeUndefined();
    scene.Run(60);
    expect(scene.Record()?.reference).toBeGreaterThan(first);
});
