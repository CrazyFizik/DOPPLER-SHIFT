import { expect, test } from 'vitest';
import { eObjectKind, eObservationChannel } from '../../../src/sim/sensors/enums';
import { stepEnvironment } from '../../../src/sim/environment';
import { shipView } from '../../../src/sim/ship/view';
import { duel } from '../../fixtures/weapons';

function release() {
  const { player, raider, encounter } = duel(100000);
  player.helm.s.pos = { x: 0, y: 0 };
  raider.helm.s.pos = { x: 100000, y: 0 };
  for (const ship of [player, raider]) {
    ship.helm.s.vel = { x: 0, y: 0 };
    ship.helm.s.heading = 0;
    ship.ApplyOrder({ kind: 'coast' });
  }
  player.ApplyOrder({ kind: 'radarRange', km: 20000 });
  player.ApplyOrder({ kind: 'mti', on: false });
  player.ApplyOrder({ kind: 'radar', on: true });
  player.ApplyOrder({ kind: 'chaff' });
  for (let i = 0; i < player.blueprint.cmee.interval_s; ++i) encounter.Step(1);
  player.Cmee.Abort(); // Isolate a single pair for the contact identity checks.
  const [cloud, flare] = encounter.environment.objects;
  expect(cloud.kind).toBe(eObjectKind.Chaff);
  expect(flare.kind).toBe(eObjectKind.Flare);
  return { encounter, player, cloud, flare };
}

test('the brighter companion flare retains its full fifteen minute burn', () =>
{
    const { encounter, cloud, flare } = release();
    const born = flare.born!;
    const half = 450;
    expect(flare.ir).toBe(1.2);
    expect(flare.initial).toBe(flare.ir);
    expect(flare.expires).toBe(born + 2 * half);
    stepEnvironment(encounter.environment, born + half, half);
    expect(flare.ir).toBeCloseTo(0.6);
    stepEnvironment(encounter.environment, born + 2 * half, half);
    expect(encounter.environment.objects).not.toContain(flare);
    expect(encounter.environment.objects).toContain(cloud);
});

test('a cloud and its flare keep their numbers through both expirations without creating extra tracks', () => {
  const { encounter, player, cloud, flare } = release();
  const records = new Map<string, Set<number>>();
  const measured = new Set<eObservationChannel>();
  let maximum = 0;
  for (let t = 2; t <= 5_500; t++) {
    encounter.Step(1);
    for (const look of player.Cms.Looks) if (look.Detected) measured.add(look.Channel);
    const rows = shipView(player).tracks;
    for (const row of rows) {
      const key = String(player.sensors.contacts.RecordByNumber(row.number)?.key);
      records.set(key, (records.get(key) ?? new Set()).add(row.number));
    }
    maximum = Math.max(maximum, rows.length);
    if (t === 2) {
      expect(encounter.snapshot.find(s => s.id === cloud.id)?.ir).toBe(0);
      expect(encounter.snapshot.find(s => s.id === flare.id)?.ir).toBeGreaterThan(0);
    }
  }
  expect(measured.has(eObservationChannel.Infrared)).toBe(true);
  expect(encounter.environment.objects).not.toContain(cloud);
  expect(measured.has(eObservationChannel.Search)).toBe(true);
  expect(maximum).toBeLessThanOrEqual(2);
  expect(records.has(String(cloud.id))).toBe(true);
  for (const key of records.keys()) expect([cloud.id, flare.id].map(String)).toContain(key);
  for (const numbers of records.values()) expect(numbers.size).toBe(1);
}, 90000);

test('a separating flare no longer contributes heat to the cloud', () => {
  const { encounter, player, flare } = release();
  flare.vel.x += 0.25;
  flare.pos = { x: 0, y: 5 };
  encounter.Step(1);
  const heat = player.Cms.Looks.find(l => l.Detected && l.Channel === eObservationChannel.Infrared);
  expect(heat?.Source).toBe(flare.id);
});
