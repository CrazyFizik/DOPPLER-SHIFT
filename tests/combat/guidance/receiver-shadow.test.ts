import { expect, test } from 'vitest';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { encounterTime, type Encounter } from '../../../src/sim/ship/encounter';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { lockAt } from '../../fixtures/fireControl';
import { setFixtureEstimate } from '../../fixtures/sensors';
import { placedRound } from '../../fixtures/weapons';

function rock(scene: Encounter, x: number, y = 0) {
  const body = { id: scene.environment.nextId++, kind: eObjectKind.Asteroid as const,
    pos: { x, y }, vel: { x: 0, y: 0 }, radius_km: 10, rcs: 0, ir: 0 };
  scene.environment.objects.push(body);
  return body;
}

function terminal(type: 'arm' | 'dual' | 'cmd', support = false) {
  const { locker, target, number, encounter } = lockAt(3_000);
  target.Pds.Issue(0);
  if (support) {
    for (let t = 0; t < 120 && !locker.Cms.FireControl.HasSolution; t++) encounter.Step(1);
    expect(locker.Cms.FireControl.HasSolution).toBe(true);
  }
  setFixtureEstimate(locker.sensors.contacts.RecordByNumber(number)!, { pos: { ...target.helm.s.pos }, vel: { x: 0, y: 0 } });
  locker.ApplyOrder({ kind: 'fireControl', on: support });
  const round = placedRound(encounter, locker.id, { x: 2_500, y: 0 }, 0, {
    type, trackNumber: number, seekerOn: type !== 'cmd',
    aim: { pos: { ...target.helm.s.pos }, vel: { x: 0, y: 0 }, time: encounterTime(encounter) },
  });
  return { locker, target, encounter, round };
}

test.each(['arm', 'dual'] as const)('%s cannot renew its own fix in shadow and reacquires on clearance', type => {
  const { target, encounter, round } = terminal(type);
  target.ApplyOrder({ kind: 'radar', on: true });
  const stone = rock(encounter, 3100);
  encounter.Step(1);
  expect(round.homing).toBe(target.id);
  const time = round.aim.time;
  stone.pos.x = 2750;
  for (let t = 0; t < 84; t++) encounter.Step(1);
  expect(round.homing).toBeNull();
  expect(round.aim.time).toBe(time);
  stone.pos.y = 11;
  encounter.Step(1);
  expect(round.homing).toBe(target.id);
  expect(round.aim.time).toBeGreaterThan(time);
});

test('the ship can be screened while the ARM has a clear view', () => {
  const { target, encounter, round } = terminal('arm');
  target.ApplyOrder({ kind: 'radar', on: true });
  rock(encounter, 1500);
  encounter.Step(1);
  expect(round.homing).toBe(target.id);
  expect(round.mode).toBe(eGuidanceMode.AntiRadiation);
});

test('an infrared decoy needs its own unblocked ray', () => {
  const { encounter, round } = terminal('arm');
  const flare = { id: encounter.environment.nextId++, kind: eObjectKind.Flare as const,
    pos: { x: 2900, y: 0 }, vel: { x: 0, y: 0 }, ir: 30, rcs: 0 };
  encounter.environment.objects.push(flare);
  const stone = rock(encounter, 2700);
  encounter.Step(1);
  expect(round.homing).toBeNull();
  stone.pos.y = 30;
  encounter.Step(1);
  expect(round.mode).toBe(eGuidanceMode.Infrared);
  expect(round.homing).toBe(flare.id);
});

test('blocking just the outbound leg stops illumination but leaves local active homing', () => {
  const { locker, target, encounter, round } = terminal('dual', true);
  encounter.Step(1);
  expect(round.homing).toBe(target.id);
  expect(round.mode).toBe(eGuidanceMode.SemiActive);
  rock(encounter, 1500);
  encounter.Step(1);
  expect(locker.sensors.radar.illuminated).toBeNull();
  expect(round.homing).toBe(target.id);
  expect(round.mode).toBe(eGuidanceMode.Active);
});

test('a command round retains its last update while its radio path is obstructed', () => {
  const { encounter, round } = terminal('cmd');
  encounter.Step(1);
  const update = round.LastShipUpdate;
  expect(update).toBe(encounterTime(encounter));
  const stone = rock(encounter, 1250);
  encounter.Step(1);
  expect(round.LastShipUpdate).toBe(update);
  expect(round.mode).toBeNull();
  stone.pos.y = 20;
  encounter.Step(1);
  expect(round.LastShipUpdate).toBe(encounterTime(encounter));
  expect(round.mode).toBe(eGuidanceMode.Command);
});
