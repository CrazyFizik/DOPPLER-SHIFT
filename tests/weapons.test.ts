import { FOUR_TUBES, duel, raiderTrack, hullAfter, placedRound } from './fixtures/weapons';
import { eReport } from '../src/game/enums';
import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, shatter, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, fireControlEffectiveness, PlayerHelm, type Order, pdsAmmo, stockPds } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { lockInterval } from '../src/sim/sensors/radar';
import { trackPosition } from '../src/sim/sensors/tracker';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { TRADER_BLUEPRINT } from '../src/sim/blueprints';
import { fragmentDamage, irPickupRange, TORPEDOES } from '../src/sim/weapons/torpedoBlueprints';
import { combatFeedback } from '../src/game/combatFeedback';
import { guidance, guidanceLaw, type Torpedo } from '../src/sim/weapons/torpedo';
import { warningText } from '../src/game/bridgeWarnings';
import { eSide, eUnitStatus } from '../src/sim/ship/enums';
import { eTrackStatus, eObjectKind } from '../src/sim/sensors/enums';
import { ePastEstimate, eGuidanceMode } from '../src/sim/weapons/enums';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

/** The log without the contact picture's call-outs: these tests follow the rounds alone. */
const weaponFeedback = (encounter: Parameters<typeof combatFeedback>[0], shipId: number) =>
  combatFeedback(encounter, shipId).filter((event) => event.kind !== 'contact');

test('a near miss bursts at its closest approach: the fragment field strikes every ship inside it', () => {
  const { player, raider, encounter, step } = duel();
  // A neutral ship sits by the raider; the torpedo passes them at 15 and 10 km.
  const bystander = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), { orders: () => [] });
  encounter.ships.push(bystander);
  stockPds(raider, 0);
  const at = raider.helm.s.pos;
  raider.helm.s.vel = { x: 0, y: 0 };
  bystander.helm.s.pos = { x: at.x, y: at.y - 25 };
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'fast', mode: null, closest: null,
    pos: { x: at.x - 300, y: at.y - 15 }, vel: { x: 3, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: false, burning: false,
    aim: { pos: { x: at.x + 10_000, y: at.y - 15 }, vel: { x: 0, y: 0 }, time: 0 }, launched: encounter.tick * SIM_DT,
  });
  step(200);
  expect(encounter.torpedoes).toHaveLength(0);
  const expected = (d: number) => hullAfter(raider, fragmentDamage(TORPEDOES.fast, d));
  expect(raider.weapons.hull).toBeCloseTo(expected(15), 0);
  expect(bystander.weapons.hull).toBeCloseTo(expected(10), 0);
  // The neutral bystander is named in our log as a non-hostile ship struck.
  expect(combatFeedback(encounter, player.id).filter((event) => event.weapon === 1).map((event) => event.kind)).toEqual(['collateral', 'hit']);
  expect(encounter.disarmed).toEqual([]);
});

test('each tube has its own loader: a change of type unloads that tube into the magazine and reloads it', () => {
  const { player, encounter, step, order } = duel();
  const w = player.weapons;
  expect(w.tubes.map((tube) => tube.loaded)).toEqual(['fast', 'fast', 'fast', 'fast']);
  // The magazine is the blueprint loadout, four FAST of it in the tubes.
  const fast = FOUR_TUBES.loadout.fast! - 4;
  const arm = FOUR_TUBES.loadout.arm!;
  const aboard = fast + arm + 4;
  expect(w.stores).toEqual({ fast, arm });
  expect(w.magazine).toBe(aboard);
  // Each tube has its own loader: tube 2 goes to ARM, the others keep FAST ready.
  order({ kind: 'tubeLoad', tube: 1, type: 'arm' });
  step(SIM_DT);
  expect(w.stores).toEqual({ fast: fast + 1, arm: arm - 1 });
  expect(w.tubes.map((tube) => tube.loaded)).toEqual(['fast', 'arm', 'fast', 'fast']);
  const view = () => shipView(player, null, encounter.tick * SIM_DT).weapons;
  expect(view().tubesReady).toBe(3);
  expect(view().tubeLoaders).toEqual(['fast', 'arm', 'fast', 'fast']);
  step(WEAPON_TUNING.tubes.reload_s);
  expect(view().tubesReady).toBe(4);
  expect(w.magazine).toBe(aboard);
  // A loader set to the type already in the tube changes nothing.
  order({ kind: 'tubeLoad', tube: 0, type: 'fast' });
  step(SIM_DT);
  expect(view().tubesReady).toBe(4);
});

