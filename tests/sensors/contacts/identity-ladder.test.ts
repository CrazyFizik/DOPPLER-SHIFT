import { expect, test } from 'vitest';
import { SHIPS } from '../../../src/sim/blueprints';
import { ChannelPlan } from '../../../src/sim/sensors/ChannelPlan';
import { classifyTrack, type MeasurementContext } from '../../fixtures/measurementClassifier';
import type { IHullFile } from '../../../src/sim/sensors/identity/ContactIdentity';
import { createPicture } from '../picture/fixture';
import { Emission, type IEmitterEstimate, type IEmission } from '../../../src/sim/sensors/signals/Emission';
import { eSpectralClass, eEmitterKind, eTrackSource } from '../../../src/sim/sensors/enums';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import { fix, frame, line, OWN, point } from './sample-looks';

const patrol = SHIPS.pike;

function estimate(kind: eEmitterKind, model: IEmission, heard: number): IEmitterEstimate
{
    return { kind, ...Emission.Transmit(model, { carrier: 0, prf: 0, pulse: 0 }), heard, since: 0, weight: SensorTuning.esm.maxWeight };
}

function observed()
{
    const picture = createPicture(7);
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
        estimate(eEmitterKind.Iff, SensorTuning.iff.interrogator.red, now),
    ];
    const known: IHullFile = {
        blueprintId: patrol.id,
        reply: { name: 'Puffin', shipType: patrol.shipType, side: eSide.Red, pennant: 'P72', prefix: eShipTypeCode.PG },
        emitters: estimates.map(({ kind, ...params }) => ({ kind, params })),
    };
    const context: MeasurementContext = { side: eSide.Blue, library: [known], origin: OWN.pos, irst: 0, esm: 0, time: now };
    Object.assign(track, { rcs: 256, rcsLooks: 50, snr: 1000, emitters: estimates });
    return { track, context, now };
}

test.each([false, true])('two emitters on one line each keep the peak of their own channel in either order, reverse=%s', reverse =>
{
    const picture = createPicture(7);
    const state = point(3000, 10);
    for (const time of [1, 2, 3, 4])
    {
        const log = frame(time);
        // Peak arrives at confirmation (time = 3); earlier TEN looks (1..2) never accumulate identity state.
        const members = [[1, 5, 90], [2, 7, time === 3 ? 30 : 10]];
        for (const [id, channel, snr] of reverse ? members.reverse() : members)
        {
            const params = { carrier_GHz: ChannelPlan.Centre_GHz(channel), prf_kHz: 0, pulse_us: 0, sigma: 0.01 };
            line(log, id, 0, 0.01, { emitter: eEmitterKind.Equipment, snr, params });
        }
        picture.Integrate(log.Looks, time, OWN, () => state);
        if (time < 3) continue;
        // Two sources on one line stay two contacts, and each remembers its own peaks.
        const heard = { Snr: [1, 2].map(id => picture.Contacts.find(c => c.Source === id)!.Publisher.Record.heardSpectrum!.Snr) };
        expect([heard.Snr[0][5], heard.Snr[0][7], heard.Snr[0][9]]).toEqual([90, 0, 0]);
        expect([heard.Snr[1][5], heard.Snr[1][7], heard.Snr[1][9]]).toEqual([0, 30, 0]);
    }
});

test('recent activity cannot reinterpret a channel peak retained from another phase of the game', () =>
{
    const { track, context, now } = observed();
    const old = now - SensorTuning.ir.smoothing_s - 1;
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
