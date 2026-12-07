import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { eBearingSensor, eBearingTracking, eEmitterKind, eSpectralClass, eTrackStatus } from '../../../src/sim/sensors/enums';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';
import { type BearingPlot } from '../../../src/sim/sensors/observation';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { contact } from '../../fixtures/hunter';

// A contact passing close: its line of sight swings 15° between two looks, far past any gate.
const origin = { x: 0, y: 0 };
const online = { effectiveness: 1, heading: 0, throttle: 0 };
const DEG = Math.PI / 180;
const live = (tracker: ReturnType<typeof createTracker>) => tracker.tracks.filter((track) => track.status !== eTrackStatus.Lost);
const confirmed = (tracker: ReturnType<typeof createTracker>) => tracker.tracks.filter((track) => track.status === eTrackStatus.Confirmed);
const heat = (objectId: number, deg: number, err = 1): BearingPlot => ({ kind: eBearingSensor.Ir, emitter: 'plume', objectId,
  bearing: deg * DEG, err: err * DEG, radial: 0, origin, snr: 1_000, intensity: 1_000, spectral: eSpectralClass.Ntr });
const tone = (deg: number): BearingPlot => ({ kind: eBearingSensor.Esm, emitter: eEmitterKind.Equipment, objectId: 5, bearing: deg * DEG,
  err: 0.2 * DEG, radial: 0, origin, snr: 100, params: { carrier_GHz: 1.175, prf_kHz: 0, pulse_us: 0, sigma: 0.04 } });

/** Run a block under one bearing-tracking method, then restore the default. */
function underMethod(method: eBearingTracking): void {
  const tuning = SENSOR_TUNING.tracker as { bearingTracking: eBearingTracking };
  const before = tuning.bearingTracking;
  beforeAll(() => { tuning.bearingTracking = method; });
  afterAll(() => { tuning.bearingTracking = before; });
}