test('SALVO fires every ready tube one after another; a tube key fires that tube alone', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const track = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  order({ kind: 'launch', track, tube: 2 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(player.weapons.tubes[2].readyAt).toBeGreaterThan(encounter.tick * SIM_DT);
  order({ kind: 'launch', track, tube: 2 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  order({ kind: 'salvo', track });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(2);
  step(WEAPON_TUNING.tubes.salvoInterval_s * 2 + 1);
  expect(encounter.torpedoes).toHaveLength(4);
  // With no tube ready the salvo ends.
  step(WEAPON_TUNING.tubes.salvoInterval_s);
  expect(player.weapons.salvo).toBeNull();
  const times = combatFeedback(encounter, player.id).filter((event) => event.kind === 'launch').map((event) => event.time);
  expect(times[2] - times[1]).toBeCloseTo(WEAPON_TUNING.tubes.salvoInterval_s, 6);
});

test('FAST leaves only under the LOCK, and the target hears LAUNCH on the illuminator from the tube', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const track = raiderTrack(player, raider);
  // No LOCK: no channel for a semi-active round, the tube stays loaded.
  order({ kind: 'launch', track, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(0);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  step(SIM_DT);
  expect(raider.rwr.lock).toBe(true);
  expect(raider.rwr.launch).toBe(false);
  order({ kind: 'launch', track, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(encounter.torpedoes[0].seekerOn).toBe(false);
  expect(raider.rwr.launch).toBe(true);
  const toPlayer = Math.atan2(player.helm.s.pos.y - raider.helm.s.pos.y, player.helm.s.pos.x - raider.helm.s.pos.x);
  expect(Math.abs(Math.atan2(Math.sin(raider.rwr.launchBearings[0] - toPlayer), Math.cos(raider.rwr.launchBearings[0] - toPlayer)))).toBeLessThan(1e-6);
  // The LOCK dropped: the illumination is gone with it.
  order({ kind: 'lock', track: null });
  order({ kind: 'fireControl', on: false });
  step(SIM_DT);
  expect(raider.rwr.launch).toBe(false);
});

test('each PDS mount engages one torpedo, nearest first; an empty mount reloads from the reserve', () => {
  const { player, raider, encounter, step } = duel();
  const set = raider.blueprint.pds;
  expect(set.mounts).toBe(2);
  raider.helm.s.vel = { x: 0, y: 0 };
  const at = raider.helm.s.pos;
  // Three stationary torpedoes inside the engagement range, outside their fragment fields' reach.
  for (const d of [40, 50, 70]) {
    encounter.torpedoes.push({
      id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: d, trackNumber: 1, type: 'fast', mode: null, closest: null,
      pos: { x: at.x + d, y: at.y }, vel: { x: 0, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: false, burning: false,
      aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: 0 }, launched: encounter.tick * SIM_DT,
    });
  }
  const mounts = raider.weapons.pds.mounts;
  const loaded = () => mounts.reduce((sum, mount) => sum + mount.ammo_s, 0);
  const before = loaded();
  stepEncounter(encounter, SIM_DT);
  // Two mounts, two targets (unless one was killed this tick): never three.
  expect(before - loaded()).toBeCloseTo(2 * SIM_DT, 10);
  mounts[0].ammo_s = SIM_DT / 2;
  const reserve = raider.weapons.pds.reserve_s;
  step(SIM_DT * 2);
  expect(mounts[0].reloadUntil).toBeGreaterThan(0);
  expect(shipView(raider).weapons.pds).toMatchObject({ mounts: 2, reloading: 1 });
  step(set.reload_s);
  expect(mounts[0].reloadUntil).toBe(0);
  expect(mounts[0].ammo_s).toBeGreaterThan(set.magazine_s - 1);
  expect(raider.weapons.pds.reserve_s).toBeCloseTo(reserve - set.magazine_s, 6);
});

test('an offline PDS unit holds its fire and its ammunition', () => {
  const { player, raider, encounter } = duel();
  raider.units.weapons.pds.condition = { status: eUnitStatus.Offline, health: 0 };
  const at = raider.helm.s.pos;
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'fast', mode: null, closest: null,
    pos: { x: at.x + 50, y: at.y }, vel: { x: 0, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: false, burning: false,
    aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: 0 }, launched: encounter.tick * SIM_DT,
  });
  const ammo = pdsAmmo(raider);
  for (let i = 0; i < 60; i++) stepEncounter(encounter, SIM_DT);
  expect(pdsAmmo(raider)).toBe(ammo);
  expect(shipView(raider).weapons.pds.effectiveness).toBe(0);
});

test('the receiver distinguishes search emissions, a ship lock and a torpedo lock', () => {
  const { player, raider, encounter, step, order } = duel();
  const warning = () => warningText(shipView(raider));
  expect(warning()).toBe('');
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  expect(warning()).toBe('RADAR EMISSION');
  expect(raider.rwr.lock).toBe(false);
  expect(combatFeedback(encounter, raider.id).filter(r => r.kind === 'lock-warning')).toHaveLength(0);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track: raiderTrack(player, raider) });
  step(1);
  expect(raider.rwr.lock).toBe(true);
  expect(warning()).toBe('RADAR LOCK');
  expect(warningText({ rwr: { ...raider.rwr, seeker: true } })).toBe('TORPEDO LOCK · RADAR LOCK');
  expect(combatFeedback(encounter, raider.id).filter(r => r.kind === 'lock-warning')).toHaveLength(1);
  order({ kind: 'lock', track: null });
  step(1);
  expect(raider.rwr.lock).toBe(false);
  expect(warning()).toBe('RADAR EMISSION');
  order({ kind: 'radar', on: false });
  step(SENSOR_TUNING.esm.update_s);
  expect(warning()).toBe('');
});

test('fire control holds a track with search off, releases it when disarmed, and never restores a lost track', () => {
  const { player, raider, encounter, step, order } = duel();
  expect(shipView(player).radar).toMatchObject({ on: false, fireControlOn: false });
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const number = raiderTrack(player, raider);
  order({ kind: 'lock', track: number });
  step(SIM_DT);
  expect(shipView(player).lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
  order({ kind: 'radar', on: false });
  order({ kind: 'fireControl', on: true });
  step(SENSOR_TUNING.esm.update_s);
  expect(shipView(player).radar).toMatchObject({ on: false, fireControlOn: true });
  expect(raider.rwr).toMatchObject({ radarSignal: false, lock: false });
  order({ kind: 'lock', track: number });
  const track = player.sensors.tracker.tracks.find((item) => item.number === number)!;
  const previousUpdate = track.lastUpdate;
  step(lockInterval(player.sensors.radar) + 1);
  expect(shipView(player).lock).toBe(number);
  expect(track.lastUpdate).toBeGreaterThan(previousUpdate);
  expect(track.iff).toBeUndefined();
  expect(track.lastIff?.pennant).toBe('F72');
  expect(encounter.snapshot.find(signature => signature.id === player.id)?.radar).toBeNull();
  expect(raider.rwr).toMatchObject({ radarSignal: true, lock: true });
  order({ kind: 'radar', on: true });
  step(SIM_DT);
  order({ kind: 'radar', on: false });
  step(SIM_DT);
  expect(shipView(player).lock).toBe(number);
  order({ kind: 'radar', on: true });
  order({ kind: 'fireControl', on: false });
  step(SIM_DT);
  expect(shipView(player).radar).toMatchObject({ on: true, fireControlOn: false });
  expect(shipView(player).lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
  order({ kind: 'fireControl', on: true });
  step(SIM_DT);
  expect(shipView(player).lock).toBeNull();
  order({ kind: 'lock', track: number });
  step(SIM_DT);
  track.status = eTrackStatus.Lost;
  track.lostAt = 4 * SENSOR_TUNING.radar.scan_s;
  step(SIM_DT);
  expect(player.sensors.radar.lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
});

test('the AI hunter hears our radar, searches, locks and fires, from its own tracks only', async () => {
  const { AiCaptain } = await import('../src/sim/ai/hunter');
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  const raiderFlight = createFlightState(eFlightModelId.M8, ePilotKind.BangBang);
  raiderFlight.s = { ...raiderFlight.s, pos: { x: 9_000, y: 3_000 } };
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, raiderFlight, new AiCaptain([{ x: 9_000, y: 3_000 }, { x: 9_000, y: -3_000 }]));
  const encounter = createEncounter(6, [player, raider]);
  (player.controller as PlayerHelm).push({ kind: 'radar', on: true });
  let radarOn = false;
  let lockSeen = false;
  let fired = false;
  for (let k = 0; k < Math.round(7_200 / SIM_DT) && !fired; k++) {
    stepEncounter(encounter, SIM_DT);
    radarOn ||= raider.sensors.radar.on;
    lockSeen ||= player.rwr.lock;
    fired = encounter.torpedoes.some((t) => t.ownerId === raider.id);
  }
  expect(radarOn).toBe(true);
  expect(lockSeen).toBe(true);
  expect(fired).toBe(true);
});

test('an infrared seeker leads a crossing target by proportional navigation; pure pursuit would lag it', () => {
  const round = (mode: eGuidanceMode.Infrared | eGuidanceMode.Active): Torpedo => ({
    id: 1, ownerId: 1, launchNumber: 1, trackNumber: 1, type: 'fast', mode, closest: null,
    pos: { x: 0, y: 0 }, vel: { x: 3, y: 1 }, deltaVLeft: TORPEDOES.fast.motor.deltaV_kms, homing: 2, seekerOn: true,
    burning: false, aim: { pos: { x: 1_000, y: 0 }, vel: { x: 0, y: 5 }, time: 0 }, launched: 0,
  });
  // The target crosses the line of sight to +y, the torpedo drifts across it to +y too.
  const target = { pos: { x: 1_000, y: 0 }, vel: { x: 0, y: 5 } };
  const infrared = round(eGuidanceMode.Infrared);
  expect(guidanceLaw(infrared)).toBe('proportional');
  expect(guidance(infrared, target, true).y).toBeGreaterThan(0);
  // Pure pursuit ignores the target's motion and damps its own drift: it steers to -y.
  const pursuit = { ...infrared };
  const laws = WEAPON_TUNING.guidance.laws as Record<string, string>;
  laws.infrared = 'pursuit';
  try {
    expect(guidanceLaw(pursuit)).toBe('pursuit');
    expect(guidance(pursuit, target, true).y).toBeLessThan(0);
  } finally {
    laws.infrared = 'proportional';
  }
  // Proportional navigation leads the crossing target: it steers to +y.
  const proportional = round(eGuidanceMode.Active);
  expect(guidanceLaw(proportional)).toBe('proportional');
  expect(guidance(proportional, target, true).y).toBeGreaterThan(0);
  // The midcourse always flies proportional navigation.
  expect(guidanceLaw({ ...pursuit, seekerOn: false })).toBe('proportional');
});

test('an anti-radiation round falls back to infrared, chases a fleeing burning ship and hits', () => {
  const { player, raider, encounter, step } = duel();
  stockPds(raider, 0);
  // The raider runs away down the torpedo's line with its drive lit; its radar is off. Pure
  // pursuit wins a tail chase; a crossing target outruns its lag.
  let ordered = false;
  raider.controller = { orders: () => (ordered ? [] : (ordered = true, [{ kind: 'goTo', point: { x: 200_000, y: 1_000 } }])) };
  step(30);
  expect(raider.helm.thrust).toBeGreaterThan(0);
  const at = raider.helm.s.pos;
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'arm', mode: eGuidanceMode.AntiRadiation,
    closest: null, pos: { x: at.x - 1_500, y: at.y }, vel: { x: 4, y: 0 }, deltaVLeft: TORPEDOES.arm.motor.deltaV_kms,
    homing: null, seekerOn: true, burning: false, aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: encounter.tick * SIM_DT },
    launched: encounter.tick * SIM_DT,
  });
  const laws = new Set<string>();
  let homed = false;
  for (let s = 0; s < 2_000 && encounter.torpedoes.length > 0; s++) {
    step(1);
    for (const view of shipView(player, null, encounter.tick * SIM_DT, encounter.environment, encounter.torpedoes).torpedoes) laws.add(`${view.mode}:${view.law}`);
    homed ||= encounter.torpedoes.some((torpedo) => torpedo.homing === raider.id);
  }
  expect(homed).toBe(true);
  expect(laws).toContain('infrared:proportional');
  // One hit; a burst from astern on the drive may blow its reactor too (a flash in our log).
  const kinds = weaponFeedback(encounter, player.id).map((event) => event.kind);
  expect(kinds.filter((kind) => kind === 'hit')).toHaveLength(1);
  expect(kinds.every((kind) => kind === 'hit' || kind === 'blast')).toBe(true);
  expect(raider.weapons.hull).toBeLessThan(WEAPON_TUNING.hull.points);
});

test('a torpedo whose Δv runs out coasts for fuelOut_s, then disarms and is lost without a burst', () => {
  const { player, raider, encounter, step } = duel();
  stockPds(raider, 0);
  raider.helm.s.vel = { x: 0, y: 0 };
  // Dry from the start, 20 km from the raider and at rest beside it: the fuse never closes.
  const at = raider.helm.s.pos;
  const round = placedRound(encounter, player.id, { x: at.x, y: at.y + 20 }, 0);
  const start = encounter.tick * SIM_DT;
  let gone = Infinity;
  for (let s = 0; s < 2 * WEAPON_TUNING.guidance.fuelOut_s && gone === Infinity; s++) {
    step(1);
    if (!encounter.torpedoes.includes(round)) gone = encounter.tick * SIM_DT - start;
  }
  expect(gone).toBeGreaterThanOrEqual(WEAPON_TUNING.guidance.fuelOut_s);
  expect(gone).toBeLessThan(WEAPON_TUNING.guidance.fuelOut_s + 2);
  expect(raider.weapons.hull).toBe(WEAPON_TUNING.hull.points);
  expect(weaponFeedback(encounter, player.id).map((event) => event.kind)).toEqual(['expired']);
  // The plot draws no burst for it.
  expect(encounter.disarmed).toEqual([round.id]);
});

test('a torpedo that burns its last Δv keeps flying until the coast runs out, then disarms', () => {
  const { player, encounter, step } = duel();
  // An ARM far from every ship, in the infrared terminal phase, drifting across its line of sight:
  // pure pursuit spends its last 0.1 km/s damping the drift.
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 0.1);
  Object.assign(round, { type: 'arm', seekerOn: true, mode: 'infrared', vel: { x: 0, y: 2 } });
  const laws = WEAPON_TUNING.guidance.laws as Record<string, string>;
  laws.infrared = 'pursuit';
  try {
    // ARM's motor, 0.008 km/s², spends 0.1 km/s in 12.5 s.
    step(20);
  } finally {
    laws.infrared = 'proportional';
  }
  expect(round.deltaVLeft).toBe(0);
  const dryAt = round.dryAt!;
  step(WEAPON_TUNING.guidance.fuelOut_s - 1 - (encounter.tick * SIM_DT - dryAt));
  expect(encounter.torpedoes).toContain(round);
  step(2);
  expect(encounter.torpedoes).not.toContain(round);
  const reports = weaponFeedback(encounter, player.id);
  expect(reports.map((event) => event.kind)).toEqual(['expired']);
  expect(reports[0].report).toBe(eReport.SafedFuel);
  expect(reports[0].text).toBe('W01 SAFED, FUEL OUT');
});

