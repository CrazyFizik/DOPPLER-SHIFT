import { expect, test, vi } from 'vitest';
import torpedoData from '../../../data/torpedoes.json';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm, stockPds } from '../../../src/sim/ship/spaceShip';
import { eSide } from '../../../src/sim/ship/enums';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { RADARS } from '../../../src/sim/sensors/radarBlueprints';
import { esmPowerOf } from '../../../src/sim/sensors/radarEquation';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { TORPEDOES } from '../../../src/sim/weapons/torpedoBlueprints';
import { placedRound } from '../../fixtures/weapons';

function searchTarget(range: number) {
  const launcher = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, new PlayerHelm());
  target.helm.s.pos = { x: range, y: 0 };
  stockPds(launcher, 0);
  stockPds(target, 0);
  applyOrder(target, { kind: 'radar', on: true });
  const encounter = createEncounter(23, [launcher, target]);
  const round = placedRound(encounter, launcher.id, { x: 0, y: 0 }, 0);
  Object.assign(round, { type: 'arm', seekerOn: true,
    aim: { pos: { ...target.helm.s.pos }, vel: { x: 0, y: 0 }, time: 0 } });
  return { target, round, encounter };
}

test.each([500, 1500, 8000, 15000])('ARM retains RF acquisition of a searching corvette at %s km', range => {
  const { target, round, encounter } = searchTarget(range);
  stepEncounter(encounter, 1);
  expect(round.mode).toBe(eGuidanceMode.AntiRadiation);
  expect(round.homing).toBe(target.id);
});

test('ARM skips a beacon at its own position but can follow it one metre ahead', () =>
{
    // Hold the seeker still for both observations. The distant radar remains in view.
    const { target, round, encounter } = searchTarget(8_000);
    const beacon = {
        id: encounter.environment.nextId++, kind: eObjectKind.Beacon as const,
        pos: { ...round.pos }, vel: { x: 0, y: 0 }, rcs: 2.5, ir: 0, channel: 1,
    };
    encounter.environment.objects.push(beacon);
    stepEncounter(encounter, 1);
    expect(round.mode).toBe(eGuidanceMode.AntiRadiation);
    expect(round.homing).toBe(target.id);

    beacon.pos.x += 0.001;
    stepEncounter(encounter, 1);
    expect(round.homing).toBe(beacon.id);
});

test('ARM has a finite own receiver boundary, rather than hearing every positive RF emission', () => {
  // MR-25 sidelobe budget at the ARM's selected -110 dBm threshold and 0 dBi receive gain.
  // Twenty dB below the fixed -90 dBm reference gives ten times the intercept distance.
  // Do not use the shipboard ESM instrument cap to construct this physical boundary.
  const reach = 10 * SENSOR_TUNING.esm.rangeRef_km * Math.sqrt(esmPowerOf(RADARS.mr25, false));
  const near = searchTarget(reach * 0.9);
  stepEncounter(near.encounter, 1);
  expect(near.round.homing).toBe(near.target.id);
  const far = searchTarget(reach * 1.1);
  stepEncounter(far.encounter, 1);
  expect(far.round.homing).toBeNull();
});

test('changing the fitted ARM receiver threshold changes acquisition without retuning ship ESM', () => {
  const seeker = TORPEDOES.arm.seeker.antiRadiation!;
  const original = { ...seeker };
  try {
    Object.assign(seeker, { sensitivity_dBm: -60 });
    const weak = searchTarget(15000);
    stepEncounter(weak.encounter, 1);
    expect(weak.round.homing).toBeNull();
    Object.assign(seeker, { sensitivity_dBm: -110 });
    const sensitive = searchTarget(15000);
    stepEncounter(sensitive.encounter, 1);
    expect(sensitive.round.homing).toBe(sensitive.target.id);
  } finally {
    Object.assign(seeker, original);
  }
});

test('a non-finite ARM sensitivity is rejected when loading the catalogue', async () => {
  const invalid = structuredClone(torpedoData);
  invalid.arm.seeker.antiRadiation.sensitivity_dBm = Infinity;
  vi.resetModules();
  vi.doMock('../../../data/torpedoes.json', () => ({ default: invalid }));
  try {
    await expect(import('../../../src/sim/weapons/torpedoBlueprints')).rejects.toThrow('sensitivity_dBm: must be finite');
  } finally {
    vi.doUnmock('../../../data/torpedoes.json');
    vi.resetModules();
  }
});
