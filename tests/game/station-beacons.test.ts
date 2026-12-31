/**
 * Station beacons: every charted station carries one navigation
 * beacon, and its illumination exposes a ship to passive radar near the station only.
 */
import { expect, test } from 'vitest';
import { createSectorRun } from '../../src/game/sector';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { eObjectKind } from '../../src/sim/sensors/enums';
import { LinkMargin } from '../../src/sim/sensors/LinkMargin';
import { RadarEquation } from '../../src/sim/sensors/radar/RadarEquation';
import { SensorSuite } from '../../src/sim/sensors/catalog/SensorSuite';
import { Detection } from '../../src/sim/sensors/signals/Detection';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { beaconIllumination } from '../../src/sim/ship/encounter';
import { Signature } from '../../src/sim/sensors/signals/Signature';

test('every charted station carries one beacon, New Khiva included', () => {
  const run = createSectorRun(undefined, 3);
  const beacons = run.duel.encounter.environment.objects.filter((object) => object.kind === eObjectKind.Beacon);
  expect(beacons.map((beacon) => beacon.pos)).toEqual(run.map.bases.map((base) => base.pos));
  expect(run.map.bases[0].name).toBe('New Khiva');
});

/** Burevestnik beam-on, lit by the beacon from `lit_km`, heard by a PCL receiver `heard_km` away: Pd of one look. */
function pd(lit_km: number, heard_km: number): number {
  const snr = RadarEquation.BistaticSnrPerM2(beaconIllumination(), lit_km, heard_km) * Signature.HullRcs(KESTREL_BLUEPRINT);
  return Detection.Probability(snr, Detection.Threshold(SensorTuning.radar.pfa));
}

/** The beacon-to-ship distance where Pd falls to 0.5. */
function halfPd(heard: (lit_km: number) => number): number {
  let low = 1, high = 100_000;
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(low * high);
    if (pd(mid, heard(mid)) > 0.5) low = mid; else high = mid;
  }
  return low;
}

test('the beacon exposes Burevestnik near its base only', () => {
  // As far from the beacon as its watcher is, beam-on, and to a watcher at the edge of hearing.
  const alongside = halfPd((lit) => lit);
  const edge = halfPd(() => 2_500);
  expect(alongside).toBeGreaterThan(1_300 * 0.9);
  expect(alongside).toBeLessThan(1_300 * 1.1);
  expect(edge).toBeGreaterThan(680 * 0.9);
  expect(edge).toBeLessThan(680 * 1.1);
});

test('a watcher loses the direct pulse near 2,650 km from the beacon and with it every echo', () => {
  const margin = (distance_km: number) => LinkMargin.Direct(distance_km, beaconIllumination().power, SensorSuite.Models.pcl77.directReceiver!, 1);
  expect(LinkMargin.Heard(margin(2_300))).toBeGreaterThan(0.8);
  expect(LinkMargin.Heard(margin(2_650))).toBeCloseTo(0.5, 1);
  expect(LinkMargin.Heard(margin(3_500))).toBeLessThan(0.1);
  expect(LinkMargin.Heard(margin(10_000))).toBeLessThan(1e-3);
});

test('the opening encounter, 30,000-34,000 km from New Khiva, is outside the beacon reach', () => {
  expect(pd(30_000, 1_000)).toBeLessThan(0.01);
  expect(pd(30_000, 30_000)).toBeLessThan(1e-3);
});