test('the life runs from the last fix: a round that never held a target disarms life_s after launch', () => {
  const { player, encounter, step } = duel();
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 1_000);
  // Its only fix is the launch, life_s - 5 s ago; WEAPON_TUNING.guidance.lostLifetime_s is long past.
  round.launched -= TORPEDOES.fast.life_s - 5;
  round.aim.time = round.launched;
  step(4);
  expect(encounter.torpedoes).toContain(round);
  step(2);
  expect(encounter.torpedoes).not.toContain(round);
  expect(weaponFeedback(encounter, player.id).map((event) => event.report)).toEqual([eReport.SafedNoTarget]);
});

test('the fuse is safe until the round clears its launcher by its fragment radius with a margin', () => {
  const { player, raider, encounter, step } = duel();
  stockPds(raider, 0);
  player.helm.s.vel = { x: 0, y: 0 };
  // A hostile 3 km from our own ship, a round just out of the tube beside us.
  const at = player.helm.s.pos;
  raider.helm.s = { ...raider.helm.s, pos: { x: at.x + 3, y: at.y }, vel: { x: 0, y: 0 } };
  const round = placedRound(encounter, player.id, { ...at }, 0);
  step(5);
  expect(encounter.torpedoes).toContain(round);
  expect(round.armed).toBe(false);
  expect(raider.weapons.hull).toBe(WEAPON_TUNING.hull.points);
  // Carried clear of us, it arms and stays armed.
  round.pos = { x: at.x, y: at.y + TORPEDOES.fast.warhead.fragmentRadius_km * WEAPON_TUNING.fuse.armMargin + 1_000 };
  step(1);
  expect(round.armed).toBe(true);
});

