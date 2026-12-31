import { expect, test } from 'vitest';
import { createRng } from '../../src/sim/rng';
import { emptyEnvironment } from '../../src/sim/ship/encounter';
import { eBroadcastRole, eTrackSource } from '../../src/sim/sensors/enums';
import type { IObservation } from '../../src/sim/sensors/Observation';
import { ObservationBuffer } from '../../src/sim/sensors/ObservationBuffer';
import { SearchSweep } from '../../src/sim/sensors/radar/SearchSweep';
import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { Irst } from '../../src/sim/sensors/units/Irst';
import { PclReceiver } from '../../src/sim/sensors/units/PclReceiver';
import { RadarControls } from '../../src/sim/sensors/units/RadarControls';
import { SearchRadar } from '../../src/sim/sensors/units/SearchRadar';
import { Detection } from '../../src/sim/sensors/signals/Detection';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at, searching } from '../fixtures/sensors';

// A look carries the chance that its receiver detects. Only the raw video of the scope draws it.

const THRESHOLD = Detection.Threshold(SensorTuning.radar.pfa);
const only = (log: ObservationBuffer, sensor: eTrackSource, source: number): IObservation =>
{
  const looks = log.Looks.filter(look => look.Sensor === sensor && look.Source === source);
  expect(looks).toHaveLength(1);
  return looks[0];
};
/** A detected look carries its plot, a faint one neither a plot nor a measurement. */
function expectChance(look: IObservation, chance: number): void
{
  expect(look.Chance).toBeCloseTo(chance, 12);
  expect(look.Detected).toBe(chance > CmsTuning.Faint);
  expect(look.Plot !== null).toBe(look.Detected);
  if (!look.Detected) expect([look.Range_km, look.Power]).toEqual([null, null]);
}

test.each([20_000, 30_000, 45_000, 60_000])('a radar look at %i km carries the Swerling I chance of its SNR, and the raw video draws by it', range =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
  const own = at(1, 0, 0), target = at(2, range, 0), frame = RadarControls.Frame_s(radar), random = createRng(3);
  const log = new ObservationBuffer(0);
  SearchRadar.Scan(radar, own, [target], emptyEnvironment(), 1, frame, random, log);
  const look = only(log, eTrackSource.Radar, 2);
  const pd = Detection.Probability(look.Snr, THRESHOLD);
  expectChance(look, pd);
  const frames = 4_000;
  let hits = 0;
  for (let k = 0; k < frames; k++)
    if (SearchSweep.Raw(radar, SearchRadar.Advance(radar, frame), own, [target], emptyEnvironment(), 1, frame, random).some(p => p.objectId === 2)) hits++;
  expect(Math.abs(hits - frames * pd)).toBeLessThanOrEqual(4 * Math.sqrt(frames * pd * (1 - pd)));
});

test('a passive radar look needs both the direct pulse and the echo', () =>
{
  const illuminator = at(9, 0, 1_000, { ...searching(), broadcastRole: eBroadcastRole.Nav });
  const log = new ObservationBuffer(0);
  PclReceiver.Receive(at(1, 0, 0), [illuminator, at(2, 3_000, 0)], 1, illuminator.radar!.frame_s, createRng(4), [], 0, undefined, log);
  const look = only(log, eTrackSource.Passive, 2);
  // A beacon this near is heard for certain.
  expectChance(look, Detection.Probability(look.Snr, THRESHOLD));
});

test.each([-2, -0.5, 0, 0.4, 3])('an infrared look %f above its threshold has the chance of the normal law', excess =>
{
  const ir = SensorTuning.ir;
  const log = new ObservationBuffer(0);
  Irst.Receive(at(1, 0, 0, { heading: Math.PI / 2 }), [at(2, ir.rangeRef_km / Math.sqrt(ir.detectionSnr + excess), 0, { ir: 1 })], 1, createRng(5), log);
  const look = only(log, eTrackSource.Infrared, 2);
  expect(look.Snr - ir.detectionSnr).toBeCloseTo(excess, 9);
  expectChance(look, Detection.NormalCdf(look.Snr - ir.detectionSnr));
});
