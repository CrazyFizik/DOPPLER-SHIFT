import { expect, test } from 'vitest';
import { eBearingSensor, eEmitterKind, eSpectralClass, eTrackStatus } from '../src/sim/sensors/enums';
import { createTracker, updateTracker } from '../src/sim/sensors/tracker';
import { type BearingPlot } from '../src/sim/sensors/observation';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';

// A contact passing close: its line of sight swings 15° between two looks, far past any gate.
const origin = { x: 0, y: 0 };
const online = { effectiveness: 1, heading: 0, throttle: 0 };
const DEG = Math.PI / 180;
const live = (tracker: ReturnType<typeof createTracker>) => tracker.tracks.filter((track) => track.status !== eTrackStatus.Lost);

test('a bright heat source swinging past one track per look keeps one live track, its strays lost', () => {
  const tracker = createTracker();
  const look = SENSOR_TUNING.ir.update_s;
  for (let k = 0; k < 20; k++) {
    const plot: BearingPlot = { kind: eBearingSensor.Ir, emitter: 'plume', objectId: 5, bearing: 15 * k * DEG, err: DEG,
      radial: 0, origin, snr: 1_000, intensity: 1_000, spectral: eSpectralClass.Ntr };
    updateTracker(tracker, [], [plot], k * look, origin, { irLook: online });
    expect(live(tracker).length, `look ${k}`).toBeLessThanOrEqual(1);
  }
});

test('an equipment tone swinging past keeps one track: the same carrier heard elsewhere moved', () => {
  const tracker = createTracker();
  const params = { carrier_GHz: 1.175, prf_kHz: 0, pulse_us: 0, sigma: 0.04 };
  for (let k = 0; k < 60; k++) {
    // Every second the bearing moves 15°: the tone is heard on a new bearing each time.
    const plot: BearingPlot = { kind: eBearingSensor.Esm, emitter: eEmitterKind.Equipment, objectId: 5, bearing: 15 * k * DEG,
      err: 0.2 * DEG, radial: 0, origin, snr: 100, params };
    updateTracker(tracker, [], [plot], k * SENSOR_TUNING.esm.update_s, origin);
    expect(live(tracker).length, `second ${k}`).toBeLessThanOrEqual(1);
  }
});

test('two heat sources seen apart on one look stay two tracks', () => {
  const tracker = createTracker();
  for (let k = 0; k < 6; k++) {
    const plots: BearingPlot[] = [0, 3].map((deg, i) => ({ kind: eBearingSensor.Ir, emitter: 'plume', objectId: 10 + i,
      bearing: deg * DEG, err: 0.3 * DEG, radial: 0, origin, snr: 1_000, intensity: 1_000, spectral: eSpectralClass.Ntr }));
    updateTracker(tracker, [], plots, k * SENSOR_TUNING.ir.update_s, origin, { irLook: online });
  }
  expect(live(tracker)).toHaveLength(2);
});
