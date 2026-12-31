import type { IKinematics } from '../../../src/sim/sensors/picture/IContactPicture';
import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';

import type { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { createPicture } from '../picture/fixture';
import { fix, frame as sample } from './sample-looks';
import { eRangeSensor, eTrackMode, eObservationChannel, eTrackStatus } from '../../../src/sim/sensors/enums';
import type { IObservation } from '../../../src/sim/sensors/Observation';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { SearchSweep } from '../../../src/sim/sensors/radar/SearchSweep';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import type { IRadarPlot } from '../../../src/sim/sensors/radar/RadarEcho';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at } from '../../fixtures/sensors';

const OWN: IKinematics = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
const PFA = SensorTuning.radar.pfa;
const T = Detection.Threshold(PFA);
/** The mean SNR at which a radar look detects with chance `pd` (Swerling I). */
const snrFor = (pd: number): number => Math.log(PFA) / Math.log(pd) - 1;

/** A moving source: where it is at `time`. */
function mover(x0: number, y0: number, vx: number, vy: number): (time: number) => IKinematics
{
  return (time) => ({ pos: { x: x0 + vx * time, y: y0 + vy * time }, vel: { x: vx, y: vy } });
}

/** One search look at the source as the reference set would roll it, at mean SNR `snr`. */
function radarLook(time: number, truth: IKinematics, snr: number, random: () => number, frame = 16, excess = snr): IObservation
{
  const log = new ObservationBuffer(time);
  log.Configure(eObservationChannel.Search, { Revisit_s: frame, Range_km: 2, Bearing_rad: 2 * Math.PI / 180, Radial_kms: 0.8 });
  const range = Math.hypot(truth.pos.x, truth.pos.y);
  const bearing = Math.atan2(truth.pos.y, truth.pos.x);
  if (random() >= Detection.Probability(snr, T))
  {
    log.Miss(eObservationChannel.Search, 2, snr, bearing);
    return log.Looks[0];
  }
  const along = Math.hypot(0.2, 2 / Math.sqrt(2 * snr));
  const cross = range * Math.hypot(0.02, 2 / (1.6 * Math.sqrt(2 * snr))) * Math.PI / 180;
  const radial = (truth.vel.x * truth.pos.x + truth.vel.y * truth.pos.y) / range;
  const plot: IRadarPlot = {
    kind: eRangeSensor.Radar, objectId: 2, pos: { ...truth.pos }, radial, errRadial: 0.8 / Math.sqrt(2 * snr), bearing, range,
    errAlong: along, errCross: cross, snr, amplitude: excess + T, perRcs: 1, accuracy_km: 0.2, refinement: 0.1,
  };
  log.Hit(plot);
  return log.Looks[0];
}

/** Feed a picture search looks every `frame` s until `until`; the time each mode was first reached. */
function feed(source: (t: number) => IKinematics, snr: number, frame: number, until: number, seed: number,
  skip: (k: number) => boolean = () => false): { picture: ContactPicture; first: Map<eTrackMode, number>; statusChanges: number }
{
  const picture = createPicture(seed + 1000);
  const random = createRng(seed);
  const first = new Map<eTrackMode, number>();
  let status: eTrackStatus | null = null;
  let statusChanges = 0;
  for (let k = 0, time = 0; time <= until; k++, time = k * frame)
  {
    const truth = source(time);
    const looks = skip(k) ? [] : [radarLook(time, truth, snr, random, frame)];
    picture.Integrate(looks, time, OWN, () => truth);
    const contact = picture.Contacts[0];
    if (!contact) continue;
    if (!first.has(contact.Mode)) first.set(contact.Mode, time);
    if (status !== null && contact.Status !== status) statusChanges++;
    status = contact.Status;
  }
  return { picture, first, statusChanges };
}

test('only the survey channel reports SRC, RWS and TWS with its contact ladder', () =>
{
  const picture = createPicture(42);
  const source = mover(12_000, 0, 0.1, 0.3);
  const modes = new Map<eTrackMode, string | undefined>();
  for (let time = 0; time <= 500; time += 10)
  {
    const truth = source(time);
    const log = sample(time, 10);
    fix(log, 2, truth, { errCross: time < 100 ? 400 : 1 });
    picture.Integrate(log.Looks, time, OWN, () => truth);
    const sourceContact = picture.Contacts[0];
    if (sourceContact.Mode === eTrackMode.Tentative) modes.set(sourceContact.Mode, sourceContact.SearchStage);
    const row = picture.Records[0];
    if (row) modes.set(row.mode, row.searchStage);
  }
  expect(Object.fromEntries(modes)).toEqual({ TEN: 'SRC', ACQ: 'RWS', TRK: 'TWS' });
  for (const other of [{ lock: true }, { kind: eRangeSensor.Passive }] as const)
  {
    const isolated = createPicture(42);
    for (let time = 0; time <= 500; time += 10)
    {
      const truth = source(time);
      const log = sample(time, 10);
      fix(log, 2, truth, other);
      isolated.Integrate(log.Looks, time, OWN, () => truth);
      expect(isolated.Records[0]?.searchStage).toBeUndefined();
    }
    expect(isolated.Records[0].mode).toBe(eTrackMode.Tracking);
  }
});

