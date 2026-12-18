import { expect, test } from 'vitest';
import { createRng } from '../../src/sim/rng';
import { emptyEnvironment } from '../../src/sim/ship/encounter';
import { eBroadcastRole, eTrackSource } from '../../src/sim/sensors/enums';
import { LookLog, type Look } from '../../src/sim/sensors/Look';
import { createIrstMemory, stepInfrared, stepPassiveRadar } from '../../src/sim/sensors/passive';
import { createRadar, radarFrame, stepRadar } from '../../src/sim/sensors/radar';
import { detectionProbability, irDetectionSnr, irFalseAlarm, normalCdf, thresholdFor } from '../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at, searching } from '../fixtures/sensors';

const LOOKS = 10_000;
const THRESHOLD = thresholdFor(SENSOR_TUNING.radar.pfa);

/** The detected share of one source's looks lies within 4σ of the binomial about `pd`. */
function expectBinomial(looks: readonly Look[], pd: number): void
{
  const hits = looks.filter((look) => look.Detected).length;
  const sigma = Math.sqrt(looks.length * pd * (1 - pd));
  expect(Math.abs(hits - looks.length * pd)).toBeLessThanOrEqual(4 * sigma);
}

function looksOf(log: LookLog, sensor: eTrackSource, source: number): Look[]
{
  return log.Looks.filter((look) => look.Sensor === sensor && look.Source === source);
}

test('radar looks: Pd over 10,000 frames matches Swerling I at the look SNR', () =>
{
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true };
  const random = createRng(3);
  const log = new LookLog(0);
  const target = at(2, 30_000, 0);
  for (let k = 0; k < LOOKS; k++) stepRadar(radar, at(1, 0, 0), [target], emptyEnvironment(), 1, radarFrame(radar), random, log);
  const looks = looksOf(log, eTrackSource.Radar, 2);
  expect(looks).toHaveLength(LOOKS);
  const pd = detectionProbability(looks[0].Snr, THRESHOLD);
  expect(pd).toBeGreaterThan(0.2);
  expect(pd).toBeLessThan(0.95);
  expectBinomial(looks, pd);
  // A detected look carries its plot; a missed one carries none and no measurement.
  expect(looks.every((look) => (look.Plot !== null) === look.Detected)).toBe(true);
  expect(looks.filter((look) => !look.Detected).every((look) => look.Range_km === null && look.Power === null)).toBe(true);
});

test('PCL looks: Pd over 10,000 rolls matches Swerling I at the bistatic SNR', () =>
{
  const illuminator = at(9, 0, 1_000, { ...searching(), broadcastRole: eBroadcastRole.Nav });
  const target = at(2, 3_000, 0);
  const random = createRng(4);
  const log = new LookLog(0);
  // One look a call: the integration window covers the illuminator's whole frame.
  const frame = illuminator.radar!.frame_s;
  while (looksOf(log, eTrackSource.Passive, 2).length < LOOKS)
  {
    stepPassiveRadar(at(1, 0, 0), [illuminator, target], 1, frame, random, [], 0, undefined, log);
  }
  const looks = looksOf(log, eTrackSource.Passive, 2).slice(0, LOOKS);
  const pd = detectionProbability(looks[0].Snr, THRESHOLD);
  expect(pd).toBeGreaterThan(0.2);
  expect(pd).toBeLessThan(0.95);
  expectBinomial(looks, pd);
});

test('IRST looks: Pd over 10,000 independent looks matches Φ(SNR − detection SNR)', () =>
{
  const own = at(1, 0, 0, { heading: Math.PI / 2 });
  const ir = SENSOR_TUNING.ir;
  // A steady plume at the SNR of the detection threshold plus a little.
  const range = ir.rangeRef_km / Math.sqrt(ir.detectionSnr + 0.4);
  const plume = at(2, range, 0, { ir: 1 });
  const random = createRng(5);
  const log = new LookLog(0);
  for (let k = 0; k < LOOKS; k++) stepInfrared(own, [plume], 1, random, createIrstMemory(), log);
  const looks = looksOf(log, eTrackSource.Infrared, 2);
  expect(looks).toHaveLength(LOOKS);
  expectBinomial(looks, normalCdf(looks[0].Snr - ir.detectionSnr));
});

test('IRST threshold converts to a false-alarm rate per cell and back', () =>
{
  expect(irFalseAlarm(5)).toBeCloseTo(2.87e-7, 8);
  expect(irDetectionSnr(1e-4)).toBeCloseTo(3.719, 3);
  expect(irDetectionSnr(irFalseAlarm(SENSOR_TUNING.ir.detectionSnr))).toBeCloseTo(SENSOR_TUNING.ir.detectionSnr, 6);
});
