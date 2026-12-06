import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { KESTREL_BLUEPRINT, SHIPS, type ShipBlueprint } from '../src/sim/blueprints';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { FIRE_CONTROL, type FireControlMark } from '../src/sim/sensors/radarBlueprints';
import { updateTracker } from '../src/sim/sensors/tracker';
import { eUnitStatus, eSide } from '../src/sim/ship/enums';
import { eRangeSensor } from '../src/sim/sensors/enums';
import { eFireControlMode } from '../src/sim/sensors/enums';
import { eGuidanceMode } from '../src/sim/weapons/enums';
import { TORPEDOES } from '../src/sim/weapons/torpedoBlueprints';
import { requiresIllumination } from '../src/sim/weapons/torpedo';
import { shipView } from '../src/sim/ship/view';
import { placedRound } from './fixtures/weapons';

/** A corvette whose radar set carries the given fire-control mark. */
function blueprint(mark: FireControlMark): ShipBlueprint {
  return { ...KESTREL_BLUEPRINT, radar: { ...KESTREL_BLUEPRINT.radar, fireControl: FIRE_CONTROL[mark] } };
}

/**
 * A locker at the origin and a target `range` km east of it; the locker holds a confirmed ranged
 * track of the target, its fire control on, and orders a LOCK. One encounter tick later the
 * target's radar warning receiver has listened.
 */
function lockAt(range: number, mark: FireControlMark = 'mk2', targetEsm = true) {
  const locker = createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: blueprint(mark) }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  locker.helm.s = { ...locker.helm.s, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
  target.helm.s = { ...target.helm.s, pos: { x: range, y: 0 }, vel: { x: 0, y: 0 } };
  if (!targetEsm) target.units.avionics.esm.condition = { status: eUnitStatus.Offline, health: 0 };
  for (const time of [-120, -60, 0]) {
    updateTracker(locker.sensors.tracker, [{
      kind: eRangeSensor.Radar, objectId: target.id, pos: { x: range, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
      range, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
    }], [], time, locker.helm.s.pos);
  }
  const number = locker.sensors.tracker.tracks.find((track) => track.key === target.id)!.number;
  applyOrder(locker, { kind: 'fireControl', on: true });
  applyOrder(locker, { kind: 'lock', track: number });
  const encounter = createEncounter(3, [locker, target]);
  stepEncounter(encounter, SIM_DT);
  return { locker, target, encounter, number };
}

test('three fire-control marks: Mk I 15,000 km (Swift), Mk II 20,000 km (Raven, Burevestnik), Mk III 30,000 km (Resolute)', () => {
  expect([FIRE_CONTROL.mk1.range_km, FIRE_CONTROL.mk2.range_km, FIRE_CONTROL.mk3.range_km]).toEqual([15_000, 20_000, 30_000]);
  const fitted = Object.fromEntries(Object.entries(SHIPS).map(([key, bp]) => [key, `${bp.radar.id}/${bp.radar.fireControl.id}`]));
  expect(fitted).toEqual({ swift: 'mr20/mk1', pike: 'mr20/mk2', burevestnik: 'mr25/mk2', sentinel: 'mr30/mk3', trader: 'mr25/none', bogatyr: 'mr25/none' });
  // Burevestnik's search and fire-control radars together.
  expect(KESTREL_BLUEPRINT.radar.mass_t + KESTREL_BLUEPRINT.radar.fireControl.mass_t).toBe(6);
});

test('a LOCK within the fire-control range lights the target RWR, with the bearing to the locker', () => {
  const { locker, target, number } = lockAt(15_000);
  expect(locker.sensors.radar.lock).toBe(number);
  expect(target.rwr.lock).toBe(true);
  expect(target.rwr.lockBearings).toHaveLength(1);
  expect(Math.abs(Math.cos(target.rwr.lockBearings[0]) + 1)).toBeLessThan(1e-6);
  // A LOCK alone is no launch.
  expect(target.rwr.launch).toBe(false);
  expect(target.rwr.seeker).toBe(false);
});

test('no LOCK beyond the mark\'s range, so no warning: each mark reaches as far as its range', () => {
  for (const [range, mark, locks] of [
    [18_000, 'mk1', false], [18_000, 'mk2', true],
    [25_000, 'mk2', false], [25_000, 'mk3', true],
    [32_000, 'mk3', false],
  ] as const) {
    const { locker, target } = lockAt(range, mark);
    expect(locker.sensors.radar.lock !== null).toBe(locks);
    expect(target.rwr.lock).toBe(locks);
  }
});

test('a LOCK drops when the target leaves the fire-control range, and the warning goes out', () => {
  const { locker, target, encounter } = lockAt(19_000);
  expect(target.rwr.lock).toBe(true);
  // The track (our estimate) moves out past the Mk II's 20,000 km.
  const track = locker.sensors.tracker.tracks.find((t) => t.key === target.id)!;
  track.pos = { x: 21_000, y: 0 };
  target.helm.s = { ...target.helm.s, pos: { x: 21_000, y: 0 } };
  stepEncounter(encounter, SIM_DT);
  expect(locker.sensors.radar.lock).toBeNull();
  expect(target.rwr.lock).toBe(false);
});

test('without its ESM receiver the target hears no LOCK, though it is held', () => {
  const { locker, target } = lockAt(15_000, 'mk2', false);
  expect(locker.sensors.radar.lock).not.toBeNull();
  expect(target.rwr.lock).toBe(false);
  expect(target.rwr.lockBearings).toHaveLength(0);
});

test('without its fire-control radar a ship cannot LOCK, though its search radar works', () => {
  const locker = createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: blueprint('mk2') }, new PlayerHelm());
  locker.units.avionics.fireControl.condition = { status: eUnitStatus.Offline, health: 0 };
  applyOrder(locker, { kind: 'radar', on: true });
  applyOrder(locker, { kind: 'fireControl', on: true });
  expect(locker.sensors.radar.on).toBe(true);
  expect(locker.sensors.radar.fireControlOn).toBe(false);
});

