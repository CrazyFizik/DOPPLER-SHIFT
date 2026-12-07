// CLEAR (instrument-ui §1.1): the plotter erases every contact no sensor holds, DR and DATUM
// alike, and keeps every contact a sensor still feeds.
import { expect, test } from 'vitest';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, rangedTrack } from '../../../src/sim/ship/spaceShip';
import { updateTracker } from '../../../src/sim/sensors/tracker';
import type { RadarPlot } from '../../../src/sim/sensors/radar';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { eRangeSensor } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';

function plot(objectId: number, x: number): RadarPlot {
  return {
    kind: eRangeSensor.Radar, objectId, pos: { x, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000, bearing: 0, range: x,
    errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 1, refinement: 1,
  };
}

test('CLEAR erases the contacts no sensor holds and keeps the held ones and the lock', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const tracker = ship.sensors.tracker;
  const own = { x: 0, y: 0 };
  // Long enough a steady echo for TRK: an ACQ that goes silent is dropped, not dead-reckoned.
  const silentUntil = 300;
  const end = silentUntil + 2 * SENSOR_TUNING.tracker.coast_s;
  for (let time = 0; time <= end; time += 10) {
    const plots = [plot(1, 3_000)];
    if (time <= silentUntil) plots.push(plot(2, 4_000));
    updateTracker(tracker, plots, [], time, own);
  }
  const held = tracker.tracks.find((track) => track.key === 1)!;
  const ghost = tracker.tracks.find((track) => track.key === 2)!;
  expect(held.status).toBe('confirmed');
  expect(ghost.status).toBe('coasting');
  applyOrder(ship, { kind: 'clearMemory' });
  expect(tracker.tracks).toContain(held);
  expect(tracker.tracks).not.toContain(ghost);
  expect(rangedTrack(ship, held.number)).toBe(held);
  expect(rangedTrack(ship, ghost.number)).toBeUndefined();
  // A plot of the erased contact starts a new track, not the old one.
  expect(tracker.byKey.has(2)).toBe(false);
});