test('an armed fuse bursts on any body nearby: a passing neutral, an asteroid, chaff or a flare', () => {
  for (const kind of ['neutral', eObjectKind.Asteroid, eObjectKind.Chaff, eObjectKind.Flare] as const) {
    const { player, encounter, step } = duel();
    const pos = { x: -50_000, y: -50_000 };
    const round = placedRound(encounter, player.id, { ...pos }, 0);
    const near = { x: pos.x + 3, y: pos.y };
    if (kind === 'neutral') {
      const flight = createDefaultFlight(TRADER_BLUEPRINT);
      flight.s = { ...flight.s, pos: near, vel: { x: 0, y: 0 } };
      encounter.ships.push(createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31, blueprint: TRADER_BLUEPRINT }, flight, { orders: () => [] }));
    } else {
      encounter.environment.objects.push({
        id: encounter.environment.nextId++, kind, pos: near, vel: { x: 0, y: 0 }, rcs: 25, ir: kind === eObjectKind.Flare ? 1 : 0,
        ...(kind === eObjectKind.Flare ? { expires: 1e9, born: 0, initial: 1 } : {}),
      });
    }
    step(1);
    expect(encounter.torpedoes, kind).not.toContain(round);
    expect(encounter.disarmed, kind).toEqual([]);
    expect(weaponFeedback(encounter, player.id).map((event) => event.kind), kind)
      // Every burst is a HIT, on a ship, a decoy or a rock.
      .toEqual(kind === 'neutral' ? ['collateral', 'hit'] : ['hit']);
  }
});

