import { expect, test } from 'vitest';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { eSide } from '../../src/sim/ship/enums';
import { eTrackSource } from '../../src/sim/sensors/enums';



test('restoring the CMS cannot replay an old infrared bearing as a new observation', () => {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, new PlayerHelm());
  // Close enough for the IRST to hold the idle hull's radiators from the first look.
  target.helm.s.pos = { x: 300, y: 0 };
  const world = createEncounter(7, [owner, target]);
  for (let second = 0; second < 4; second++) stepEncounter(world, 1);
  const track = owner.sensors.contacts.Records.find(candidate => candidate.key === target.id)!;
  expect(track.sourceSeen[eTrackSource.Infrared]).toBe(4);
  owner.units.avionics.cms.SetSwitchedOff(true);
  target.helm.s.pos = { x: 1_000_000, y: 0 };
  stepEncounter(world, 1);
  owner.units.avionics.cms.SetSwitchedOff(false);
  stepEncounter(world, 1);
  expect(owner.sensors.contacts.RecordByKey(target.id)).toBe(track);
  expect(track.lastUpdate).toBe(4);
  expect(track.sourceSeen[eTrackSource.Infrared]).toBeUndefined();
  expect(track.bearingAvailable).toBe(false);
});