/** The mean time to TRK over `runs` seeds. */
function meanTrk(source: (t: number) => IKinematics, snr: number, frame: number, runs = 40, skip?: (k: number) => boolean): number
{
  let sum = 0;
  for (let seed = 1; seed <= runs; seed++)
  {
    const trk = feed(source, snr, frame, 7_200, seed, skip).first.get(eTrackMode.Tracking);
    expect(trk).toBeDefined();
    sum += trk!;
  }
  return sum / runs;
}

test('a missed look delays TRK by about its frame and does not restart it', () =>
{
  const slow = mover(12_000, 3_000, -0.2, 0.15);
  const steady = meanTrk(slow, 25, 16);
  // Every fifth look is lost (no look at all): fewer looks, not a reset count.
  const gappy = meanTrk(slow, 25, 16, 40, (k) => k % 5 === 4 && k > 2);
  expect(gappy).toBeGreaterThanOrEqual(steady - 16);
  expect(gappy).toBeLessThan(steady * 1.6 + 16);
});

test('symbol stability at Pd 0.5: a run of misses rarely shows, and never costs the number', () =>
{
  const source = mover(15_000, -2_000, 0.1, 0.05);
  const hours = 10;
  let changes = 0;
  for (let seed = 1; seed <= 10; seed++)
  {
    const { statusChanges, picture } = feed(source, snrFor(0.5), 16, hours * 3_600, seed);
    changes += statusChanges;
    expect(picture.Records[0].number).toBe(1);
  }
  // An hour of the game is a real minute. Three misses in a row come some twenty times in it,
  // yet the variance-doubling hysteresis suppresses most brief fadeouts under 1 g manoeuvre noise.
  expect(changes / 10 / hours).toBeLessThan(7);
});

test('dead sensors: at zero effectiveness a radar gives no looks and its contacts coast to DR', () =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, range_km: 20_000 };
  const random = createRng(9);
  const picture = createPicture(10);
  const target = at(2, 10_000, 1_000, { vel: { x: 0.2, y: 0 } });
  const own = at(1, 0, 0);
  const frame = RadarControls.Frame_s(radar);
  let time = 0;
  const pass = (effectiveness: number): void =>
  {
    const log = new ObservationBuffer(time);
    log.Configure(eObservationChannel.Search, { Revisit_s: frame, Range_km: 2, Bearing_rad: 2 * Math.PI / 180, Radial_kms: 0.8 });
    SearchRadar.Scan(radar, own, [target], emptyEnvironment(), effectiveness, frame, random, log);
    if (effectiveness === 0) expect(log.Looks).toHaveLength(0);
    picture.Integrate(log.Looks, time, own, () => target);
    time += frame;
    // The target moves as its velocity says: the estimate's error is carried against its true path.
    target.pos = { x: target.pos.x + target.vel.x * frame, y: target.pos.y + target.vel.y * frame };
  };
  for (let k = 0; k < 20; k++) pass(1);
  expect(picture.Contacts[0].Status).toBe(eTrackStatus.Confirmed);
  // Three turns of silence end the hold. The mode follows once the forecast has twice the variance (before E_max loss).
  for (let k = 0; k < 6; k++) pass(0);
  expect([eTrackMode.DeadReckoning, eTrackMode.Datum]).toContain(picture.Contacts[0].Mode);
  expect(picture.Contacts[0].Status).toBe(eTrackStatus.Coasting);
});

test('step independence: 1 s and 1/60 s steps give the same confirmation times', () =>
{
  const confirmTimes = (dt: number): number[] =>
  {
    const times: number[] = [];
    for (let seed = 1; seed <= 60; seed++)
    {
      const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, range_km: 20_000 };
      const random = createRng(seed);
      const picture = createPicture(seed + 99);
      const target = at(2, 18_000, 2_000);
      const own = at(1, 0, 0);
      for (let tick = 0; tick * dt < 600; tick++)
      {
        const time = tick * dt;
        const log = new ObservationBuffer(time);
        log.Configure(eObservationChannel.Search, SearchSweep.Cell(radar));
        SearchRadar.Scan(radar, own, [target], emptyEnvironment(), 1, dt, random, log);
        picture.Integrate(log.Looks, time, own, () => target);
        if (picture.Contacts[0]?.Confirmed)
        {
          times.push(time);
          break;
        }
      }
    }
    return times;
  };
  const mean = (values: number[]): number => values.reduce((s, v) => s + v, 0) / values.length;
  const coarse = confirmTimes(1);
  const fine = confirmTimes(1 / 60);
  expect(coarse.length).toBe(fine.length);
  const spread = Math.sqrt(coarse.reduce((s, v) => s + (v - mean(coarse)) ** 2, 0) / coarse.length);
  expect(Math.abs(mean(coarse) - mean(fine))).toBeLessThan(3 * spread / Math.sqrt(coarse.length) + 1);
});
