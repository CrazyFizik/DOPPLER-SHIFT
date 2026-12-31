import { fitTestRound } from '../../fixtures/roundFit';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { encounterTime, stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { eSide } from '../../../src/sim/ship/enums';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { SeekerContact } from '../../../src/sim/weapons/torpedo/SeekerContact';
import { flightCommand } from '../../fixtures/guidance';
import { receivedRf, semiActiveReach_km } from '../../../src/sim/weapons/physics/seekerSignals';
import { eEmitterKind } from '../../../src/sim/sensors/enums';
import { at, setFixtureEstimate } from '../../fixtures/sensors';
import { lockAt } from '../../fixtures/fireControl';
import { placedRound, resumeRound } from '../../fixtures/weapons';

function receiverTrial(supported: boolean, range = 3000, fuel = 0) {
  const scene = lockAt(range);
  scene.target.Pds.Issue(0);
  for (let t = 0; supported && t < 120 && !scene.locker.units.avionics.fireControl.HasSolution; t++)
    stepEncounter(scene.encounter, 1);
  if (supported) expect(scene.locker.units.avionics.fireControl.HasSolution).toBe(true);
  // Receiver tests start with an already refined observation, not the initial track bias.
  const track = scene.locker.sensors.contacts.RecordByNumber(scene.number)!;
  setFixtureEstimate(track, { pos: { ...scene.target.helm.s.pos }, vel: { x: 0, y: 0 } });
  applyOrder(scene.locker, { kind: 'fireControl', on: supported });
  const round = placedRound(scene.encounter, scene.locker.id, { x: range - 500, y: 0 }, fuel, {
    trackNumber: scene.number, seekerOn: true,
    aim: { pos: { ...scene.target.helm.s.pos }, vel: { x: 0, y: 0 }, time: encounterTime(scene.encounter) },
  });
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

test.each(['arm', 'sarh'] as const)('%s turns on angular evidence and spends forward impulse on Doppler', type =>
{
    const model = TORPEDOES[type];
    const speed = model.motor.cruise_kms;
    const round = { ...receiverTrial(false).round.Snapshot(), type, pos: { x: 0, y: 0 },
        vel: { x: speed, y: 0 }, deltaVLeft: 1, armed: true };
    const command = (doppler: number, x = 0) =>
    {
        const bearing = { Angle_rad: 0, Rate_rad_s: .0002, Radial_kms: doppler };
        return flightCommand({ ...round, pos: { x, y: 0 } }, { bearing }, 1, model).Acceleration;
    };
    const steady = command(-speed);
    expect(steady.x).toBeCloseTo(0, 12);
    expect(steady.y).toBeGreaterThan(0);
    expect(command(-speed, 3800)).toEqual(steady);
    const deceptive = command(-speed + .5);
    expect(deceptive.x).toBeGreaterThan(0);
    const scale = type === 'sarh' ? (speed - .5) / speed : 1;
    expect(deceptive.y).toBeCloseTo(steady.y * scale, 12);
});

test.each([false, true])('a radar seeker steers on the same signal for any added delay (FC support=%s)', supported =>
{
    const sample = (range_km: number, radial_kms: number) =>
    {
        const scene = receiverTrial(supported, 3000, 1);
        scene.target.helm.s.heading = 0;
        scene.target.helm.s.vel = { x: 0, y: .25 };
        scene.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km, bearing: 0, radial_kms }];
        scene.target.ew.drfm.until = 1000;
        for (let i = 0; i < 5; i++) scene.step();
        return scene.round;
    };
    const near = sample(10, -.5);
    const far = sample(800, -.5);
    expect(far.virtualHoming).toBe(1_000_001);
    expect(far.deltaVLeft).toBeLessThan(1);
    expect(far.vel.y).toBeGreaterThan(0);
    expect(far.vel).toEqual(near.vel);
    expect(far.deltaVLeft).toEqual(near.deltaVLeft);
    expect(far.aim.acceleration).toEqual(near.aim.acceleration);
    expect(far.aim.acceleration).toBeUndefined();
    expect(far.aim).toEqual(near.aim);
    expect(far.aim).not.toHaveProperty('pos');
});

test.each([false, true])('one emitter keeps its observed turn through a delay-only handoff (FC support=%s)', supported =>
{
    const reference = receiverTrial(supported, 3000, 1);
    const delayed = receiverTrial(supported, 3000, 1);
    for (const scene of [reference, delayed])
    {
        scene.target.helm.s.heading = 0;
        scene.step();
        scene.target.helm.s.vel.y = .01;
        scene.step();
        expect(scene.round.aim.bearing?.Rate_rad_s).toBeGreaterThan(0);
    }
    const repeater = delayed.target.ew.drfm;
    repeater.ghosts = [{ key: 1_000_001, range_km: 20, bearing: 0, radial_kms: 0 }];
    for (const until of [1000, 0])
    {
        repeater.until = until;
        reference.step();
        delayed.step();
        expect(delayed.round.virtualHoming).toBe(until ? 1_000_001 : null);
        expect(delayed.round.aim.bearing).toEqual(reference.round.aim.bearing);
        expect(delayed.round.vel).toEqual(reference.round.vel);
    }
});

