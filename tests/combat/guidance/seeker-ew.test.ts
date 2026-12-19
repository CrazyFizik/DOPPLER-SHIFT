import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm, stockPds } from '../../../src/sim/ship/spaceShip';
import { eSide } from '../../../src/sim/ship/enums';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { TORPEDOES } from '../../../src/sim/weapons/torpedoBlueprints';
import { hasSeekerTarget } from '../../../src/sim/weapons/torpedo';
import { receivedRf, semiActiveReach_km } from '../../../src/sim/weapons/seeker';
import { eEmitterKind } from '../../../src/sim/sensors/enums';
import { at, setFixtureEstimate } from '../../fixtures/sensors';
import { lockAt } from '../../fixtures/fireControl';
import { placedRound } from '../../fixtures/weapons';

function receiverTrial(supported: boolean, range = 3000) {
  const scene = lockAt(range);
  stockPds(scene.target, 0);
  for (let t = 0; supported && t < 120 && !scene.locker.units.avionics.fireControl.HasSolution; t++)
    stepEncounter(scene.encounter, 1);
  if (supported) expect(scene.locker.units.avionics.fireControl.HasSolution).toBe(true);
  // Receiver tests start with an already refined observation, not the initial track bias.
  const track = scene.locker.sensors.contacts.RecordByNumber(scene.number)!;
  setFixtureEstimate(track, { pos: { ...scene.target.helm.s.pos }, vel: { x: 0, y: 0 } });
  applyOrder(scene.locker, { kind: 'fireControl', on: supported });
  const round = placedRound(scene.encounter, scene.locker.id, { x: range - 500, y: 0 }, 0);
  Object.assign(round, { trackNumber: scene.number, seekerOn: true });
  round.aim = { pos: { ...scene.target.helm.s.pos }, vel: { x: 0, y: 0 }, time: scene.encounter.tick * SIM_DT };
  return { ...scene, round, step: () => stepEncounter(scene.encounter, SIM_DT) };
}

test.each([false, true])('a noise jammer can deny SARH reception at the seeker (FC support=%s)', supported => {
  const clear = receiverTrial(supported, 15000);
  clear.step();
  expect(clear.round.homing).toBe(clear.target.id);
  expect(clear.round.mode).toBe(supported ? eGuidanceMode.SemiActive : eGuidanceMode.Active);
  const jammed = receiverTrial(supported, 15000);
  applyOrder(jammed.target, { kind: 'jammer', on: true });
  jammed.step();
  if (supported) expect(jammed.locker.sensors.radar.illuminated).toBe(jammed.target.id);
  expect(jammed.round.homing).toBeNull();
});

test.each([false, true])('DRFM supplies a virtual SARH aim, expires, and never inserts a physical fuse target (FC support=%s)', supported => {
  const scene = receiverTrial(supported);
  const { target, round, encounter } = scene;
  target.helm.s.heading = 0;
  const key = 1_000_001;
  target.ew.drfm.ghosts = [{ key, range_km: 20, bearing: .02, radial_kms: .5 }];
  target.ew.drfm.until = 1000;
  scene.step();
  expect(round.homing).toBeNull();
  expect(round.aim.pos.y).toBeGreaterThan(5);
  expect(round.aim.pos.x).toBeGreaterThan(target.helm.s.pos.x + 10);
  expect(encounter.snapshot.some(object => object.id === key)).toBe(false);
  expect(encounter.environment.objects.some(object => object.id === key)).toBe(false);
  expect(encounter.torpedoes).toContain(round);
  expect(round.virtualHoming).toBe(key);
  expect(hasSeekerTarget(round)).toBe(true);
  if (!supported) expect(target.rwr.seeker).toBe(true);
  target.ew.drfm.until = 0;
  scene.step();
  expect(round.homing).toBe(target.id);
  expect(round.virtualHoming).toBeNull();
  expect(round.aim.pos.y).toBeCloseTo(target.helm.s.pos.y, 8);
});