test('a flare dropped by a target that cuts its drive takes an infrared seeker; the fuse bursts at the decoy', () => {
  const { player, raider, encounter, step } = duel();
  stockPds(raider, 0);
  // As in the tail chase above: the raider runs away burning, an ARM falls back to infrared.
  let orders: Order[] = [{ kind: 'goTo', point: { x: 200_000, y: 1_000 } }];
  raider.controller = { orders: () => orders.splice(0) };
  step(30);
  const at = raider.helm.s.pos;
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'arm', mode: eGuidanceMode.AntiRadiation,
    closest: null, pos: { x: at.x - 1_500, y: at.y }, vel: { x: 4, y: 0 }, deltaVLeft: TORPEDOES.arm.motor.deltaV_kms,
    homing: null, seekerOn: true, burning: false, aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: encounter.tick * SIM_DT },
    launched: encounter.tick * SIM_DT,
  });
  const round = encounter.torpedoes.at(-1)!;
  const range = () => Math.hypot(round.pos.x - raider.helm.s.pos.x, round.pos.y - raider.helm.s.pos.y);
  for (let s = 0; s < 2_000 && range() > 150; s++) step(1);
  expect(round.homing).toBe(raider.id);
  // Close in, the raider drops a decoy kit (chaff and a flare) and cuts its drive: a flare is
  // cooler than a full plume (SENSOR_TUNING.flare), so it only wins against a dark drive.
  orders = [{ kind: 'chaff' }, { kind: 'coast' }];
  step(1);
  const flare = encounter.environment.objects.find((object) => object.kind === eObjectKind.Flare)!;
  expect(flare).toBeDefined();
  let decoyed = false;
  let lastPos = { ...round.pos };
  // Tick by tick near the flare, to find where the round burst.
  for (let k = 0; k < 600 / SIM_DT && encounter.torpedoes.includes(round); k++) {
    lastPos = { ...round.pos };
    step(SIM_DT);
    decoyed ||= round.homing === flare.id;
  }
  expect(decoyed).toBe(true);
  expect(encounter.torpedoes).not.toContain(round);
  // A fuse burst, not a disarm, within the proximity distance (plus one tick's run) of the
  // nearest body. The flare leaves the ship at 0.05 km/s, so the flare, the chaff and the raider
  // sit within a couple of km: whichever enters the proximity distance first sets the fuse off.
  expect(encounter.disarmed).toEqual([]);
  const bodies = [...encounter.environment.objects.map((o) => o.pos), raider.helm.s.pos];
  const nearestBody = Math.min(...bodies.map((p) => Math.hypot(lastPos.x - p.x, lastPos.y - p.y)));
  const tickRun = Math.hypot(round.vel.x, round.vel.y) * SIM_DT + 1;
  expect(nearestBody).toBeLessThan(TORPEDOES.arm.fuse.proximity_km + tickRun);
  expect(Math.hypot(lastPos.x - flare.pos.x, lastPos.y - flare.pos.y)).toBeLessThan(10);
});