test.each([false, true])('DRFM changes local Doppler, never the signal direction or physical fuse scene (FC support=%s)', supported => {
  const scene = receiverTrial(supported);
  const { target, round, encounter } = scene;
  target.helm.s.heading = 0;
  const key = 1_000_001;
  target.ew.drfm.ghosts = [{ key, range_km: 20, bearing: .02, radial_kms: .5 }];
  target.ew.drfm.until = 1000;
  scene.step();
  expect(round.homing).toBeNull();
  expect(round.aim.bearing?.Angle_rad).toBeCloseTo(0, 10);
  expect(round.aim.bearing?.Radial_kms).toBeCloseTo(.5 - round.vel.x, 10);
  expect(round.aim).not.toHaveProperty('pos');
  expect(round.aim).not.toHaveProperty('vel');
  expect(encounter.snapshot.some(object => object.id === key)).toBe(false);
  expect(encounter.environment.objects.some(object => object.id === key)).toBe(false);
  expect(encounter.torpedoes).toContain(round);
  expect(round.virtualHoming).toBe(key);
  expect(SeekerContact.HasTarget(round)).toBe(true);
  if (!supported) expect(target.rwr.seeker).toBe(true);
  // A Doppler step changes reported closure while the same channel still sees the same emitter.
  target.ew.drfm.until = 0;
  scene.step();
  expect(round.homing).toBe(target.id);
  expect(round.virtualHoming).toBeNull();
  expect(round.aim.bearing?.Rate_rad_s).toBeCloseTo(0, 10);
  expect(round.aim.bearing?.Radial_kms).toBeCloseTo(-round.vel.x, 10);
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
  expect(SeekerContact.HasTarget(scene.round)).toBe(false);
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
  scene.round = resumeRound(scene.encounter, scene.round, { pos: { x: 15000 - reach, y: 0 } });
  scene.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: 0, bearing: 0, radial_kms: 0 }];
  scene.target.ew.drfm.until = 1000;
  scene.step();
  expect(scene.round.mode).toBe(eGuidanceMode.SemiActive);
  expect(scene.round.virtualHoming).toBe(1_000_001);
  expect(scene.round.homing).toBeNull();
});

test('a virtual echo uses its physical source range and cannot spoof a source outside the transmitted basket', () => {
  const distant = receiverTrial(false, 15000);
  distant.round = resumeRound(distant.encounter, distant.round, {
    pos: { x: 100, y: 0 },
  });
  distant.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: -14500, bearing: 0, radial_kms: 0 }];
  distant.target.ew.drfm.until = 1000;
  distant.step();
  expect(SeekerContact.HasTarget(distant.round)).toBe(false);
  const offAxis = receiverTrial(false);
  offAxis.target.helm.s.pos.y = 1000;
  offAxis.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: -618, bearing: -Math.atan2(1000, 500), radial_kms: 0 }];
  offAxis.target.ew.drfm.until = 1000;
  offAxis.step();
  expect(SeekerContact.HasTarget(offAxis.round)).toBe(false);
});

