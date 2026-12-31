import { fitTestRound } from '../../fixtures/roundFit';
import { expect, test, vi } from 'vitest';
import torpedoData from '../../../data/torpedoParts.json';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { eSide } from '../../../src/sim/ship/enums';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { placedRound } from '../../fixtures/weapons';

function searchTarget(range: number) {
  const launcher = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, new PlayerHelm());
  target.helm.s.pos = { x: range, y: 0 };
  launcher.Pds.Issue(0);
  target.Pds.Issue(0);
  applyOrder(target, { kind: 'radar', on: true });
  const encounter = createEncounter(23, [launcher, target]);
  const round = placedRound(encounter, launcher.id, { x: 0, y: 0 }, 0, { type: 'arm', seekerOn: true,
    aim: { pos: { ...target.helm.s.pos }, vel: { x: 0, y: 0 }, time: 0 } });
  return { target, round, encounter };
}

test.each([500, 1500, 8000, 15000])('ARM retains RF acquisition of a searching corvette at %s km', range => {
  const { target, round, encounter } = searchTarget(range);
  stepEncounter(encounter, 1);
  expect(round.mode).toBe(eGuidanceMode.AntiRadiation);
  expect(round.homing).toBe(target.id);
});

test('a passive RF seeker reads the current repeater bias once without a range or a second source', () =>
{
    const { target, round, encounter } = searchTarget(1500);
    target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: 800, bearing: 0, radial_kms: .5 }];
    target.ew.drfm.until = 60;
    target.ew.drfm.duration_s = 300;
    stepEncounter(encounter, 1);
    expect(round.mode).toBe(eGuidanceMode.AntiRadiation);
    expect(round.aim.bearing).toMatchObject({ Radial_kms: expect.closeTo(.5 - round.vel.x, 8) });
    expect(round.homing).toBe(target.id);
    expect(round.virtualHoming).toBeNull();
    expect(round.aim).not.toHaveProperty('pos');
    expect(round.RangedAt).toBeNull();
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
  // NSR-400L's search beam at the ARM's selected -110 dBm threshold and 0 dBi receive gain.
  // Twenty dB below the fixed -90 dBm reference gives ten times the intercept distance.
  // Do not use the shipboard ESM instrument cap to construct this physical boundary.
  const reach = 10 * SensorTuning.esm.rangeRef_km * Math.sqrt(RadarEquation.SearchEsmPower(RadarBlueprints.Search.nsr400L));
  const near = searchTarget(reach * 0.9);
  stepEncounter(near.encounter, 1);
  expect(near.round.homing).toBe(near.target.id);
  const far = searchTarget(reach * 1.1);
  stepEncounter(far.encounter, 1);
  expect(far.round.homing).toBeNull();
});

test('changing the fitted ARM receiver threshold changes acquisition without retuning ship ESM', () => {
  let threshold = -60;
  const restore = fitTestRound('arm', spec => ({ ...spec, seeker: {
    ...spec.seeker, antiRadiation: { ...spec.seeker.antiRadiation!, sensitivity_dBm: threshold },
  } }));
  try {
    const weak = searchTarget(15000);
    stepEncounter(weak.encounter, 1);
    expect(weak.round.homing).toBeNull();
    threshold = -110;
    const sensitive = searchTarget(15000);
    stepEncounter(sensitive.encounter, 1);
    expect(sensitive.round.homing).toBe(sensitive.target.id);
  } finally {
    restore();
  }
});

test('a non-finite ARM sensitivity is rejected when loading the catalogue', async () => {
  const invalid = structuredClone(torpedoData);
  invalid.receiverSets.passive.antiRadiation.sensitivity_dBm = Infinity;
  vi.resetModules();
  vi.doMock('../../../data/torpedoParts.json', () => ({ default: invalid }));
  try {
    await expect(import('../../../src/sim/weapons/catalog/TorpedoCatalogue')).rejects.toThrow('sensitivity_dBm: must be finite');
  } finally {
    vi.doUnmock('../../../data/torpedoParts.json');
    vi.resetModules();
  }
});
