import { describe, expect, test } from 'vitest';
import { TICKS_PER_SECOND } from '../../../src/sim/clock';
import { visibleSelection } from '../../../src/game/contactSelection';
import { eTrackStatus } from '../../../src/sim/sensors/enums';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide, eStandardIdentity } from '../../../src/sim/ship/enums';
import { iffReply } from '../../../src/sim/ship/registry';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { SpectrumHistory } from '../../../src/ui/SpectrumHistory';
import { equipmentReadings } from '../../../src/ui/equipmentReadings';
import { fix, frame, line, OWN, point } from '../contacts/sample-looks';
import { sightingPicture } from './fixture';

describe('contact picture', () =>
{
    test('a partial split retires the anonymous selection, number, name and spectrum frame', () =>
    {
        const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
        stepEncounter(createEncounter(5, [ship]), 1);
        const picture = ship.sensors.contacts;
        const history = new SpectrumHistory();
        const sample = (time: number, joined: boolean) =>
        {
            const log = frame(time);
            const positions = [point(1_000), point(1_000.1), joined ? point(1_000.2) : point(0, 2_000)];
            positions.forEach((state, i) => fix(log, i + 2, state));
            if (joined && time >= SENSOR_TUNING.tracker.radarVisits) line(log, 4, 0, 0.001, {
                snr: 100, params: { carrier_GHz: 9.4, prf_kHz: 1, pulse_us: 20, sigma: 0.01 },
            });
            picture.Integrate(log.Looks, time, OWN, id => positions[id - 2]);
            ship.helm.timeTicks = time * TICKS_PER_SECOND;
            history.Observe(shipView(ship, null, time));
        };
        for (let t = 1; t <= 20; t++) sample(t, true);
        const [group] = picture.Records;
        expect(group.nContacts).toBe(3);
        const used = () => Object.fromEntries(equipmentReadings(ship.units.avionics.cms, ship, shipView(ship))).USED;
        expect(used()).toBe(1);
        expect(history.Best(group.reference)?.Strength).toBe(100);
        const selection = visibleSelection(shipView(ship, null, 20), { kind: 'track', number: group.number });
        expect(selection?.reference).toBe(group.reference);
        // An attributable reply received by this row in the CMS pass.
        group.iff = group.lastIff = iffReply(ship.identity);
        for (let t = 21; t <= 60; t++) sample(t, false);
        expect(picture.Records.map(record => record.nContacts).sort()).toEqual([1, 2]);
        expect(used()).toBe(2);
        expect(picture.RecordByNumber(group.number)).toBeUndefined();
        expect(visibleSelection(shipView(ship, null, 60), selection)).toBeNull();
        expect(history.Best(group.reference)).toBeUndefined();
        for (const row of picture.BridgeRecords)
        {
            expect(row.reference).not.toBe(group.reference);
            expect(row.iff ?? row.lastIff).toBeUndefined();
            expect(history.Best(row.reference)).toBeUndefined();
        }
    });
});

test.each(['coast', 'noisy', 'displaced', 'lost', 'merge'])('a signed reply belongs to an unbroken association (%s)', path =>
{
    const picture = sightingPicture(8);
    const ally = createSpaceShip(2, { side: eSide.Blue, hullNumber: 12 }, new PlayerHelm());
    const observe = (time: number, distances: number[], answers = false) =>
    {
        const log = frame(time);
        // A noisy first plot is compatible with the projected point even with a large residual.
        const noisy = path === 'noisy' && time === 361;
        distances.forEach((d, index) => fix(log, index + 2, point(noisy ? d + 50 : d), noisy ? { errAlong: 50 } : {}));
        picture.Integrate(log.Looks, time, OWN, id => point(distances[id - 2]));
        for (const track of picture.Tracks)
        {
            track.AcceptReply(answers && track.Record.key === ally.id
                ? { Source: ally.id, Reply: iffReply(ally.identity) }
                : distances.length ? null : undefined, time);
            track.Identify({ side: eSide.Blue, time, library: [] });
        }
        return picture.RecordByKey(ally.id)!;
    };
    for (let t = 1; t <= 60; t++) observe(t, [1000], true);
    const first = picture.RecordByKey(ally.id)!;
    expect(first.identity).toBe(eStandardIdentity.Friend);
    let time = 60;
    if (path === 'merge')
    {
        for (let i = 0; i < 20; i++) observe(++time, [1000, 1000.1]);
        const joined = picture.RecordByKey(ally.id)!;
        expect(joined.nContacts).toBe(2);
        expect(joined.lastIff).toBeUndefined();
        expect(joined.identity).not.toBe(eStandardIdentity.Friend);
    }
    else
    {
        time += path === 'lost' ? SENSOR_TUNING.tracker.lost_s + 1 : 300;
        const remembered = observe(time, []);
        expect(remembered.status).toBe(path === 'lost' ? eTrackStatus.Lost : eTrackStatus.Coasting);
        expect(remembered.identity).toBe(eStandardIdentity.Friend);
        expect(remembered.iff).toBeUndefined();
        expect(remembered.lastIff?.pennant).toBe(ally.identity.pennant);
    }
    const fixes = path === 'merge' ? [1000, 2000] : [path === 'displaced' ? 5100 : 1000];
    for (let i = 0; i < 20; i++) observe(++time, fixes);
    const back = picture.RecordByKey(ally.id)!;
    expect(back.reference).toBe(first.reference);
    expect(back.status).toBe(eTrackStatus.Confirmed);
    const continuous = path === 'coast' || path === 'noisy';
    expect(back.identity).toBe(continuous ? eStandardIdentity.Friend : eStandardIdentity.Unknown);
    expect(back.lastIff?.pennant).toBe(continuous ? ally.identity.pennant : undefined);
    expect(observe(++time, fixes, true).identity).toBe(eStandardIdentity.Friend);
});

