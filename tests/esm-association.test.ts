// ESM association by likelihood (sensor-model §7.1): an intercept joins a track only if the track's
// contact explains its bearing and its strength better than another source would.
import { expect, test } from 'vitest';
import { createTracker, updateTracker } from '../src/sim/sensors/tracker';
import type { RadarPlot } from '../src/sim/sensors/radar';
import type { BearingPlot } from '../src/sim/sensors/observation';
import { esmAmplitudeRatio, esmNewSourceDensity, esmPowerSpans, rangeShift } from '../src/sim/sensors/esmEvidence';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { eBearingSensor, eEmitterKind, eRangeSensor, eTrackStatus } from '../src/sim/sensors/enums';

const DEG = Math.PI / 180;
const origin = { x: 0, y: 0 };
const NEAR_KM = 54;

/** A coarse echo of the near contact: 5 km of error at 54 km leaves its bearing uncertain by about 5°. */
function echo(): RadarPlot {
  return {
    kind: eRangeSensor.Radar, objectId: 1, pos: { x: NEAR_KM, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000,
    bearing: 0, range: NEAR_KM, errAlong: 5, errCross: 5, snr: 1_000, accuracy_km: 5, refinement: 1,
  };
}

function reply(objectId: number, deg: number, snr: number): BearingPlot {
  const err = Math.hypot(SENSOR_TUNING.esm.bearingFloor_deg, SENSOR_TUNING.esm.bearingSigma_deg / Math.sqrt(snr)) * DEG;
  return { kind: eBearingSensor.Esm, emitter: eEmitterKind.Transponder, objectId, bearing: deg * DEG, err, radial: 0, origin, snr,
    params: { carrier_GHz: 1.09, prf_kHz: 0.3, pulse_us: 0.45, sigma: 0.04 } };
}

function interrogation(objectId: number, deg: number, snr: number): BearingPlot {
  const err = Math.hypot(SENSOR_TUNING.esm.bearingFloor_deg, SENSOR_TUNING.esm.bearingSigma_deg / Math.sqrt(snr)) * DEG;
  return { kind: eBearingSensor.Esm, emitter: eEmitterKind.Iff, objectId, bearing: deg * DEG, err, radial: 0, origin, snr,
    params: { carrier_GHz: 1.03, prf_kHz: 0.45, pulse_us: 1.0, sigma: 0.04 } };
}

test('every emitter kind has a finite power span from the catalogues', () => {
  for (const [kind, span] of Object.entries(esmPowerSpans())) {
    expect(Number.isFinite(span.lo), kind).toBe(true);
    expect(span.hi, kind).toBeGreaterThanOrEqual(span.lo);
  }
  expect(esmNewSourceDensity()).toBeGreaterThan(0);
});

test('a faint interrogation far off is not the near contact on its line of sight; its own is', () => {
  const span = esmPowerSpans()[eEmitterKind.Iff];
  const own = Math.exp(span.hi) * (SENSOR_TUNING.esm.rangeRef_km / NEAR_KM) ** 2;
  expect(esmAmplitudeRatio(eEmitterKind.Iff, Math.log(own), rangeShift(NEAR_KM, 5, 1), 1)).toBeGreaterThan(0);
  expect(esmAmplitudeRatio(eEmitterKind.Iff, Math.log(1.12), rangeShift(NEAR_KM, 5, 1), 1)).toBeLessThan(-3);

  const tracker = createTracker();
  for (let time = 0; time <= 100; time += 10) updateTracker(tracker, [echo()], [], time, origin);
  const near = tracker.tracks.find((track) => track.key === 1)!;
  expect(near.status).toBe(eTrackStatus.Confirmed);
  // The far ship's interrogation lies one degree off, well inside the near track's bearing gate.
  updateTracker(tracker, [], [interrogation(1, 0, own), interrogation(9, 1, 1.12)], 101, origin,
    { esmLook: { effectiveness: 1, heading: 0, throttle: 0 } });
  const far = tracker.tracks.find((track) => track.key === 9);
  expect(far, 'the faint interrogation starts its own bearing track').toBeDefined();
  expect(far!.pos).toBeNull();
  expect(near.emitters?.some((emitter) => emitter.kind === eEmitterKind.Iff), 'the near contact keeps its own interrogation').toBe(true);
});

test('a contact heard with no range: its transponder tells how loud its interrogator would be', () => {
  const spans = esmPowerSpans();
  const look = { esmLook: { effectiveness: 1, heading: 0, throttle: 0 } };
  const near = (power: number) => Math.exp(power) * (SENSOR_TUNING.esm.rangeRef_km / NEAR_KM) ** 2;
  const tracker = createTracker();
  // A near ship's reply, heard for a while: a bearing-only track.
  for (let time = 0; time < 10; time++) updateTracker(tracker, [], [reply(1, 0, near(spans[eEmitterKind.Transponder].hi))], time, origin, look);
  const track = tracker.tracks.find((candidate) => candidate.key === 1)!;
  expect(track.pos).toBeNull();
  // A far ship's faint interrogation one degree off, and the near ship's own a second later.
  updateTracker(tracker, [], [interrogation(9, 1, 1.12)], 10, origin, look);
  expect(tracker.tracks.find((candidate) => candidate.key === 9), 'the faint interrogation starts its own track').toBeDefined();
  expect(track.emitters?.some((emitter) => emitter.kind === eEmitterKind.Iff)).toBe(false);
  updateTracker(tracker, [], [interrogation(1, 0, near(spans[eEmitterKind.Iff].hi))], 11, origin, look);
  expect(track.emitters?.some((emitter) => emitter.kind === eEmitterKind.Iff), 'the near ship keeps its own').toBe(true);
});