test('flying through a DRFM aim in empty space does not trip the physical proximity fuse', () => {
  const scene = receiverTrial(false, 4000);
  scene.round = resumeRound(scene.encounter, scene.round, {
    pos: { x: 3350, y: 0 }, vel: { x: 20, y: 0 },
  });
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

test.each([false, true])('the receiver cannot rank a return by depth or cloud radius (FC support=%s)', supported =>
{
    for (const age of [1, 800])
    {
        const scene = receiverTrial(supported);
        scene.target.helm.s.heading = 0;
        // The two radii differ. The signal strength and the direction are identical.
        scene.encounter.environment.objects.push({
            id: 1000, kind: eObjectKind.Chaff, born: -age,
            pos: { x: 3018, y: 0 }, vel: { x: 0, y: 0 }, rcs: 100, ir: 0,
        });
        scene.step();
        expect(scene.round.homing).toBe(1000);
    }
});

test('semi-active reception rejects bright chaff inside seeker FOV but outside the illuminator beam', () => {
  const scene = receiverTrial(true);
  const track = scene.locker.sensors.contacts.RecordByNumber(scene.number)!;
  setFixtureEstimate(track, { uncertainty: Math.sqrt(.02), gateError: Math.sqrt(.02), velocityVariance: .0001 });
  scene.encounter.environment.objects.push({ id: 1000, kind: eObjectKind.Chaff,
    // 7.22° off the seeker axis and 1.11° off the ship's illumination axis.
    pos: { x: 2950, y: 57 }, vel: { x: 0, y: 0 }, rcs: 1e6, ir: 0 });
  scene.step();
  expect(scene.locker.sensors.radar.illuminated).toBe(scene.target.id);
  expect(scene.round.mode).toBe(eGuidanceMode.SemiActive);
  expect(scene.round.homing).toBe(scene.target.id);
});

test.each([1.6, 3.7])('ARM ranks a nearby jammer only inside the cued field (offset %d km)', offset => {
  const scene = receiverTrial(false);
  const jammer = createSpaceShip(3, { side: eSide.Blue, hullNumber: 12 }, new PlayerHelm());
  // A 400 kW L-band search radar is much louder than a 0.5 kW wideband X-band jammer at one distance:
  // the jammer flies 15 km ahead of the round so inverse-square salience favours it. Offsets give 6.1° and 14.0°.
  jammer.helm.s.pos = { x: 2515, y: offset };
  jammer.Pds.Issue(0);
  applyOrder(jammer, { kind: 'jammer', on: true });
  applyOrder(scene.target, { kind: 'radar', on: true });
  scene.encounter.Join(jammer);
  scene.round = resumeRound(scene.encounter, scene.round, { type: 'arm' });
  scene.step();
  expect(scene.round.mode).toBe(eGuidanceMode.AntiRadiation);
  expect(scene.round.homing).toBe(offset === 1.6 ? jammer.id : scene.target.id);
});

test('RF jamming and DRFM do not create targets for a fitted infrared receiver', () => {
  const restore = fitTestRound('arm', spec => ({ ...spec, seeker: { infrared: spec.seeker.infrared } }));
  try {
    const scene = receiverTrial(false);
    scene.round = resumeRound(scene.encounter, scene.round, {
      type: 'arm', pos: { x: scene.target.helm.s.pos.x - 10, y: 0 },
    });
    applyOrder(scene.target, { kind: 'jammer', on: true });
    scene.target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: 20, bearing: .02, radial_kms: .5 }];
    scene.target.ew.drfm.until = 1000;
    scene.step();
    expect(scene.round.mode).toBe(eGuidanceMode.Infrared);
    expect(scene.round.homing).toBe(scene.target.id);
    expect(scene.round.aim.bearing?.Radial_kms).toBeUndefined();
  } finally {
    restore();
  }
});

test.each([0, 3, 30])('a round on an echo %d km behind the hull still bursts at the hull it passes', behind => {
  const scene = receiverTrial(false, 4000);
  const { target } = scene;
  scene.round = resumeRound(scene.encounter, scene.round, {
    pos: { x: 3900, y: 0 }, vel: { x: 8, y: 0 },
  });
  // Bow on, the repeater outshines the hull.
  target.helm.s.heading = 0;
  target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: behind, bearing: 0, radial_kms: 0 }];
  target.ew.drfm.until = 1000;
  for (let second = 0; second < 20; second++)
  {
    stepEncounter(scene.encounter, 1);
    if (second === 5) expect(scene.round.virtualHoming).toBe(1_000_001);
  }
  expect(scene.encounter.detonations.some(burst => burst.id === scene.round.id)).toBe(true);
});

test('a repeater answers late: every image stands behind its ship', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const scene = lockAt(4000);
    applyOrder(scene.target, { kind: 'drfm' });
    stepEncounter(scene.encounter, 1);
    expect(scene.target.ew.drfm.ghosts.length).toBeGreaterThan(0);
    for (const ghost of scene.target.ew.drfm.ghosts) expect(ghost.range_km).toBeGreaterThan(0);
  }
});

test('a DRFM speed error can turn the reported ARM closure into recession without changing its bearing', () => {
  const scene = receiverTrial(false, 3000);
  const { target } = scene;
  target.helm.s.heading = 0;
  applyOrder(target, { kind: 'radar', on: true });
  target.ew.drfm.ghosts = [{ key: 1_000_001, range_km: 50, bearing: 0, radial_kms: 4.5 }];
  target.ew.drfm.until = 1000;
  scene.round = resumeRound(scene.encounter, scene.round, { type: 'arm', vel: { x: 2, y: 0 } });
  scene.step();
  expect(scene.round.mode).toBe(eGuidanceMode.AntiRadiation);
  expect(scene.round.homing).toBe(target.id);
  expect(scene.round.virtualHoming).toBeNull();
  expect(scene.round.aim.bearing?.Radial_kms).toBeCloseTo(2.5, 6);
  expect(scene.round.aim.bearing?.Angle_rad).toBeCloseTo(0, 10);
  expect(scene.round.aim).toMatchObject({ close: false });
});

test('active radar ranks the ship above a weaker return on the same bearing', () => {
  const scene = receiverTrial(false, 3000);
  // Place a huge 10 km asteroid (1.57e7 m^2 RCS) 9,500 km behind the target corvette along the same bearing.
  scene.encounter.environment.objects.push({
    id: 9_001, kind: eObjectKind.Asteroid, pos: { x: 12_500, y: 0 }, vel: { x: 0, y: 0 },
    rcs: 1.57e7, ir: 0, radius_km: 10,
  });
  scene.step();
  expect(scene.round.mode).toBe(eGuidanceMode.Active);
  expect(scene.round.homing).toBe(scene.target.id);
});