test.each([false, true])('a three-way split follows the measured radar echo between dwells, directed return %s', directed =>
{
    const picture = sightingPicture(7);
    const sample = (time: number, joined: boolean, lock: number | null) =>
    {
        const log = frame(time, 10);
        const points = [point(1000), point(1000.1), joined ? point(1000.2) : point(0, 2000)];
        points.forEach((state, i) => fix(log, i + 2, state, { snr: [500, 1500, 900][i] }));
        // A strong radio signal is not a radar echo. A directed observation can pick a
        // different member from the search set. No new dwell is due on the split itself.
        line(log, 2, 0, 0.001, { snr: 1e6 });
        if (time === 20 && directed) fix(log, 4, points[2], { lock: true, snr: 700 });
        return picture.Integrate(log.Looks, time, OWN, id => points[id - 2], [], lock);
    };
    for (let time = 1; time < 20; time++) sample(time, true, null);
    expect(picture.BridgeRecords).toHaveLength(1);
    const [group] = picture.Records;
    expect(group.nContacts).toBe(3);
    expect(sample(20, true, group.number)).toBe(group.number);
    const next = sample(21, false, group.number);
    expect(picture.BridgeRecords).toHaveLength(2);
    expect(picture.RecordByNumber(group.number)).toBeUndefined();
    const held = picture.RecordByKey(directed ? 4 : 3)!;
    expect(next).toBe(held.number);
    expect(held.reference).not.toBe(group.reference);
    expect(held.nContacts).toBe(directed ? 1 : 2);
});

test('when a locked group frees the last slot, its strongest echo receives that slot on split', () =>
{
    const picture = sightingPicture(7, undefined, 1);
    const sample = (time: number, joined: boolean, lock: number | null) =>
    {
        const log = frame(time, 10);
        const points = [point(1000), joined ? point(1000.1) : point(0, 2000)];
        fix(log, 2, points[0], { snr: 500 });
        fix(log, 3, points[1], { snr: 1500 });
        return picture.Integrate(log.Looks, time, OWN, id => points[id - 2], [], lock);
    };
    for (let time = 1; time <= 20; time++) sample(time, true, null);
    const [group] = picture.Records;
    expect(group.nContacts).toBe(2);
    picture.SetReservations(new Set([group.number]));
    const next = sample(21, false, group.number);
    expect(picture.OccupiedSlots).toBe(1);
    expect(picture.RecordByNumber(group.number)).toBeUndefined();
    expect(picture.RecordByKey(2)).toBeUndefined();
    expect(picture.RecordByKey(3)?.number).toBe(next);
    expect(next).not.toBeNull();
});

test.each([false, true])('an old group at capacity yields one slot unless reserved (%s)', reserved =>
{
    const picture = sightingPicture(4, undefined, 1);
    for (let t = 1; t <= 60; t++)
    {
        const log = frame(t);
        fix(log, 2, point(1_000));
        fix(log, 3, point(1_000.1));
        picture.Integrate(log.Looks, t, OWN, id => point(id === 2 ? 1_000 : 1_000.1));
    }
    const [group] = picture.Records;
    expect(group.nContacts).toBe(2);
    for (let time = 61; time <= 70; time++) picture.Integrate([], time, OWN, () => undefined);
    picture.Integrate([], 61 + SENSOR_TUNING.tracker.lost_s, OWN, () => undefined);
    expect(group.status).toBe(eTrackStatus.Lost);
    if (reserved) picture.SetReservations(new Set([group.number]));
    for (let t = 0; t < 2; t++)
    {
        const time = 62 + SENSOR_TUNING.tracker.lost_s + t;
        const log = frame(time);
        fix(log, 4, point(0, 2_000));
        picture.Integrate(log.Looks, time, OWN, () => point(0, 2_000));
        expect(picture.Records).toHaveLength(1);
        expect(picture.RecordByNumber(group.number)).toBe(reserved ? group : undefined);
        expect(picture.RecordByKey(2)).toBe(reserved ? group : undefined);
        expect(picture.RecordByKey(3)).toBe(reserved ? group : undefined);
        expect(picture.RecordByKey(4)?.number).toBe(reserved ? undefined : group.number + 1);
    }
    picture.Retain(() => false);
    expect(picture.BridgeRecords).toHaveLength(0);
    expect(picture.BearingOwners.size).toBe(0);
    expect(picture.RecordByKey(2)).toBeUndefined();
    expect(picture.RecordByKey(3)).toBeUndefined();
});

