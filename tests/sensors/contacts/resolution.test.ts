import type { Kinematics } from '../../../src/sim/sensors/picture/IContactPicture';
import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import type { Contact } from '../../../src/sim/sensors/picture/Contact';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { sightingPicture } from '../picture/fixture';
import { Resolution } from '../../../src/sim/sensors/picture/Resolution';
import { eRangeSensor, eObservationChannel, eTrackStatus } from '../../../src/sim/sensors/enums';
import { LookLog, type SensorCell } from '../../../src/sim/sensors/Look';
import { irCell } from '../../../src/sim/sensors/passive';
import { detectionProbability, thresholdFor } from '../../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';

const OWN: Kinematics = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
const T = thresholdFor(SENSOR_TUNING.radar.pfa);
const DEG = Math.PI / 180;
const CELL: SensorCell = { Revisit_s: 16, Range_km: 2, Bearing_rad: 2 * DEG, Radial_kms: 0.8 };

/** Every source's own search look this frame (no sensor-level merge): the picture resolves. */
function frame(time: number, sources: Map<number, Kinematics>, snr: Map<number, number>, random: () => number, cell = CELL): LookLog
{
  const log = new LookLog(time);
  log.Configure(eObservationChannel.Search, cell);
  for (const [id, truth] of sources)
  {
    const s = snr.get(id)!;
    const range = Math.hypot(truth.pos.x, truth.pos.y);
    const bearing = Math.atan2(truth.pos.y, truth.pos.x);
    if (random() >= detectionProbability(s, T))
    {
      log.Miss(eObservationChannel.Search, id, s, bearing);
      continue;
    }
    log.Hit({
      kind: eRangeSensor.Radar, objectId: id, pos: { ...truth.pos }, radial: 0, errRadial: 0.8 / Math.sqrt(2 * s), bearing, range,
      errAlong: 0.5, errCross: range * cell.Bearing_rad / (1.6 * Math.sqrt(2 * s)), snr: s, amplitude: s + T, perRcs: 1, accuracy_km: 0.2, refinement: 0.1,
    });
  }
  return log;
}

const held = (picture: SightingPicture): Contact[] => picture.Contacts.filter((c) => c.Status !== eTrackStatus.Tentative);

test('P_res is 0, 0.5 and 0.9375 at 0, 1 and 2 cells', () =>
{
  expect(Resolution.Probability(0)).toBe(0);
  expect(Resolution.Probability(1)).toBeCloseTo(0.5, 12);
  expect(Resolution.Probability(2)).toBeCloseTo(0.9375, 12);
});

test('masking: on one bearing a quiet ship merges with a loud one for IRST at any range; radar separates them by range cell', () =>
{
  const loud = { pos: { x: 15_000, y: 0 }, vel: { x: 0, y: 0 } };
  const quiet = { pos: { x: 5_000, y: 0 }, vel: { x: 0, y: 0 } };
  expect(Resolution.Separation(irCell(), OWN, loud, quiet)).toBe(0);
  expect(Resolution.Separation(CELL, OWN, loud, quiet)).toBeCloseTo(5_000, 6);
});

test('near the balance point a parked pair keeps one reading: the picture changes at most once', () =>
{
  const s = 0.8;
  const p = Resolution.Probability(s);
  // B parked s cells across A's bearing.
  const sources = new Map<number, Kinematics>([
    [1, { pos: { x: 10_000, y: 0 }, vel: { x: 0, y: 0 } }],
    [2, { pos: { x: 10_000 * Math.cos(s * CELL.Bearing_rad), y: 10_000 * Math.sin(s * CELL.Bearing_rad) }, vel: { x: 0, y: 0 } }],
  ]);
  const snr = new Map([[1, 60], [2, 40]]);
  const random = createRng(3);
  const picture = sightingPicture(4);
  let changes = 0;
  let last = -1;
  const frames = 10 * 3_600 / 16;
  for (let k = 0; k < frames; k++)
  {
    picture.Integrate(frame(k * 16, sources, snr, random).Looks, k * 16, OWN, (id) => sources.get(id));
    const count = held(picture).length;
    if (last >= 0 && count !== last) changes++;
    last = count;
  }
  // A memoryless rule would flip 2p(1 − p) of the looks; a pair's resolution threshold is drawn once,
  // so an unchanging geometry reads one way.
  expect(p).toBeGreaterThan(0.3);
  expect(changes).toBeLessThanOrEqual(1);
});

test('chaff inside a ship\'s cell merges with it and separates as it slows to its own frame', () =>
{
  // The ship coasts across the line at 0.3 km/s; chaff released at t = 1,000 s stays where it was dropped.
  const ship = (time: number): Kinematics => ({ pos: { x: 10_000, y: -300 + 0.3 * time }, vel: { x: 0, y: 0.3 } });
  const snr = new Map([[1, 40], [2, 80]]);
  const random = createRng(7);
  const picture = sightingPicture(8);
  const counts: number[] = [];
  for (let time = 0; time <= 9_000; time += 16)
  {
    const sources = new Map<number, Kinematics>([[1, ship(time)]]);
    if (time >= 1_000) sources.set(2, { pos: ship(1_000).pos, vel: { x: 0, y: 0 } });
    picture.Integrate(frame(time, sources, snr, random).Looks, time, OWN, (id) => sources.get(id));
    counts.push(held(picture).length);
  }
  // The bright cloud takes a number; the ship, unresolved inside its cell, merges into it (seduction).
  expect(counts.slice(1_000 / 16, 3_000 / 16)).toContain(1);
  // Two once the ship is clear of the cloud's cell.
  expect(counts[counts.length - 1]).toBe(2);
});