test('TRACK becomes ILLUM at launch and stays red while the opened semi-active seeker searches', () => {
  const { locker, target, encounter, number } = lockAt(15_000);
  const view = () => shipView(locker, null, encounter.tick * SIM_DT, encounter.environment, encounter.torpedoes);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Track);
  applyOrder(locker, { kind: 'launch', track: number, tube: 0 });
  stepEncounter(encounter, SIM_DT);
  const round = encounter.torpedoes[0];
  expect(round).toBeDefined();
  expect(round.seekerOn).toBe(false);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Illuminate);
  expect(view().radar.illuminating).toBe(true);
  expect(target.rwr.launchBearings).toHaveLength(1);
  expect(target.rwr.lockBearings).toHaveLength(0);

  // Force the open receiver far outside acquisition range; support must not depend on a fix.
  round.seekerOn = true;
  round.pos = { x: -100_000, y: 0 };
  stepEncounter(encounter, SIM_DT);
  expect(round.homing).toBeNull();
  expect(round.mode).toBe(eGuidanceMode.Active);
  expect(target.rwr.launch).toBe(true);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Illuminate);

  locker.units.avionics.fireControl.condition = { status: eUnitStatus.Offline, health: 0 };
  stepEncounter(encounter, SIM_DT);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Off);
  expect(target.rwr.launchBearings).toHaveLength(0);
});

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

test('an autonomous-first seeker frees illumination after acquisition; semi-active priority does not', () => {
  const { locker, target, encounter, number } = lockAt(15_000);
  const round = placedRound(encounter, locker.id, { x: 12_000, y: 0 }, 0);
  Object.assign(round, { trackNumber: number, seekerOn: true, mode: eGuidanceMode.Active, homing: target.id });
  const preferredActive = { ...TORPEDOES.fast,
    seeker: { active: TORPEDOES.fast.seeker.active, semiActive: TORPEDOES.fast.seeker.semiActive } };
  expect(requiresIllumination(round)).toBe(true);
  expect(requiresIllumination(round, preferredActive)).toBe(false);
  round.homing = null;
  round.mode = null;
  expect(requiresIllumination(round, preferredActive)).toBe(true);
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