test('a shared CMS row uses the live member for status when the older host coasts', () =>
{
    const picture = sightingPicture(11);
    const states = [point(1_000), point(1_000.1)];
    for (let time = 0; time < 80; time++)
    {
        const log = frame(time);
        if (time < 70) fix(log, 2, states[0]);
        fix(log, 3, states[1]);
        const reports = time < 79 ? [] : [{ Source: 3, Report: { Time: time, Pos: states[1].pos, Vel: states[1].vel } }];
        picture.Integrate(log.Looks, time, OWN, id => states[id - 2], reports);
    }
    expect(picture.Tracks).toHaveLength(1);
    const track = picture.Tracks[0];
    expect(track.Record.key).toBe(2);
    expect(picture.Contacts.find(contact => contact.Source === 2)?.Status).toBe(eTrackStatus.Coasting);
    expect(picture.RecordByKey(3)).toBe(track.Record);
    expect(track.Record.status).toBe(eTrackStatus.Confirmed);
    expect(track.LastReport).toBe(79);
    expect(track.Status).toBe(track.Record.status);
});

test('a partial split borrows a surviving number on the first pass, without a one-frame replacement', () =>
{
    const picture = sightingPicture(7);
    const sample = (time: number, positions: number[]) =>
    {
        const log = frame(time);
        const states = positions.map(x => point(x));
        states.forEach((state, index) => fix(log, index + 2, state));
        picture.Integrate(log.Looks, time, OWN, id => states[id - 2]);
    };
    sample(0, [1_000, 1_000.1, 2_000]);
    const firstPatch = picture.RecordByKey(2)!;
    const known = picture.RecordByKey(4)!;
    expect(firstPatch.number).toBeLessThan(known.number);
    sample(1, [1_000, 1_000.1, 1_000.2]);
    const expanded = picture.RecordByKey(4)!;
    expect(expanded.number).toBe(firstPatch.number);
    expect(expanded.reference).not.toBe(firstPatch.reference);
    expect(picture.BearingOwners.get(firstPatch.reference)).toBe(expanded.reference);
    sample(2, [1_000, 2_000, 1_000.2]);
    const remaining = picture.RecordByKey(2)!;
    expect(remaining.number).toBe(known.number);
    expect(remaining.reference).not.toBe(known.reference);
    expect(picture.RecordByNumber(firstPatch.number)).toBeUndefined();
    expect(picture.BearingOwners.has(firstPatch.reference)).toBe(false);
    sample(3, [1_000, 2_000, 1_000.2]);
    expect(picture.RecordByKey(2)).toBe(remaining);
});

test('a selected pair survives a temporary third point while the larger group keeps its own statements', () =>
{
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    stepEncounter(createEncounter(5, [ship]), 1);
    const picture = ship.sensors.contacts;
    const sample = (time: number, x: readonly number[]) =>
    {
        const log = frame(time);
        x.forEach((value, index) => fix(log, index + 2, point(value)));
        picture.Integrate(log.Looks, time, OWN, id => point(x[id - 2]));
    };
    for (let t = 1; t <= 10; t++) sample(t, [1000, 1000.1]);
    const pair = picture.RecordByKey(2)!;
    expect(pair.nContacts).toBe(2);
    const selected = visibleSelection(shipView(ship, null, 10), { kind: 'track', number: pair.number });
    expect(selected?.reference).toBe(pair.reference);
    for (let t = 11; t <= 20; t++) sample(t, [1000, 1000.1, 1000.2]);
    const combined = picture.RecordByKey(2)!;
    expect(combined.nContacts).toBe(3);
    expect(combined.number).toBe(pair.number);
    const shared = shipView(ship, null, 20);
    const temporary = visibleSelection(shared, { kind: 'track', number: combined.number });
    const held = visibleSelection(shared, selected);
    expect(held).toEqual(selected);
    combined.iff = combined.lastIff = iffReply(ship.identity);
    for (let t = 21; t <= 40; t++) sample(t, [1000, 1000.1, 2000]);
    const restored = picture.RecordByKey(2)!;
    expect(restored.nContacts).toBe(2);
    expect(restored.number).toBe(pair.number);
    expect(restored.reference).toBe(pair.reference);
    expect(restored.createdAt).toBe(pair.createdAt);
    expect(restored.iff ?? restored.lastIff).toBeUndefined();
    const split = shipView(ship, null, 40);
    expect(visibleSelection(split, held)).toEqual(selected);
    expect(visibleSelection(split, temporary)).toBeNull();
    expect(picture.RecordByKey(4)!.number).not.toBe(pair.number);
});
