import { describe, expect, test } from 'vitest';
import { drawTracks } from '../../../src/render/tracks';
import { eEmitterKind, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, rangedTrack } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { fix, frame, line, OWN, point } from './sample-looks';

function emptyShip()
{
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
    // Bind the ship's own picture to its encounter stream before supplying test observations.
    stepEncounter(createEncounter(1, [ship]), 1);
    expect(ship.sensors.contacts.Records).toHaveLength(0);
    return ship;
}

describe('contact picture', () =>
{
    test('CLEAR removes stale positions and their references, then a returning observation starts afresh', () =>
    {
        const ship = emptyShip();
        const picture = ship.sensors.contacts;
        const end = 660;
        const subjects = [point(3_000), point(4_000)];
        function sample(t: number, both: boolean)
        {
            const log = frame(t, 10);
            fix(log, 2, subjects[0]);
            if (both) fix(log, 3, subjects[1]);
            picture.Integrate(log.Looks, t, OWN, id => subjects[id - 2]);
        }
        for (let t = 10; t <= end; t += 10) sample(t, t <= 300);
        const held = picture.RecordByKey(2)!;
        const memory = picture.RecordByKey(3)!;
        expect(held.status).toBe(eTrackStatus.Confirmed);
        expect(memory.status).toBe(eTrackStatus.Coasting);
        applyOrder(ship, { kind: 'clearMemory' }, end);
        expect(picture.Records).toEqual([held]);
        expect(rangedTrack(ship, held.number)).toBe(held);
        expect(rangedTrack(ship, memory.number)).toBeUndefined();
        expect(picture.Records.some(row => row.reference === memory.reference)).toBe(false);
        sample(end + 10, true);
        sample(end + 20, true);
        expect(picture.RecordByKey(3)).toBeUndefined();
        sample(end + 30, true);
        const returned = picture.RecordByKey(3)!;
        expect(returned.reference).toBeGreaterThan(memory.reference);
        expect(picture.Records.some(row => row.reference === memory.reference)).toBe(false);
    });

    function plotLabels(view: ReturnType<typeof shipView>): string[]
    {
        const labels: string[] = [];
        const canvas = new Proxy({ globalAlpha: 1, fillText: (text: string) => labels.push(text) }, {
            get: (object, key) => Reflect.get(object, key) ?? (() => {}),
        }) as unknown as CanvasRenderingContext2D;
        drawTracks(canvas, { center: { x: 0, y: 0 }, kmPerPx: 10, widthPx: 800, heightPx: 600, followOffset: null },
            view, null, { echoes: false, vectors: false });
        return labels;
    }

    test.each([false, true])('equipment does not refresh an inactive JAM label, with measured parameters=%s', parameters =>
    {
        const ship = emptyShip();
        const picture = ship.sensors.contacts;
        const subject = point(1_000);
        function sample(t: number, emitter: eEmitterKind)
        {
            const log = frame(t);
            fix(log, 2, subject);
            line(log, 2, 0, 0.001, { emitter, snr: 100,
                ...(parameters ? { params: { carrier_GHz: 1, prf_kHz: 0, pulse_us: 0, sigma: 0.1 } } : {}) });
            picture.Integrate(log.Looks, t, OWN, () => subject);
            return shipView(ship, undefined, t);
        }
        for (let t = 1; t < 30; t++) sample(t, eEmitterKind.Jammer);
        const live = sample(30, eEmitterKind.Jammer);
        const [contact] = picture.Records;
        expect(live.tracks).toHaveLength(1);
        expect(live.tracks[0].activeEmitters).toContain(eEmitterKind.Jammer);
        expect(plotLabels(live)).toContain('T01 JAM');
        const quiet = sample(130, eEmitterKind.Equipment);
        expect(contact.emitter).toBe(eEmitterKind.Jammer);
        expect(quiet.tracks[0].sources).toContain(eTrackSource.Esm);
        expect(quiet.tracks[0].activeEmitters).not.toContain(eEmitterKind.Jammer);
        const labels = plotLabels(quiet);
        expect(labels).toContain('T01');
        expect(labels.some(label => label.includes('JAM'))).toBe(false);
        if (parameters) expect(contact.emitters?.some(emitter => emitter.kind === eEmitterKind.Jammer)).toBe(true);
        const later = sample(1_831, eEmitterKind.Equipment);
        expect(contact.emitter).toBe(eEmitterKind.Equipment);
        expect(later.tracks[0].activeEmitters).not.toContain(eEmitterKind.Jammer);
        expect(plotLabels(later).some(label => label.includes('JAM'))).toBe(false);
    });
});
