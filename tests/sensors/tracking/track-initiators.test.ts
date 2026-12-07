import { expect, test } from 'vitest';
import { eRangeSensor, eTrackStatus } from '../../../src/sim/sensors/enums';
import { createRadar, setRadarRange, stepRadar, strobeDensity, type RadarPlot } from '../../../src/sim/sensors/radar';
import { thresholdFor } from '../../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';
import { createRng } from '../../../src/sim/rng';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { at, searching } from '../../fixtures/sensors';

const origin = { x: 0, y: 0 };
const clutter = { clutter: () => 1e-5 };
/** A detected but weak look in dense clutter: the amplitude alone does not justify a numbered track. */
const plot = (objectId: number | null = null): RadarPlot => ({
  kind: eRangeSensor.Radar, objectId, pos: { x: 1_000, y: 0 }, bearing: 0, range: 1_000,
  radial: 0, errRadial: 0.01, errAlong: 1, errCross: 1, snr: 3,
  amplitude: thresholdFor(SENSOR_TUNING.radar.pfa) + 4, perRcs: 1, accuracy_km: 1, refinement: 0.02,
});

test('a solitary weak clutter look stays unnumbered and expires without leaving a false memory', () => {
  const tracker = createTracker();
  updateTracker(tracker, [plot()], [], 0, origin, clutter);
  expect(tracker.tracks).toHaveLength(0);
  expect(tracker.initiators).toHaveLength(1);
  expect(tracker.initiators[0].number).toBe(0);
  updateTracker(tracker, [], [], SENSOR_TUNING.tracker.tentative_s + 1, origin, clutter);
  expect(tracker.tracks).toHaveLength(0);
  expect(tracker.initiators).toHaveLength(0);
});

test('two echoes in one sensor look cannot promote each other from the initiation pool', () => {
  const tracker = createTracker();
  updateTracker(tracker, [plot(), plot()], [], 0, origin, clutter);
  expect(tracker.tracks).toHaveLength(0);
  expect(tracker.initiators).toHaveLength(2);
});

test('coherent later echoes can confirm a false contact by exactly the same evidence as a physical target', () => {
  const physical = createTracker();
  const falseContact = createTracker();
  for (let time = 0; time < 6; time++) {
    updateTracker(physical, [plot(77)], [], time, origin, clutter);
    updateTracker(falseContact, [plot()], [], time, origin, clutter);
  }
  expect(physical.tracks).toHaveLength(1);
  expect(falseContact.tracks).toHaveLength(1);
  expect(falseContact.tracks[0].status).toBe(eTrackStatus.Confirmed);
  const { key: physicalKey, ...physicalEvidence } = physical.tracks[0];
  const { key: falseKey, ...falseEvidence } = falseContact.tracks[0];
  expect(physicalKey).toBe(77);
  expect(falseKey).toBeLessThan(0);
  expect(falseEvidence).toEqual(physicalEvidence);
});

test('a strong co-channel echo keeps its track at short RANGE instead of confirming a new one each scan', () => {
  const own = at(1, 0, 0);
  const target = at(2, 1_000, 0, searching());
  const radar = createRadar();
  radar.on = true;
  setRadarRange(radar, 3_000);
  const tracker = createTracker();
  const random = createRng(2);
  const confirmed = new Set();
  for (let time = 1; time <= 1_800; time++) {
    const plots = stepRadar(radar, own, [target], emptyEnvironment(), 1, 1, random);
    updateTracker(tracker, plots, [], time, origin, {
      sweep: radar.sweep ? { origin, ...radar.sweep } : null,
      strobes: pos => strobeDensity(radar, own, [target], pos),
    });
    for (const track of tracker.tracks) {
      if (track.key === target.id && track.status === eTrackStatus.Confirmed) confirmed.add(track);
    }
  }
  expect(confirmed.size).toBe(1);
  expect(tracker.tracks.find(track => track.key === target.id)?.updates).toBeGreaterThan(50);
});

test('ordinary co-channel noise does not turn an empty search area into a swarm of confirmed targets', () => {
  const own = at(1, 0, 0);
  const emitters = Array.from({ length: 6 }, (_, i) => at(10 + i,
    20_000 * Math.cos(i), 20_000 * Math.sin(i), { ...searching(), rcs: 0 }));
  const radar = createRadar();
  radar.on = true;
  const tracker = createTracker();
  const random = createRng(2);
  const confirmed = new Set();
  for (let time = 1; time <= 1_800; time++) {
    const plots = stepRadar(radar, own, emitters, emptyEnvironment(), 1, 1, random);
    updateTracker(tracker, plots, [], time, origin, {
      sweep: radar.sweep ? { origin, ...radar.sweep } : null,
      strobes: pos => strobeDensity(radar, own, emitters, pos),
    });
    for (const track of tracker.tracks) if (track.status === eTrackStatus.Confirmed) confirmed.add(track);
  }
  expect(confirmed.size).toBeLessThanOrEqual(1);
});
