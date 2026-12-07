import { expect, test } from 'vitest';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { eSide, eUnitStatus } from '../../src/sim/ship/enums';
import { eTrackSource } from '../../src/sim/sensors/enums';



test('restoring the CMS cannot replay an old bright IR integration as a new observation', () => {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, new PlayerHelm());
  target.helm.s.pos = { x: 1_000, y: 0 };
  const world = createEncounter(7, [owner, target]);
  for (let second = 0; second < 4; second++) stepEncounter(world, 1);
  const track = owner.sensors.tracker.tracks.find(candidate => candidate.key === target.id)!;
  expect(track.sourceSeen[eTrackSource.Infrared]).toBe(4);
  owner.units.avionics.cms.condition = { status: eUnitStatus.Offline, health: 0 };
  target.helm.s.pos = { x: 1_000_000, y: 0 };
  stepEncounter(world, 1);
  expect(owner.sensors.irst.spots.size).toBe(0);
  owner.units.avionics.cms.condition = { status: eUnitStatus.Online, health: 1 };
  stepEncounter(world, 1);
  expect(track.sourceSeen[eTrackSource.Infrared]).toBe(4);
  expect(Number.isFinite(track.bearing)).toBe(true);
});
