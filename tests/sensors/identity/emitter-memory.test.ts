import { expect, test } from 'vitest';
import { eEmitterKind, eTrackSource } from '../../../src/sim/sensors/enums';
import { IdentityFeatures } from '../../../src/sim/sensors/identity/IdentityFeatures';
import type { ReceiverEvidence } from '../../../src/sim/sensors/picture/ContactRecord';
import { EmitterActivity } from '../../../src/sim/sensors/picture/EmitterActivity';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';

const memory = SensorTuning.esm.emitterMemory_s;
const { Radar, Equipment, Iff } = eEmitterKind;

test('a fading transmitter keeps its priority up to its last remembered second', () =>
{
    const track: ReceiverEvidence = {
        emitter: Radar, emitterSeen: { [Radar]: 5, [Equipment]: 10, [Iff]: 20 }, sourceSeen: {},
    };
    IdentityFeatures.ForgetEmitters(track, memory + 5);
    expect(track.emitter).toBe(Radar);
    expect(EmitterActivity.Emitters(track, memory + 5)).toEqual([]);
    IdentityFeatures.ForgetEmitters(track, memory + 6);
    expect(track.emitter).toBe(Equipment);
    expect(track.emitterSeen).toEqual({ [Equipment]: 10, [Iff]: 20 });
    IdentityFeatures.ForgetEmitters(track, memory + 11);
    expect(track.emitter).toBe(Iff);
    IdentityFeatures.ForgetEmitters(track, memory + 21);
    expect(track.emitter).toBeUndefined();
});

test('one activity cue survives as long as any measured tone of that kind', () =>
{
    const tone = { kind: Equipment, carrier_GHz: 1.2, prf_kHz: 2, pulse_us: 4, weight: 1, since: 1 };
    const track: ReceiverEvidence = {
        emitter: Equipment, sourceSeen: {}, emitterSeen: { [Equipment]: 5 },
        emitters: [{ ...tone, heard: 3 }, { ...tone, heard: 8 }],
    };
    expect(EmitterActivity.KindsSince(track, 1)).toEqual([Equipment]);
    IdentityFeatures.ForgetEmitters(track, memory + 6);
    expect(track.emitters).toHaveLength(1);
    expect(track.emitter).toBe(Equipment);
    IdentityFeatures.ForgetEmitters(track, memory + 9);
    expect(track.emitter).toBeUndefined();
    expect(EmitterActivity.KindsSince({ emitter: Radar, sourceSeen: { [eTrackSource.Esm]: 3 } }, 3)).toEqual([Radar]);
});