test('expired DRFM with no replacement echo leaves a dated estimate, not a permanently held phantom', () => {
  const scene = receiverTrial(false);
  scene.target.helm.s.heading = 0;
  scene.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: 20, bearing: .02, radial_kms: .5 }];
  scene.target.ew.drfm.until = 1000;
  scene.step();
  expect(scene.round.virtualHoming).toBe(1_000_001);
  expect(scene.round.homing).toBeNull();
  expect(scene.target.rwr.seeker).toBe(true);
  scene.step();
  const transmission = scene.encounter.snapshot.find(source => source.id === scene.round.id)!.transmissions![0];
  expect(transmission.boresight?.receiverId).toBe(scene.target.id);
  expect(transmission.boresight?.receiverId).not.toBe(1_000_001);
  const lastFix = scene.round.aim.time;
  scene.target.ew.drfm.until = 0;
  scene.target.helm.s.pos.y = 2000;
  scene.step();
  expect(hasSeekerTarget(scene.round)).toBe(false);
  expect(scene.round.homing).toBeNull();
  expect(scene.target.rwr.seeker).toBe(false);
  expect(scene.round.aim.time).toBe(lastFix);
  expect(scene.round.held).toBe(true);
  scene.step();
  expect(scene.encounter.snapshot.find(source => source.id === scene.round.id)!.transmissions![0].boresight).toBeUndefined();
});

test('a detectable semi-active DRFM reply can win even when the physical hull echo is below threshold', () => {
  const scene = receiverTrial(true, 15000);
  scene.target.helm.s.heading = 0;
  const rcs = scene.encounter.snapshot.find(source => source.id === scene.target.id)!.rcs;
  const reach = semiActiveReach_km(TORPEDOES.sarh.seeker.semiActive!, scene.locker.sensors.radar.spec.fireControl, 1, rcs / 2, 15000);
  scene.round.pos.x = 15000 - reach;
  scene.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: 0, bearing: 0, radial_kms: 0 }];
  scene.target.ew.drfm.until = 1000;
  scene.step();
  expect(scene.round.mode).toBe(eGuidanceMode.SemiActive);
  expect(scene.round.virtualHoming).toBe(1_000_001);
  expect(scene.round.homing).toBeNull();
});

test('a virtual echo uses its physical source range and cannot spoof a source outside the transmitted basket', () => {
  const distant = receiverTrial(false, 15000);
  distant.round.pos = { x: 100, y: 0 };
  distant.round.aim.pos = { x: 500, y: 0 };
  distant.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: -14500, bearing: 0, radial_kms: 0 }];
  distant.target.ew.drfm.until = 1000;
  distant.step();
  expect(hasSeekerTarget(distant.round)).toBe(false);
  const offAxis = receiverTrial(false);
  offAxis.target.helm.s.pos.y = 1000;
  offAxis.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: -618, bearing: -Math.atan2(1000, 500), radial_kms: 0 }];
  offAxis.target.ew.drfm.until = 1000;
  offAxis.step();
  expect(hasSeekerTarget(offAxis.round)).toBe(false);
});

test('flying through a DRFM aim in empty space does not trip the physical proximity fuse', () => {
  const scene = receiverTrial(false, 4000);
  scene.round.pos = { x: 3350, y: 0 };
  scene.round.vel = { x: 20, y: 0 };
  scene.round.aim.pos = { x: 3400, y: 0 };
  scene.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: -600, bearing: 0, radial_kms: 0 }];
  scene.target.ew.drfm.until = 1000;
  scene.step();
  expect(scene.round.virtualHoming).toBe(1_000_001);
  for (let second = 0; second < 10; second++) stepEncounter(scene.encounter, 1);
  expect(scene.round.pos.x).toBeGreaterThan(3400);
  expect(scene.encounter.torpedoes).toContain(scene.round);
  expect((scene.encounter.combatReports.get(scene.locker.id) ?? []).some(report => report.kind === 'hit')).toBe(false);
});

