import { expect, test } from 'vitest';
import { classifyTrack, type MeasurementContext } from '../../fixtures/measurementClassifier';
import { eBearingSensor, eTrackMode, eTrackStatus } from '../../../src/sim/sensors/enums';
import { createPicture } from '../picture/fixture';
import { InfraredAbsence } from '../../fixtures/InfraredAbsence';
import { fix, frame, line, OWN, point } from '../contacts/sample-looks';
import { eSide } from '../../../src/sim/ship/enums';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';

const origin = { x: 0, y: 0 };
const online = { effectiveness: 1, heading: 0, throttle: 0 };
const context: MeasurementContext = { side: eSide.Blue, library: [], time: 1_200, origin, irst: 1, esm: 0 };

/** A mature ranged contact built from radar while no IR opportunities have been reported. */
function held() {
  const picture = createPicture(7);
  // Inside the reach where the IRST would see the dimmest ship's radiators.
  const state = point(400);
  for (let time = 0; time <= 1_200; time += 10) {
    const log = frame(time, 10);
    fix(log, 7, state);
    picture.Integrate(log.Looks, time, OWN, () => state);
  }
  const track = picture.Records.find(candidate => candidate.status === eTrackStatus.Confirmed)!;
  expect(track.mode).toBe(eTrackMode.Tracking);
  return { picture, track };
}

test('a newly working IRST supplies no invented observation history before its first look', () => {
  const { track } = held();
  classifyTrack(track, context);
  expect(track.clues).not.toContain('IR none');
});

test('one real clear IR look can supply negative evidence, while a baffle or failed receiver cannot', () => {
  for (const irLook of [online, { ...online, effectiveness: 0 }, { ...online, heading: Math.PI, throttle: 1 }]) {
    const { picture, track } = held();
    InfraredAbsence.Record(picture.Records, [], 1_210, origin, irLook);
    classifyTrack(track, { ...context, time: 1_210 });
    expect(track.clues?.includes('IR none')).toBe(irLook === online);
  }
});

test('a distant missed look does not become a close-range absence when the observer moves', () => {
  const { picture, track } = held();
  InfraredAbsence.Record(picture.Records, [], 1_210, { x: -1e8, y: 0 }, online);
  // Seen from that far the hull would have shown next to nothing, so the miss proves next to nothing.
  expect(InfraredAbsence.Misses(track)[0].exposure).toBeLessThan(1e-6);
  classifyTrack(track, { ...context, time: 1_210 });
  expect(track.clues).not.toContain('IR none');
});

test('negative infrared evidence expires without new opportunities', () => {
  const { picture, track } = held();
  InfraredAbsence.Record(picture.Records, [], 1_210, origin, online);
  classifyTrack(track, { ...context, time: 1_210 });
  expect(track.clues).toContain('IR none');
  const end = 1_210 + SensorTuning.ir.smoothing_s + 1;
  // Keep the radar track alive while no new IR opportunities occur.
  const state = point(400);
  for (let time = 1_220; time <= end; time += 10) {
    const log = frame(time, 10);
    fix(log, 7, state);
    picture.Integrate(log.Looks, time, OWN, () => state);
  }
  picture.Integrate([], end, OWN, () => undefined);
  classifyTrack(track, { ...context, time: end });
  expect(track.clues).not.toContain('IR none');
});

test('a fresh IR observation clears negative evidence even when integrated directly into the picture', () => {
  const { picture, track } = held();
  InfraredAbsence.Record(picture.Records, [], 1_210, origin, online);
  expect(InfraredAbsence.Misses(track)).toHaveLength(1);
  const log = frame(1_220);
  line(log, 7, 0, 0.1, { kind: eBearingSensor.Ir, snr: 1, intensity: 0.01 });
  picture.Integrate(log.Looks, log.Time, OWN, () => point(1_000));
  expect(InfraredAbsence.Misses(track)).toHaveLength(0);
});

test('repeated calls between IR samples cannot manufacture extra opportunities', () => {
  const { picture, track } = held();
  // Four calls inside one IR look interval are one opportunity.
  const look = SensorTuning.ir.update_s;
  for (let k = 0; k < 4; k++) InfraredAbsence.Record(picture.Records, [], 1_210 + k * look / 4, origin, online);
  expect(InfraredAbsence.Misses(track)).toHaveLength(1);
});
