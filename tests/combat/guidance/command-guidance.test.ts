import { setFixtureEstimate } from '../../fixtures/sensors';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, stockTorpedoes } from '../../../src/sim/ship/spaceShip';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { TORPEDOES } from '../../../src/sim/weapons/torpedoBlueprints';
import { requiresIllumination } from '../../../src/sim/weapons/torpedo';
import { lockAt } from '../../fixtures/fireControl';



test('a fitted datalink updates midcourse without FC and never produces an illumination warning', () => {
  const spec = TORPEDOES.sarh, before = spec.midcourse, receivers = spec.seeker;
  try {
    spec.seeker = { command: {}, ...receivers };
    spec.midcourse = { mode: eGuidanceMode.Command, handover_km: 3_000 };
    const { locker, target, encounter, number } = lockAt(15_000);
    applyOrder(locker, { kind: 'fireControl', on: false });
    applyOrder(locker, { kind: 'launch', track: number, tube: 0 });
    stepEncounter(encounter, SIM_DT);
    const round = encounter.torpedoes[0];
    expect(round).toBeDefined();
    expect(round.mode).toBe(eGuidanceMode.Command);
    expect(requiresIllumination(round)).toBe(false);
    const previousFix = round.aim.time;
    stepEncounter(encounter, SIM_DT);
    expect(round.aim.time).toBeGreaterThan(previousFix);
    expect(target.rwr.lock || target.rwr.launch || target.rwr.seeker).toBe(false);
  } finally {
    spec.midcourse = before;
    spec.seeker = receivers;
  }
});

test('CMD follows the observed estimate, pauses with the CMS and resumes on the same contact', () => {
  const { locker, target, encounter, number } = lockAt(15_000);
  stockTorpedoes(locker, { cmd: 2 });
  applyOrder(locker, { kind: 'fireControl', on: false });
  const track = locker.sensors.contacts.RecordByNumber(number)!;
  setFixtureEstimate(track, { pos: { x: 15_000, y: 1_000 } });
  applyOrder(locker, { kind: 'launch', track: number, tube: 0 });
  stepEncounter(encounter, SIM_DT);
  const round = encounter.torpedoes[0];
  expect(round).toMatchObject({ type: 'cmd', mode: eGuidanceMode.Command, homing: null, held: true, deltaVLeft: 9.5 });
  expect(round.aim.pos.y).toBeGreaterThan(500);
  expect(requiresIllumination(round)).toBe(false);
  expect(target.rwr.launch || target.rwr.seeker).toBe(false);

  const first = round.aim.time;
  stepEncounter(encounter, SIM_DT);
  expect(round.aim.time).toBeGreaterThan(first);
  const lastCommand = round.aim.time;
  locker.units.avionics.cms.SetSwitchedOff(true);
  applyOrder(locker, { kind: 'launch', track: number, tube: 1 });
  stepEncounter(encounter, SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(locker.weapons.tubes[1].loaded).toBe('cmd');
  expect(round.aim.time).toBe(lastCommand);
  expect(round.homing).toBeNull();
  expect(round.mode).toBeNull();

  locker.units.avionics.cms.SetSwitchedOff(false);
  stepEncounter(encounter, SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(round.mode).toBe(eGuidanceMode.Command);
  expect(round.aim.time).toBeGreaterThan(lastCommand);
  expect(round.trackNumber).toBe(number);
  expect(round.homing).toBeNull();
});