describe('gated centroid with glow (the default)', () => {
  const c = SENSOR_TUNING.tracker.centroid;
  // A stray lit once fades below `lost` in decay·ln(attack/lost).
  const fade = (sensor: eBearingSensor) => c.decay_s[sensor] * Math.log(c.attack / c.lost);

  test('a bright heat source swinging past confirms no stray; once it holds still one track is left', () => {
    const tracker = createTracker();
    const look = SENSOR_TUNING.ir.update_s;
    let k = 0;
    for (; k < 20; k++) {
      updateTracker(tracker, [], [heat(5, 15 * k)], k * look, origin, { irLook: online });
      expect(confirmed(tracker), `look ${k}`).toHaveLength(0);
    }
    for (const end = k + Math.ceil(fade(eBearingSensor.Ir) / look) + 1; k <= end; k++) {
      updateTracker(tracker, [], [heat(5, 0)], k * look, origin, { irLook: online });
    }
    expect(live(tracker)).toHaveLength(1);
    expect(confirmed(tracker)).toHaveLength(1);
  });

  test('an equipment tone swinging past confirms no stray; once its bearing settles one track is left', () => {
    const tracker = createTracker();
    const look = SENSOR_TUNING.esm.update_s;
    let k = 0;
    // 20 s of 15° steps: no bearing comes round twice.
    for (; k < 20; k++) {
      updateTracker(tracker, [], [tone(15 * k)], k * look, origin);
      expect(confirmed(tracker), `second ${k}`).toHaveLength(0);
    }
    for (const end = k + Math.ceil(fade(eBearingSensor.Esm) / look) + 1; k <= end; k++) updateTracker(tracker, [], [tone(0)], k * look, origin);
    expect(live(tracker)).toHaveLength(1);
  });

  test('two heat sources closer than their error are one group track; drawn apart, they split into two', () => {
    const tracker = createTracker();
    const look = SENSOR_TUNING.ir.update_s;
    let k = 0;
    for (; k < 12; k++) updateTracker(tracker, [], [heat(10, 0), heat(11, 1)], k * look, origin, { irLook: online });
    expect(live(tracker)).toHaveLength(1);
    const group = live(tracker)[0];
    expect(group.status).toBe(eTrackStatus.Confirmed);
    // Its bearing sits between them and never jumps to either.
    expect(Math.abs(group.bearing / DEG - 0.5)).toBeLessThan(0.5);
    // Apart by eight degrees, eight times their error: the gate lets one go and a second track starts.
    for (const end = k + 12; k < end; k++) updateTracker(tracker, [], [heat(10, 0), heat(11, 8)], k * look, origin, { irLook: online });
    expect(confirmed(tracker)).toHaveLength(2);
  });

  test('two heat sources seen apart on one look stay two tracks', () => {
    const tracker = createTracker();
    for (let k = 0; k < 6; k++) {
      updateTracker(tracker, [], [heat(10, 0, 0.3), heat(11, 3, 0.3)], k * SENSOR_TUNING.ir.update_s, origin, { irLook: online });
    }
    expect(live(tracker)).toHaveLength(2);
  });

  test.each([
    { share: 2 / 3, count: 1 },
    { share: 2 / 3 + Number.EPSILON, count: 2 },
  ])('a shared group merges at the overlap boundary $share, including repeated reports', ({ share, count }) => {
    const tuning = c as { share: number };
    const before = tuning.share;
    try {
      tuning.share = share;
      const tracker = createTracker();
      const older = contact(1, { pos: null, errCross: .01, spectra: { [eSpectralClass.Ntr]: 10 } });
      const newer = contact(2, { pos: null, errCross: .01, createdAt: 1 });
      tracker.tracks = [older, newer];
      // Both tracks take the two shared entries. Only the unidentified one takes the flare.
      // Repeating the same report reference still counts twice in the overlap numerator.
      const shared = { ...heat(10, 0), spectral: undefined };
      const flare = { ...heat(11, 0), spectral: eSpectralClass.Flare };
      updateTracker(tracker, [], [shared, shared, flare], 1, origin);
      expect(tracker.tracks).toHaveLength(count);
      expect(tracker.tracks).toContain(older);
      if (count === 1) expect(tracker.referenceAliases.get(newer.reference!)).toBe(older.reference);
    } finally { tuning.share = before; }
  });

  test('three shared groups merge in identity order without processing an absorbed track again', () => {
    const tracker = createTracker();
    const tracks = [3, 1, 2].map(number => contact(number, {
      pos: null, errCross: .01, createdAt: number, bearingPlots: [number],
    }));
    tracker.tracks = tracks;
    const oldest = tracks[1];
    const shared = { ...heat(10, 0), spectral: undefined };
    updateTracker(tracker, [], [shared, shared], 4, origin);
    expect(tracker.tracks).toEqual([oldest]);
    expect(oldest.bearingPlots).toEqual([1, 2, 3, 4]);
    for (const other of [tracks[0], tracks[2]]) {
      expect(tracker.referenceAliases.get(other.reference!)).toBe(oldest.reference);
    }
  });

  test('an emitter that falls silent is forgotten as its glow fades', () => {
    const tracker = createTracker();
    let k = 0;
    for (; k < 30; k++) updateTracker(tracker, [], [tone(40)], k, origin);
    expect(confirmed(tracker)).toHaveLength(1);
    const silent = k;
    // Heard every second its glow stands a little below 1; silent, it fades from there.
    const forget = c.decay_s[eBearingSensor.Esm] * Math.log(confirmed(tracker)[0].glow! / c.lost);
    for (; k < silent + forget - 2; k++) updateTracker(tracker, [], [], k, origin);
    expect(live(tracker)).toHaveLength(1);
    for (; k < silent + forget + 2; k++) updateTracker(tracker, [], [], k, origin);
    expect(live(tracker)).toHaveLength(0);
  });

  test('an isolated unconfirmed intercept expires when its confirmation window closes', () => {
    const tracker = createTracker();
    updateTracker(tracker, [], [tone(40)], 0, origin);
    expect(live(tracker)).toHaveLength(1);
    for (let time = 1; time <= SENSOR_TUNING.tracker.confirmFrames * SENSOR_TUNING.esm.update_s + 1; time++) {
      updateTracker(tracker, [], [], time, origin);
    }
    expect(tracker.tracks).toHaveLength(0);
  });
});

describe('nearest neighbour, M of N and Wald (kept)', () => {
  underMethod(eBearingTracking.NearestNeighbour);

  test('a bright heat source swinging past one track per look keeps one live track, its strays lost', () => {
    const tracker = createTracker();
    const look = SENSOR_TUNING.ir.update_s;
    for (let k = 0; k < 20; k++) {
      updateTracker(tracker, [], [heat(5, 15 * k)], k * look, origin, { irLook: online });
      expect(live(tracker).length, `look ${k}`).toBeLessThanOrEqual(1);
    }
  });

  test('an equipment tone swinging past confirms no duplicate; once its bearing settles one track is left', () => {
    const tracker = createTracker();
    const window = SENSOR_TUNING.tracker.confirmFrames * SENSOR_TUNING.esm.update_s;
    for (let k = 0; k < 60; k++) {
      updateTracker(tracker, [], [tone(15 * k)], k * SENSOR_TUNING.esm.update_s, origin);
      expect(confirmed(tracker), `second ${k}`).toHaveLength(0);
    }
    for (let k = 60; k <= 60 + window + 1; k++) updateTracker(tracker, [], [tone(0)], k * SENSOR_TUNING.esm.update_s, origin);
    expect(live(tracker)).toHaveLength(1);
  });

  test('two heat sources seen apart on one look stay two tracks', () => {
    const tracker = createTracker();
    for (let k = 0; k < 6; k++) {
      updateTracker(tracker, [], [heat(10, 0, 0.3), heat(11, 3, 0.3)], k * SENSOR_TUNING.ir.update_s, origin, { irLook: online });
    }
    expect(live(tracker)).toHaveLength(2);
  });
});