test('past its estimate with nothing in its seeker, a round seeks back or coasts on, as set; it is no miss', () => {
  const guidanceTuning = WEAPON_TUNING.guidance as { pastEstimate: ePastEstimate };
  const saved = guidanceTuning.pastEstimate;
  try {
    for (const behaviour of [ePastEstimate.Seek, ePastEstimate.Coast] as const) {
      guidanceTuning.pastEstimate = behaviour;
      const { player, encounter, step } = duel();
      // Far from every ship, seeker open, running at an empty estimate 500 km ahead.
      const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, TORPEDOES.fast.motor.deltaV_kms, true);
      Object.assign(round, { seekerOn: true, mode: 'active', vel: { x: 5, y: 0 } });
      round.aim = { pos: { x: -49_500, y: -50_000 }, vel: { x: 0, y: 0 }, time: encounter.tick * SIM_DT };
      for (let s = 0; s < 400 && !round.passed; s++) step(1);
      expect(round.passed, behaviour).toBe(true);
      const at = { vel: { ...round.vel }, deltaV: round.deltaVLeft };
      step(120);
      expect(encounter.torpedoes, behaviour).toContain(round);
      if (behaviour === ePastEstimate.Coast) {
        // Straight on: no thrust, no Δv spent.
        expect(round.vel).toEqual(at.vel);
        expect(round.deltaVLeft).toBe(at.deltaV);
      } else {
        // Back toward the estimate: it brakes its run away from it.
        expect(round.vel.x).toBeLessThan(at.vel.x);
        expect(round.deltaVLeft).toBeLessThan(at.deltaV);
      }
      expect(weaponFeedback(encounter, player.id)).toHaveLength(0);
    }
  } finally {
    guidanceTuning.pastEstimate = saved;
  }
});

