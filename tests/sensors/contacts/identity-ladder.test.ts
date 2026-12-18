import { expect, test } from 'vitest';
import { SHIPS } from '../../../src/sim/blueprints';
import { ChannelPlan } from '../../../src/sim/sensors/ChannelPlan';
import { classifyTrack, type MeasurementContext } from '../../fixtures/measurementClassifier';
import type { HullFile } from '../../../src/sim/sensors/classifier';
import { sightingPicture } from '../picture/fixture';
import { emittedParams, type EmitterEstimate, type Emission } from '../../../src/sim/sensors/emission';
import { eSpectralClass, eEmitterKind, eTrackSource } from '../../../src/sim/sensors/enums';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import { fix, frame, line, OWN, point } from './sample-looks';

const patrol = SHIPS.pike;

function estimate(kind: eEmitterKind, model: Emission, heard: number): EmitterEstimate
{
    return { kind, ...emittedParams(model, { carrier: 0, prf: 0, pulse: 0 }), heard, since: 0, weight: SENSOR_TUNING.esm.maxWeight };
}

function observed()
{
    const picture = sightingPicture(7);
    function update(time: number)
    {
        const state = point(1000, time * 0.3, 0, 0.3);
        const log = frame(time, 10);
        fix(log, 7, state, { accuracy_km: 5 });
        picture.Integrate(log.Looks, time, OWN, () => state);
    }
    const now = 1200;
    for (let t = 0; t <= now; t += 10) update(t);
    const [contact] = picture.Contacts;
    const track = picture.RecordByKey(7)!;
    expect(contact.Confirmed).toBe(true);
    const estimates = [
        estimate(eEmitterKind.Radar, patrol.radar.emission, now),
        estimate(eEmitterKind.Iff, SENSOR_TUNING.iff.interrogator.red, now),
    ];
    const known: HullFile = {
        blueprintId: patrol.id,
        reply: { name: 'Puffin', shipType: patrol.shipType, side: eSide.Red, pennant: 'P72', prefix: eShipTypeCode.PG },
        emitters: estimates.map(({ kind, ...params }) => ({ kind, params })),
    };
    const context: MeasurementContext = { side: eSide.Blue, library: [known], origin: OWN.pos, irst: 0, esm: 0, time: now };
    Object.assign(track, { rcs: 256, rcsLooks: 50, snr: 1000, emitters: estimates });
    return { track, context, now };
}

test.each([false, true])('the shared patch keeps the peak of each heard channel in either order, reverse=%s', reverse =>
{
    const picture = sightingPicture(7);
    const state = point(3000, 10);
    for (const time of [1, 2])
    {
        const log = frame(time);
        const members = [[1, 5, 90], [2, 7, time === 1 ? 30 : 10]];
        for (const [id, channel, snr] of reverse ? members.reverse() : members)
        {
            const params = { carrier_GHz: ChannelPlan.Centre_GHz(channel), prf_kHz: 0, pulse_us: 0, sigma: 0.01 };
            line(log, id, 0, 0.01, { emitter: eEmitterKind.Equipment, snr, params });
        }
        picture.Integrate(log.Looks, time, OWN, () => state);
        expect(picture.Records).toHaveLength(1);
        const heard = picture.Records[0].heardSpectrum!;
        expect(heard.Snr[5]).toBe(90);
        expect(heard.Snr[7]).toBe(30);
        expect(heard.Snr[9]).toBe(0);
    }
});

test('recent activity cannot reinterpret a channel peak retained from another phase of the game', () =>
{
    const { track, context, now } = observed();
    const old = now - SENSOR_TUNING.ir.smoothing_s - 1;
    const equipment = [5, 7].map(channel => ({
        kind: eEmitterKind.Equipment, carrier_GHz: ChannelPlan.Centre_GHz(channel),
        prf_kHz: 0, pulse_us: 0, snr: channel, weight: 1, since: old, heard: old,
    }));
    track.emitters = equipment;
    track.spectra = { [eSpectralClass.Ntr]: 6 };
    track.sourceSeen[eTrackSource.Infrared] = now;
    track.plumeAt = old;
    classifyTrack(track, context);
    const coasting = track.posterior;
    expect(track.clues).not.toContain('IR drive');
    track.plumeAt = now;
    classifyTrack(track, context);
    expect(track.clues).toContain('IR drive');
    expect(track.posterior).toEqual(coasting);
    track.sourceSeen[eTrackSource.Infrared] = old;
    track.plumeAt = old;
    classifyTrack(track, context);
    expect(track.posterior).toEqual(coasting);
});

test('a nonpositive estimate cannot publish a negative size or impersonate a small object', () =>
{
    const { track, context } = observed();
    track.rcs = -500;
    classifyTrack(track, context);
    const uncertain = track.posterior;
    expect(track.clues?.some(text => text.startsWith('RCS '))).toBe(false);
    track.rcs = undefined;
    classifyTrack(track, context);
    expect(track.posterior).toEqual(uncertain);
});
