import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder } from '../../../src/sim/ship/spaceShip';
import { eUnitStatus } from '../../../src/sim/ship/enums';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { TORPEDOES } from '../../../src/sim/weapons/torpedoBlueprints';
import { requiresIllumination } from '../../../src/sim/weapons/torpedo';
import { lockAt } from '../../fixtures/fireControl';



test('a fitted datalink updates midcourse without FC and never produces an illumination warning', () => {
  const spec = TORPEDOES.fast, before = spec.midcourse, receivers = spec.seeker;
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

test('a command receiver follows the observed estimate, not hidden truth, and loses updates with its CMS', () => {
  const spec = TORPEDOES.fast, midcourse = spec.midcourse, receivers = spec.seeker;
  try {
    spec.midcourse = undefined;
    spec.seeker = { command: {}, semiActive: receivers.semiActive };
    const { locker, target, encounter, number } = lockAt(15_000);
    applyOrder(locker, { kind: 'fireControl', on: false });
    const track = locker.sensors.tracker.byNumber.get(number)!;
    track.pos = { x: 15_000, y: 1_000 };
    applyOrder(locker, { kind: 'launch', track: number, tube: 0 });
    stepEncounter(encounter, SIM_DT);
    const round = encounter.torpedoes[0];
    expect(round.mode).toBe(eGuidanceMode.Command);
    expect(round.homing).toBeNull();
    expect(round.aim.pos.y).toBeGreaterThan(500);
    expect(round.held).toBe(true);
    expect(requiresIllumination(round)).toBe(false);
    expect(target.rwr.launch || target.rwr.seeker).toBe(false);

    const lastCommand = round.aim.time;
    locker.units.avionics.cms.condition = { status: eUnitStatus.Offline, health: 0 };
    stepEncounter(encounter, SIM_DT);
    expect(round.aim.time).toBe(lastCommand);
    expect(round.homing).toBeNull();
    expect(round.mode).not.toBe(eGuidanceMode.Command);
  } finally {
    spec.midcourse = midcourse;
    spec.seeker = receivers;
  }
});