test('ARM receiver ignores IFF bursts and another recipient\'s directed FC and uses inverse-square received salience', () => {
  const params = { carrier_GHz: 15, prf_kHz: 20, pulse_us: 5 };
  const source = at(2, 1000, 0, { transmissions: [
    { kind: eEmitterKind.Iff, power: 1e12, params },
    { kind: eEmitterKind.FireControl, power: 1e9, receiverId: 99, params },
    { kind: eEmitterKind.Jammer, power: 10, params },
  ] });
  expect(receivedRf(source, 5, { x: 0, y: 0 })).toBeCloseTo(10 / 1e6, 12);
  expect(receivedRf(source, 5, { x: 500, y: 0 })).toBeCloseTo(10 / 250000, 12);
  expect(receivedRf({ ...source, transmissions: [] }, 5, { x: 0, y: 0 })).toBe(0);
});

test('the launcher jammer is received too; excluding the launcher as a target does not hide its noise', () => {
  const scene = receiverTrial(false);
  scene.locker.helm.s.pos = { x: scene.round.pos.x - 10, y: 0 };
  applyOrder(scene.locker, { kind: 'jammer', on: true });
  scene.step();
  expect(scene.round.homing).toBeNull();
});

test.each([false, true])('the receiver measures offset to the reflecting cloud edge (FC support=%s)', supported =>
{
    for (const age of [1, 800])
    {
        const scene = receiverTrial(supported);
        scene.target.helm.s.heading = 0;
        // Keep return strength fixed. Only the older cloud reaches the predicted bearing and range.
        scene.encounter.environment.objects.push({
            id: 1000, kind: eObjectKind.Chaff, born: -age,
            pos: { x: 3018, y: 0 }, vel: { x: 0, y: 0 }, rcs: 100, ir: 0,
        });
        scene.step();
        expect(scene.round.homing).toBe(age === 1 ? scene.target.id : 1000);
    }
});

test('semi-active reception rejects bright chaff inside seeker FOV but outside the illuminator beam', () => {
  const scene = receiverTrial(true);
  const track = scene.locker.sensors.contacts.RecordByNumber(scene.number)!;
  setFixtureEstimate(track, { uncertainty: Math.sqrt(.02), gateError: Math.sqrt(.02), velocityVariance: .0001 });
  scene.encounter.environment.objects.push({ id: 1000, kind: eObjectKind.Chaff,
    pos: { x: 2950, y: 60 }, vel: { x: 0, y: 0 }, rcs: 1e6, ir: 0 });
  scene.step();
  expect(scene.locker.sensors.radar.illuminated).toBe(scene.target.id);
  expect(scene.round.mode).toBe(eGuidanceMode.SemiActive);
  expect(scene.round.homing).toBe(scene.target.id);
});

test('ARM selects the strongest received deliberate RF emission in view, including a noise jammer off its original bearing', () => {
  const scene = receiverTrial(false);
  const jammer = createSpaceShip(3, { side: eSide.Blue, hullNumber: 12 }, new PlayerHelm());
  jammer.helm.s.pos = { x: 3000, y: 100 };
  stockPds(jammer, 0);
  applyOrder(jammer, { kind: 'jammer', on: true });
  applyOrder(scene.target, { kind: 'radar', on: true });
  scene.encounter.ships.push(jammer);
  scene.round.type = 'arm';
  scene.step();
  expect(scene.round.mode).toBe(eGuidanceMode.AntiRadiation);
  expect(scene.round.homing).toBe(jammer.id);
});

test('RF jamming and DRFM do not create targets for a fitted infrared receiver', () => {
  const original = TORPEDOES.arm.seeker;
  TORPEDOES.arm.seeker = { infrared: original.infrared };
  try {
    const scene = receiverTrial(false);
    scene.round.type = 'arm';
    scene.round.pos.x = scene.target.helm.s.pos.x - 10;
    applyOrder(scene.target, { kind: 'jammer', on: true });
    scene.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: 20, bearing: .02, radial_kms: .5 }];
    scene.target.ew.drfm.until = 1000;
    scene.step();
    expect(scene.round.mode).toBe(eGuidanceMode.Infrared);
    expect(scene.round.homing).toBe(scene.target.id);
  } finally {
    TORPEDOES.arm.seeker = original;
  }
});
