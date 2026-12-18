/**
 * Station beacons: every charted station carries one navigation
 * beacon, and its illumination exposes a ship to passive radar near the station only.
 */
import { expect, test } from 'vitest';
import { createSectorRun } from '../../src/game/sector';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { eObjectKind } from '../../src/sim/sensors/enums';
import { bistaticSnrPerM2 } from '../../src/sim/sensors/radarEquation';
import { detectionProbability, thresholdFor } from '../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { beaconIllumination } from '../../src/sim/ship/encounter';
import { hullRcs } from '../../src/sim/sensors/classifier';

test('every charted station carries one beacon, New Khiva included', () => {
  const run = createSectorRun(undefined, 3);
  const beacons = run.duel.encounter.environment.objects.filter((object) => object.kind === eObjectKind.Beacon);
  expect(beacons.map((beacon) => beacon.pos)).toEqual(run.map.bases.map((base) => base.pos));
  expect(run.map.bases[0].name).toBe('New Khiva');
});

/** Burevestnik beam-on, lit by the beacon from `lit_km`, heard by a PCL receiver `heard_km` away: Pd of one look. */
function pd(lit_km: number, heard_km: number): number {
  const snr = bistaticSnrPerM2(beaconIllumination(), lit_km, heard_km) * hullRcs(KESTREL_BLUEPRINT);
  return detectionProbability(snr, thresholdFor(SENSOR_TUNING.radar.pfa));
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

test('the beacon exposes Burevestnik to a receiver at the station near 2,300 km, and to one 10,000 km off within about 540 km', () => {
  const atStation = halfPd((lit) => lit);
  const farReceiver = halfPd(() => 10_000);
  expect(atStation).toBeGreaterThan(2_300 * 0.9);
  expect(atStation).toBeLessThan(2_300 * 1.1);
  expect(pd(3_000, 3_000)).toBeLessThan(0.5);
  expect(farReceiver).toBeGreaterThan(540 * 0.9);
  expect(farReceiver).toBeLessThan(540 * 1.1);
});

test('the opening encounter, 30,000-34,000 km from New Khiva, is outside the beacon reach', () => {
  // Lit 30,000 km from the beacon and heard by a ship of the encounter at its ranges, or by the
  // station. Bistatic: only a receiver within about 180 km of the ship would see it.
  expect(pd(30_000, 1_000)).toBeLessThan(0.01);
  expect(pd(30_000, 180)).toBeGreaterThan(0.3);
  expect(pd(30_000, 30_000)).toBeLessThan(1e-3);
});
