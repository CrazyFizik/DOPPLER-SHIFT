import { expect, test } from 'vitest';
import { commandView, shipView } from '../../../src/sim/ship/view';
import { Scene } from '../contact/scene';
import { TrackProjection } from '../../../src/sim/ship/TrackProjection';
import { eShipType, eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import type { ContactRecord } from '../../../src/sim/sensors/picture/ContactRecord';
import { eTrackMode, eTrackStatus } from '../../../src/sim/sensors/enums';

const noBeams = { eligible: false, hostileAction: false, searchOn: false };

function publication(): ContactRecord
{
    return {
        number: 4, reference: 7, key: 99, nContacts: 1, publishedAt: 20, lastUpdate: 18, createdAt: 5,
        status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking,
        pos: { x: 10, y: 30 }, vel: { x: 2, y: 1 }, origin: { x: 0, y: 0 },
        sources: [], sourceSeen: {}, bearing: 0, motionKnown: true, uncertainty: 1,
        errAlong: 1, errCross: 1, velocityVariance: 4, gateError: 1,
        radial: 0, lastRange: 18, lastBearing: 18, updates: 2, clues: ['test'],
    };
}

test('a station keeps the coordinates and identity of its own frame', () => {
    const record = publication();
    const reply = { name: 'First', pennant: '01', side: eSide.Neutral, shipType: eShipType.Merchant, prefix: eShipTypeCode.MS };
    record.iff = record.lastIff = record.hull = reply;
    record.claim = { time: 18, reply };
    const frame = TrackProjection.Create(record, 20, noBeams);
    expect(frame.pos).not.toBe(record.pos);
    expect(frame.age).toBe(2);
    expect(frame.recordAge).toBe(15);
    expect(frame.observedAt).toBe(18);
    expect(frame.rangedAt).toBe(18);
    reply.name = 'Later';
    record.clues!.push('next');
    expect(frame.clues).toEqual(['test']);
    for (const label of [frame.iff, frame.lastIff, frame.hull, frame.claim?.reply]) expect(label?.name).toBe('First');
    expect(frame).not.toHaveProperty('key');
    expect(frame).not.toHaveProperty('posterior');
});

test('a datum retains the last area while a live point advances', () => {
    const point = publication();
    const datum = { pos: { x: 2, y: 3 }, radius: 8 };
    const frame = TrackProjection.Create({ ...point, mode: eTrackMode.Datum, datum }, 25, noBeams);
    expect(TrackProjection.Create(point, 25, noBeams).pos).toEqual({ x: 20, y: 35 });
    datum.pos.x = 500;
    expect(frame.pos).toEqual({ x: 2, y: 3 });
    expect(frame.uncertainty).toBe(8);
    expect(frame.mature).toBe(false);
});

test('the captain shares the published tracks while the bridge owns its display fields', () =>
{
    const scene = new Scene([{ Pos: { x: 1000, y: 0 }, Vel: { x: 0.4, y: 0.1 } }]);
    scene.Listen({});
    scene.Order({ kind: 'radar', on: true });
    scene.Run(90);

    const picture = scene.Own.PublishPicture(scene.Time);
    const captain = commandView(scene.Own, picture);
    const bridge = shipView(scene.Own, null, scene.Time);
    expect(captain.tracks).toBe(picture.Tracks);
    expect(bridge).toMatchObject(captain);
    expect(bridge.tracks[0].pos).toBeTruthy();
    expect(bridge.tracks[0]).not.toBe(picture.Tracks[0]);
    expect(Object.isFrozen(picture.Tracks[0])).toBe(true);
    expect(Object.isFrozen(bridge.tracks[0])).toBe(false);
    bridge.tracks[0].radialDisplay = null;
    expect(captain.tracks[0].radialDisplay).toBeUndefined();
});