test('the fire-control radar is a unit of its own: it locks nothing beyond its range, and fails without the search radar', () => {
  const { player, raider, step, order } = duel();
  order({ kind: 'radar', on: true });
  order({ kind: 'fireControl', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const number = raiderTrack(player, raider);
  const track = player.sensors.tracker.tracks.find((t) => t.number === number)!;
  const range = player.units.avionics.fireControl.spec.range_km;
  expect(range).toBeGreaterThan(0);
  expect(range).toBeLessThan(player.sensors.radar.spec.maxRange_km);
  // Within range it locks; the same track moved past the fire-control range does not.
  applyOrder(player, { kind: 'lock', track: number });
  expect(player.sensors.radar.lock).toBe(number);
  const own = player.helm.s.pos;
  track.pos = { x: own.x + range * 1.1, y: own.y };
  applyOrder(player, { kind: 'lock', track: number });
  expect(player.sensors.radar.lock).toBeNull();
  // Each radar fails alone.
  player.units.avionics.radar.condition = { status: eUnitStatus.Offline, health: 0 };
  expect(fireControlEffectiveness(player)).toBeGreaterThan(0);
});

test('each passive receiver is a unit of its own, and the CMS turns their returns into tracks', () => {
  // IRST offline: no infrared bearings, while ESM still hears the raider's radar.
  {
    const { player, raider, step } = duel();
    raider.sensors.radar.on = true;
    player.units.avionics.irst.condition = { status: eUnitStatus.Offline, health: 0 };
    step(4 * SENSOR_TUNING.radar.scan_s);
    const sources = player.sensors.tracker.tracks.filter((t) => t.key === raider.id).flatMap((t) => t.sources);
    expect(sources).toContain('E');
    expect(sources).not.toContain('I');
  }
  // CMS offline: no track forms, but our radar's own display still shows its echoes and the
  // ESM's radar warning receiver still hears the raider's radar.
  {
    const { player, raider, step, order } = duel();
    raider.sensors.radar.on = true;
    order({ kind: 'radar', on: true });
    player.units.avionics.cms.condition = { status: eUnitStatus.Offline, health: 0 };
    step(4 * SENSOR_TUNING.radar.scan_s);
    expect(player.sensors.tracker.tracks.filter((t) => t.status !== eTrackStatus.Lost)).toHaveLength(0);
    expect(player.sensors.radar.afterglow.length).toBeGreaterThan(0);
    expect(player.rwr.radarSignal).toBe(true);
  }
});

test('radar echoes carry the track estimate\'s error: they gather at the symbol, not at the hidden true place', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(2 * SENSOR_TUNING.radar.scan_s);
  const track = player.sensors.tracker.tracks.find((t) => t.key === raider.id && t.status !== eTrackStatus.Lost)!;
  const bias = track.bias!;
  expect(Math.hypot(bias.x, bias.y)).toBeGreaterThan(10);
  const echo = player.sensors.radar.afterglow.at(-1)!;
  const truth = raider.helm.s.pos;
  const estimate = trackPosition(track, encounter.tick * SIM_DT)!;
  // The latest echo lies by the estimate, off the truth by about the estimate's own error.
  expect(Math.hypot(echo.pos.x - estimate.x, echo.pos.y - estimate.y)).toBeLessThan(Math.hypot(echo.pos.x - truth.x, echo.pos.y - truth.y));
});

test('a reactor that goes up leaves small fast fragments that radar tracks for a while', () => {
  const { player, raider, encounter, step, order } = duel();
  const d = WEAPON_TUNING.fragments;
  shatter(encounter, raider, encounter.tick * SIM_DT);
  const debris = encounter.environment.objects.filter((object) => object.kind === eObjectKind.Debris);
  expect(debris.length).toBeGreaterThanOrEqual(d.min);
  expect(debris.length).toBeLessThanOrEqual(d.max);
  for (const piece of debris) {
    // The ship's own velocity plus a small random kick; cold, no emission; gone after the wreck time.
    expect(Math.hypot(piece.vel.x - raider.helm.s.vel.x, piece.vel.y - raider.helm.s.vel.y)).toBeLessThan(5 * d.spread_kms);
    expect(piece.ir).toBe(0);
    expect(piece.rcs).toBeGreaterThan(0);
    expect(piece.expires).toBe(encounter.tick * SIM_DT + d.life_s);
  }
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const ids = new Set(debris.map((piece) => piece.id));
  const tracked = player.sensors.tracker.tracks.filter((track) => ids.has(track.key) && track.status !== eTrackStatus.Lost);
  expect(tracked.length).toBeGreaterThan(0);
});

test('an infrared seeker picks a plume up as far as its brightness allows: the range grows with its square root', () => {
  // Full Kestrel plume: the rated range; a quarter of it: half the range; a coasting drive: nothing.
  expect(irPickupRange('arm', 1)).toBe(TORPEDOES.arm.seeker.infrared!.range_km);
  expect(irPickupRange('arm', 0.25)).toBeCloseTo(TORPEDOES.arm.seeker.infrared!.range_km / 2, 9);
  expect(irPickupRange('arm', 0)).toBe(0);
  // FAST has no infrared seeker (owner, 06.12): it sees no plume at all.
  expect(TORPEDOES.fast.seeker.infrared).toBeUndefined();
  expect(irPickupRange('fast', 1)).toBe(0);
});
