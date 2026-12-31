import { duel } from '../fixtures/weapons';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../src/sim/clock';
import { shatter } from '../../src/sim/ship/encounter';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { WEAPON_TUNING } from '../../src/sim/weapons/tuning';
import { eTrackStatus, eObjectKind } from '../../src/sim/sensors/enums';



test('a reactor that goes up leaves small fast fragments that radar tracks for a while', () => {
  // Five square metres a piece: near enough to be seen on most turns of the antenna.
  const { player, raider, encounter, step, order } = duel(3_000);
  const d = WEAPON_TUNING.fragments;
  shatter(encounter, raider, encounter.tick * SIM_DT);
  const debris = encounter.environment.objects.filter((object) => object.kind === eObjectKind.Debris);
  expect(debris.length).toBeGreaterThanOrEqual(d.min);
  expect(debris.length).toBeLessThanOrEqual(d.max);
  for (const piece of debris) {
    // The ship's own velocity plus a small random kick; cold, no emission; gone after the wreck time.
    expect(Math.hypot(piece.vel.x - raider.helm.s.vel.x, piece.vel.y - raider.helm.s.vel.y)).toBeLessThan(5 * d.spread_kms);
    expect(piece.ir).toBe(0);
    expect(piece.rcs).toBeGreaterThan(0);
    expect(piece.expires).toBe(encounter.tick * SIM_DT + d.life_s);
  }
  order({ kind: 'radar', on: true });
  // At first one beam holds them all and only the strongest echo shows. They have to spread.
  step(8 * SensorTuning.radar.scan_s);
  const ids = new Set(debris.map((piece) => piece.id));
  const tracked = player.sensors.contacts.Records.filter((track) => ids.has(track.key) && track.status !== eTrackStatus.Lost);
  expect(tracked.length).toBeGreaterThan(0);
});
