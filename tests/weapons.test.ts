import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, recordBlast, shatter, stepEncounter, type Encounter } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, fireControlEffectiveness, PlayerHelm, type Order, type SpaceShip, pdsAmmo, stockPds } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { StandardIdentity, trackRelation } from '../src/sim/ship/registry';
import { Category } from '../src/sim/sensors/classifier';
import { VIGILANT_BLUEPRINT } from '../src/sim/fleetBlueprints';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { lockInterval } from '../src/sim/sensors/radar';
import { trackPosition, trackUncertainty } from '../src/sim/sensors/tracker';
/** A track refined by LOCK well inside a FAST seeker's basket: the player's shot in these tests, km. */
const REFINED_KM = 60;
import { WEAPON_TUNING, type PastEstimate } from '../src/sim/weapons/tuning';
import { PDS_SETS } from '../src/sim/weapons/pdsBlueprints';
import { KESTREL_BLUEPRINT, TRADER_BLUEPRINT, type ShipBlueprint } from '../src/sim/blueprints';
import { fragmentDamage, irPickupRange, TORPEDOES } from '../src/sim/weapons/torpedoBlueprints';
import { combatFeedback } from '../src/game/combatFeedback';
import { guidance, guidanceLaw, type Torpedo } from '../src/sim/weapons/torpedo';
import { warningText } from '../src/game/bridgeWarnings';

/** The tube and salvo mechanics are tested on a four-tube corvette, whatever the current design carries. */
const FOUR_TUBES: ShipBlueprint = { ...KESTREL_BLUEPRINT, tubes: 4, loadout: { fast: 10, arm: 6 } };

/** These trials start with FAST in every tube, the magazine adjusted (a ship sails with the types in turn). */
function fastTubes(ship: SpaceShip): void {
  for (const tube of ship.weapons.tubes) {
    if (tube.loaded && tube.loaded !== 'fast') {
      ship.weapons.stores[tube.loaded]++;
      ship.weapons.stores.fast--;
    }
    tube.load = 'fast';
    tube.loaded = 'fast';
  }
}

function duel(range = 4_000, raiderBlueprint = FOUR_TUBES): { player: SpaceShip; raider: SpaceShip; encounter: Encounter; step: (s: number) => void; order: (o: Order) => void } {
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11, blueprint: FOUR_TUBES }, new PlayerHelm());
  const raiderFlight = createDefaultFlight(raiderBlueprint);
  raiderFlight.s = { ...raiderFlight.s, pos: { x: range, y: 1_000 }, vel: { x: -0.2, y: 0.05 } };
  const raider = createSpaceShip(2, { side: 'red', hullNumber: 72, blueprint: raiderBlueprint }, raiderFlight, { orders: () => [] });
  fastTubes(player);
  const encounter = createEncounter(5, [player, raider]);
  const step = (seconds: number): void => {
    for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  };
  return { player, raider, encounter, step, order: (o) => (player.controller as PlayerHelm).push(o) };
}

function raiderTrack(player: SpaceShip, raider: SpaceShip): number {
  return player.sensors.tracker.tracks.find((t) => t.key === raider.id && t.status === 'confirmed')!.number;
}

test('SALVO shows the next occupied tube reloading for 600 game seconds, including when others are ready', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const view = () => shipView(player, null, encounter.tick * SIM_DT).weapons;
  expect(view()).toMatchObject({ tubesReady: 4, nextTubeReadyIn: 0, tubeReadyIn: [0, 0, 0, 0] });
  const track = raiderTrack(player, raider);
  order({ kind: 'launch', track });
  step(SIM_DT);
  expect(view()).toMatchObject({ tubesReady: 3, nextTubeReadyIn: 600, tubeReadyIn: [600, 0, 0, 0] });
  step(60 - SIM_DT);
  for (let i = 0; i < 4; i++) order({ kind: 'launch', track });
  step(SIM_DT);
  expect(view().tubesReady).toBe(0);
  expect(view().nextTubeReadyIn).toBeCloseTo(540);
  expect(view().tubeReadyIn.map(Math.round)).toEqual([540, 600, 600, 600]);
  expect(player.weapons.totalLaunches).toBe(4);
  step(540);
  expect(view().tubesReady).toBe(1);
  expect(view().nextTubeReadyIn).toBeCloseTo(60);
  expect(view().tubeReadyIn.map(Math.round)).toEqual([0, 60, 60, 60]);
  step(60);
  expect(view()).toMatchObject({ tubesReady: 4, nextTubeReadyIn: 0 });
});

/** Search, LOCK and wait until the track is good enough to shoot (§7.2.1); returns the track number. */
/** Hull percent after `points` of damage to an intact ship. */
const hullAfter = (ship: SpaceShip, points: number) => WEAPON_TUNING.hull.points * (1 - points / ship.units.hull.structure.spec.maxPoints);

function lockAndRefine({ player, raider, encounter, step, order }: ReturnType<typeof duel>): number {
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const number = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track: number });
  const track = player.sensors.tracker.tracks.find((item) => item.number === number)!;
  for (let s = 0; s < 3_600 && trackUncertainty(track, encounter.tick * SIM_DT) > REFINED_KM; s += 10) step(10);
  expect(trackUncertainty(track, encounter.tick * SIM_DT)).toBeLessThan(REFINED_KM);
  return number;
}

test('a fast torpedo rides our LOCK: the target hears the LOCK turn to illumination (LAUNCH), never a seeker, and is hit', () => {
  const run = duel();
  const { player, raider, encounter, step, order } = run;
  stockPds(raider, 0);
  const number = lockAndRefine(run);
  const fast = player.weapons.stores.fast;
  order({ kind: 'launch', track: number });
  step(1);
  expect(encounter.torpedoes).toMatchObject([{ type: 'fast' }]);
  expect(player.weapons.stores.fast).toBe(fast - 1);
  let seekerSeen = false;
  let launchSeen = false;
  let illuminated = false;
  let modes = new Set<string | null>();
  for (let s = 0; s < 1_500 && raider.weapons.hull === WEAPON_TUNING.hull.points; s++) {
    step(1);
    seekerSeen ||= raider.rwr.seeker;
    launchSeen ||= raider.rwr.launch;
    illuminated ||= shipView(player, null, encounter.tick * SIM_DT, encounter.environment, encounter.torpedoes).radar.illuminating;
    for (const torpedo of encounter.torpedoes) modes.add(torpedo.mode);
  }
  expect(modes).toContain('semiActive');
  expect(modes).not.toContain('active');
  expect(seekerSeen).toBe(false);
  // The terminal phase: our radar illuminates (ILLUM) and the target hears it as LAUNCH.
  expect(launchSeen).toBe(true);
  expect(illuminated).toBe(true);
  expect(raider.weapons.hull).toBeCloseTo(hullAfter(raider, TORPEDOES.fast.warhead.damage), 6);
  expect(encounter.torpedoes).toHaveLength(0);
  const ownShot = combatFeedback(encounter, player.id).filter((event) => event.weapon === 1);
  expect(ownShot.map((event) => event.kind)).toEqual(['launch', 'hit']);
  expect(ownShot[0].text).toContain('T' + String(number).padStart(2, '0'));
  const received = combatFeedback(encounter, raider.id);
  expect(received.filter((event) => event.kind === 'lock-warning')).toHaveLength(1);
  expect(received.filter((event) => event.kind === 'launch-warning')).toHaveLength(1);
  expect(received.filter((event) => event.kind === 'seeker-warning')).toHaveLength(0);
  expect(received.find((event) => event.kind === 'damage')?.text).toContain(raider.lastHit!.unit);
  expect(received.find((event) => event.kind === 'damage')?.text).toContain(`${Math.round(hullAfter(raider, TORPEDOES.fast.warhead.damage))}%`);
  expect(received.every((event) => event.weapon === undefined)).toBe(true);
  // Enough FAST hits sink the corvette: hit points are its full-load mass.
  const hits = Math.ceil(raider.units.hull.structure.spec.maxPoints / TORPEDOES.fast.warhead.damage);
  for (let shot = 1; shot < hits && !raider.weapons.destroyed; shot++) {
    order({ kind: 'launch', track: number });
    step(1);
    for (let s = 0; s < 1_500 && encounter.torpedoes.length > 0; s++) step(1);
    // The next tube may still be loading.
    step(WEAPON_TUNING.tubes.reload_s);
  }
  expect(raider.weapons.destroyed).toBe(true);
});

test('with the LOCK released a fast torpedo opens its own radar: the target hears the seeker', () => {
  const run = duel();
  const { raider, encounter, step, order } = run;
  stockPds(raider, 0);
  const number = lockAndRefine(run);
  order({ kind: 'launch', track: number });
  step(1);
  order({ kind: 'fireControl', on: false });
  let seekerSeen = false;
  for (let s = 0; s < 1_500 && encounter.torpedoes.length > 0; s++) {
    step(1);
    seekerSeen ||= raider.rwr.seeker;
  }
  expect(seekerSeen).toBe(true);
  expect(raider.weapons.hull).toBeLessThan(WEAPON_TUNING.hull.points);
  expect(combatFeedback(encounter, raider.id).filter((event) => event.kind === 'seeker-warning')).toHaveLength(1);
});

test('an anti-radiation torpedo homes in silence on a transmitting radar; on a silent one its infrared fallback sees only radiators, close', () => {
  for (const transmitting of [true, false]) {
    const run = duel();
    const { player, raider, encounter, step, order } = run;
    stockPds(raider, 0);
    // Every loader to ARM: the FAST tubes unload and reload (WEAPON_TUNING.tubes.reload_s).
    for (let tube = 0; tube < 4; tube++) order({ kind: 'tubeLoad', tube, type: 'arm' });
    step(WEAPON_TUNING.tubes.reload_s + 1);
    expect(player.weapons.tubes.map((tube) => tube.loaded)).toEqual(['arm', 'arm', 'arm', 'arm']);
    order({ kind: 'radar', on: true });
    step(4 * SENSOR_TUNING.radar.scan_s);
    raider.sensors.radar.on = transmitting;
    order({ kind: 'radar', on: false });
    order({ kind: 'launch', track: raiderTrack(player, raider) });
    step(1);
    // A silent target gives the anti-radiation receiver nothing: the seeker drops to infrared.
    expect(encounter.torpedoes).toMatchObject([{ type: 'arm', mode: transmitting ? 'antiRadiation' : 'infrared' }]);
    let homed = false;
    let homedFrom = 0;
    let seekerSeen = false;
    for (let s = 0; s < 4_000 && encounter.torpedoes.length > 0; s++) {
      step(1);
      const round = encounter.torpedoes.find((torpedo) => torpedo.homing === raider.id);
      if (round && !homed) homedFrom = Math.hypot(round.pos.x - raider.helm.s.pos.x, round.pos.y - raider.helm.s.pos.y);
      homed ||= round !== undefined;
      seekerSeen ||= raider.rwr.seeker;
    }
    expect(seekerSeen).toBe(false);
    if (transmitting) expect(homed).toBe(true);
    // A coasting ship shows no plume: the infrared fallback sees only its radiators' hotel load,
    // and only inside that heat's pickup range (a pass farther off never finds it).
    const radiators = encounter.snapshot.find((signature) => signature.id === raider.id)!.ir;
    if (!transmitting && homed) expect(homedFrom).toBeLessThanOrEqual(irPickupRange('arm', radiators) + 1);
    if (transmitting) expect(raider.weapons.hull).toBeCloseTo(Math.max(0, hullAfter(raider, TORPEDOES.arm.warhead.damage)), 6);
  }
});

test('an ARM fired at a bearing-only ESM contact flies on its own seeker to the transmitter on its line', () => {
  const { player, raider, encounter, step, order } = duel(6_000);
  stockPds(raider, 0);
  // A neutral 1,100 km from the raider, 10° off the line to it.
  const traderFlight = createDefaultFlight(TRADER_BLUEPRINT);
  traderFlight.s = { ...traderFlight.s, pos: { x: 5_800, y: 2_100 } };
  const trader = createSpaceShip(3, { side: 'neutral', hullNumber: 31, blueprint: TRADER_BLUEPRINT }, traderFlight, { orders: () => [] });
  encounter.ships.push(trader);
  raider.sensors.radar.on = true;
  for (let tube = 0; tube < 4; tube++) order({ kind: 'tubeLoad', tube, type: 'arm' });
  step(WEAPON_TUNING.tubes.reload_s + 1);
  // Our radar stays off: the raider is a bearing heard by ESM, with no range.
  const heard = player.sensors.tracker.tracks.find((t) => t.key === raider.id && t.status === 'confirmed');
  expect(heard?.pos).toBeNull();
  expect(heard?.sources).toContain('E');
  order({ kind: 'launch', track: heard!.number });
  step(1);
  expect(encounter.torpedoes).toMatchObject([{ type: 'arm', mode: 'antiRadiation', seekerOn: true }]);
  // The neutral starts transmitting once the torpedo is away: it is off the line, so it is ignored.
  trader.sensors.radar.on = true;
  const homing = new Set<number | null>();
  for (let s = 0; s < 6_000 && encounter.torpedoes.length > 0; s++) {
    step(1);
    for (const torpedo of encounter.torpedoes) homing.add(torpedo.homing);
  }
  expect(homing).toContain(raider.id);
  expect(homing).not.toContain(trader.id);
  expect(raider.weapons.hull).toBeLessThan(WEAPON_TUNING.hull.points);
  expect(trader.weapons.hull).toBe(WEAPON_TUNING.hull.points);
});

test('a near miss bursts at its closest approach: the fragment field strikes every ship inside it', () => {
  const { player, raider, encounter, step } = duel();
  // A neutral ship sits by the raider; the torpedo passes them at 15 and 10 km.
  const bystander = createSpaceShip(3, { side: 'neutral', hullNumber: 31 }, createFlightState('m8', 'bangBang'), { orders: () => [] });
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

/** A point defence that kills at once: for tests of the engagement, not of its odds. */
const SURE_PDS = { ...KESTREL_BLUEPRINT, pds: { ...PDS_SETS.corvette, killRate_s: 1_000 } };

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

test('automatic point defence intercepts the incoming torpedo, spends ammunition and preserves the hull', () => {
  const { player, raider, encounter, step, order } = duel(3_000, SURE_PDS);
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  order({ kind: 'launch', track: raiderTrack(player, raider) });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  const full = pdsAmmo(raider);
  for (let k = 0; k < 1_500 / SIM_DT && encounter.torpedoes.length > 0; k++) stepEncounter(encounter, SIM_DT);
  expect(encounter.torpedoes).toHaveLength(0);
  expect(pdsAmmo(raider)).toBeCloseTo(full - SIM_DT, 10);
  expect(raider.weapons.hull).toBe(WEAPON_TUNING.hull.points);
  expect(combatFeedback(encounter, player.id).filter(event => event.weapon === 1).map(event => event.kind)).toEqual(['launch', 'intercepted']);
  expect(combatFeedback(encounter, raider.id).filter(event => event.kind === 'defence')).toHaveLength(1);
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
  raider.units.weapons.pds.condition = { status: 'offline', health: 0 };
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

test('a chaff cloud in the seeker basket, stronger than the ship, takes the torpedo', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  order({ kind: 'launch', track: raiderTrack(player, raider) });
  step(1);
  const near = () => Math.hypot(encounter.torpedoes[0].pos.x - raider.helm.s.pos.x, encounter.torpedoes[0].pos.y - raider.helm.s.pos.y);
  for (let s = 0; s < 1_500 && near() > TORPEDOES.fast.seeker.range_km + 300; s++) step(1);
  (raider.controller as unknown as { orders: () => Order[] }).orders = () => [{ kind: 'chaff' }];
  step(SIM_DT);
  (raider.controller as unknown as { orders: () => Order[] }).orders = () => [];
  // A kit's bloom is drawn per kit; this one blooms stronger than the ship at any aspect.
  for (const object of encounter.environment.objects) if (object.kind === 'chaff') object.rcs = object.initial = 2;
  for (let s = 0; s < 1_500 && !encounter.torpedoes.some((t) => t.seekerOn); s++) step(1);
  const torpedo = encounter.torpedoes.find((t) => t.seekerOn);
  const chaff = encounter.environment.objects.filter((o) => o.kind === 'chaff').map((o) => o.id);
  expect(chaff).toContain(torpedo?.homing);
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
  track.status = 'lost';
  track.lostAt = 4 * SENSOR_TUNING.radar.scan_s;
  step(SIM_DT);
  expect(player.sensors.radar.lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
});

test('the AI hunter hears our radar, searches, locks and fires, from its own tracks only', async () => {
  const { AiCaptain } = await import('../src/sim/ai/hunter');
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createFlightState('m8', 'bangBang'), new PlayerHelm());
  const raiderFlight = createFlightState('m8', 'bangBang');
  raiderFlight.s = { ...raiderFlight.s, pos: { x: 9_000, y: 3_000 } };
  const raider = createSpaceShip(2, { side: 'red', hullNumber: 72 }, raiderFlight, new AiCaptain([{ x: 9_000, y: 3_000 }, { x: 9_000, y: -3_000 }]));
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
  const round = (mode: 'infrared' | 'active'): Torpedo => ({
    id: 1, ownerId: 1, launchNumber: 1, trackNumber: 1, type: 'fast', mode, closest: null,
    pos: { x: 0, y: 0 }, vel: { x: 3, y: 1 }, deltaVLeft: TORPEDOES.fast.motor.deltaV_kms, homing: 2, seekerOn: true,
    burning: false, aim: { pos: { x: 1_000, y: 0 }, vel: { x: 0, y: 5 }, time: 0 }, launched: 0,
  });
  // The target crosses the line of sight to +y, the torpedo drifts across it to +y too.
  const target = { pos: { x: 1_000, y: 0 }, vel: { x: 0, y: 5 } };
  const infrared = round('infrared');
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
  const proportional = round('active');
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
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'arm', mode: 'antiRadiation',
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
  const kinds = combatFeedback(encounter, player.id).map((event) => event.kind);
  expect(kinds.filter((kind) => kind === 'hit')).toHaveLength(1);
  expect(kinds.every((kind) => kind === 'hit' || kind === 'blast')).toBe(true);
  expect(raider.weapons.hull).toBeLessThan(WEAPON_TUNING.hull.points);
});

/** A round placed by hand: its Δv, place and motion, aiming far down +x so nothing ever fuses it. */
function placedRound(encounter: Encounter, ownerId: number, pos: { x: number; y: number }, deltaVLeft: number, held = false): Torpedo {
  const time = encounter.tick * SIM_DT;
  const round: Torpedo = {
    id: encounter.nextTorpedoId++, ownerId, launchNumber: 1, trackNumber: 99, type: 'fast', mode: null, closest: null,
    pos, vel: { x: 0, y: 0 }, deltaVLeft, homing: null, seekerOn: false, burning: false,
    aim: { pos: { x: pos.x + 1_000_000, y: pos.y }, vel: { x: 0, y: 0 }, time }, launched: time, held,
  };
  encounter.torpedoes.push(round);
  return round;
}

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
  expect(combatFeedback(encounter, player.id).map((event) => event.kind)).toEqual(['expired']);
  // The plot draws no burst for it.
  expect(encounter.disarmed).toEqual([round.id]);
});

test('a torpedo that burns its last Δv keeps flying until the coast runs out, then disarms', () => {
  const { player, encounter, step } = duel();
  // Far from every ship, in the infrared terminal phase, drifting across its line of sight: pure
  // pursuit spends its last 0.1 km/s damping the drift.
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 0.1);
  Object.assign(round, { seekerOn: true, mode: 'infrared', vel: { x: 0, y: 2 } });
  const laws = WEAPON_TUNING.guidance.laws as Record<string, string>;
  laws.infrared = 'pursuit';
  try {
    step(10);
  } finally {
    laws.infrared = 'proportional';
  }
  expect(round.deltaVLeft).toBe(0);
  const dryAt = round.dryAt!;
  step(WEAPON_TUNING.guidance.fuelOut_s - 1 - (encounter.tick * SIM_DT - dryAt));
  expect(encounter.torpedoes).toContain(round);
  step(2);
  expect(encounter.torpedoes).not.toContain(round);
  const reports = combatFeedback(encounter, player.id);
  expect(reports.map((event) => event.kind)).toEqual(['expired']);
  expect(reports[0].text).toBe('W01 disarmed: fuel spent.');
});

test('a torpedo that lost its target disarms after lostLifetime_s, with Δv still in its tank', () => {
  const { player, encounter, step } = duel();
  // It held a fix that has now gone stale; far from every ship, with Δv to spare.
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 1_000, true);
  step(WEAPON_TUNING.guidance.lostLifetime_s - 1);
  expect(encounter.torpedoes).toContain(round);
  step(2);
  expect(encounter.torpedoes).not.toContain(round);
  expect(round.deltaVLeft).toBeGreaterThan(0);
  expect(combatFeedback(encounter, player.id).map((event) => event.text)).toEqual(['W01 disarmed: target lost.']);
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
  expect(combatFeedback(encounter, player.id).map((event) => event.text)).toEqual(['W01 disarmed: no target found.']);
});

test('a round that keeps its fix is never timed out, however long it flies', () => {
  const { player, encounter, step } = duel();
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 1_000, true);
  round.launched -= 10 * TORPEDOES.fast.life_s;
  for (let s = 0; s < 2 * WEAPON_TUNING.guidance.lostLifetime_s; s += 60) {
    round.aim.time = encounter.tick * SIM_DT;
    step(60);
  }
  expect(encounter.torpedoes).toContain(round);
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
  for (const kind of ['neutral', 'asteroid', 'chaff', 'flare'] as const) {
    const { player, encounter, step } = duel();
    const pos = { x: -50_000, y: -50_000 };
    const round = placedRound(encounter, player.id, { ...pos }, 0);
    const near = { x: pos.x + 3, y: pos.y };
    if (kind === 'neutral') {
      const flight = createDefaultFlight(TRADER_BLUEPRINT);
      flight.s = { ...flight.s, pos: near, vel: { x: 0, y: 0 } };
      encounter.ships.push(createSpaceShip(3, { side: 'neutral', hullNumber: 31, blueprint: TRADER_BLUEPRINT }, flight, { orders: () => [] }));
    } else {
      encounter.environment.objects.push({
        id: encounter.environment.nextId++, kind, pos: near, vel: { x: 0, y: 0 }, rcs: 0.1, ir: kind === 'flare' ? 1 : 0,
        ...(kind === 'flare' ? { expires: 1e9, born: 0, initial: 1 } : {}),
      });
    }
    step(1);
    expect(encounter.torpedoes, kind).not.toContain(round);
    expect(encounter.disarmed, kind).toEqual([]);
    expect(combatFeedback(encounter, player.id).map((event) => event.kind), kind)
      .toEqual(kind === 'neutral' ? ['collateral', 'miss'] : ['miss']);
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
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'arm', mode: 'antiRadiation',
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
  const flare = encounter.environment.objects.find((object) => object.kind === 'flare')!;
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
  const guidanceTuning = WEAPON_TUNING.guidance as { pastEstimate: PastEstimate };
  const saved = guidanceTuning.pastEstimate;
  try {
    for (const behaviour of ['seek', 'coast'] as const) {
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
      if (behaviour === 'coast') {
        // Straight on: no thrust, no Δv spent.
        expect(round.vel).toEqual(at.vel);
        expect(round.deltaVLeft).toBe(at.deltaV);
      } else {
        // Back toward the estimate: it brakes its run away from it.
        expect(round.vel.x).toBeLessThan(at.vel.x);
        expect(round.deltaVLeft).toBeLessThan(at.deltaV);
      }
      expect(combatFeedback(encounter, player.id)).toHaveLength(0);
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
  player.units.avionics.radar.condition = { status: 'offline', health: 0 };
  expect(fireControlEffectiveness(player)).toBeGreaterThan(0);
});

test('each passive receiver is a unit of its own, and the CMS turns their returns into tracks', () => {
  // IRST offline: no infrared bearings, while ESM still hears the raider's radar.
  {
    const { player, raider, step } = duel();
    raider.sensors.radar.on = true;
    player.units.avionics.irst.condition = { status: 'offline', health: 0 };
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
    player.units.avionics.cms.condition = { status: 'offline', health: 0 };
    step(4 * SENSOR_TUNING.radar.scan_s);
    expect(player.sensors.tracker.tracks.filter((t) => t.status !== 'lost')).toHaveLength(0);
    expect(player.sensors.radar.afterglow.length).toBeGreaterThan(0);
    expect(player.rwr.radarSignal).toBe(true);
  }
});

test('battle damage assessment: a hit is HIT, silence and cold since make it MIA, a reactor flash makes it KIA', () => {
  const run = duel();
  const { player, raider, encounter, step, order } = run;
  stockPds(raider, 0);
  // Silent: an open transponder's replies to our IFF would be transmissions, signs of life.
  raider.transponder.on = false;
  const number = lockAndRefine(run);
  order({ kind: 'launch', track: number });
  for (let s = 0; s < 1_500 && raider.weapons.hull === WEAPON_TUNING.hull.points; s++) step(1);
  const track = () => player.sensors.tracker.tracks.find((t) => t.number === number)!;
  expect(track().assessment).toBe('HIT');
  // Seen burning or transmitting since the hit, it stays HIT; here the raider only coasts, silent
  // and cold: just before mia_s it is still HIT, after it MIA.
  step(SENSOR_TUNING.radar.mia_s - 30);
  expect(track().assessment).toBe('HIT');
  step(32);
  expect(track().assessment).toBe('MIA');
  // It transmits again (its radar on): heard by ESM, it is alive: back to HIT, then MIA once more
  // when it falls silent for mia_s.
  raider.sensors.radar.on = true;
  step(2 * SENSOR_TUNING.esm.update_s + 5);
  expect(track().assessment).toBe('HIT');
  raider.sensors.radar.on = false;
  step(SENSOR_TUNING.radar.mia_s + 30);
  expect(track().assessment).toBe('MIA');
  // Its reactor goes up: every working IRST sees the flash; the track is KIA and the log has the bearing.
  raider.units.flight.mainEngine.condition = { status: 'destroyed', health: 0 };
  raider.reactorLost = true;
  recordBlast(encounter, raider, encounter.tick * SIM_DT);
  expect(track().assessment).toBe('KIA');
  expect(combatFeedback(encounter, player.id).at(-1)?.text).toMatch(/^Reactor flash on bearing \d{3}°/);
});

/** Steps the duel in 10 s chunks until `done`, at most `max_s`: the time it took, or Infinity. */
function stepUntil(step: (s: number) => void, done: () => boolean, max_s: number): number {
  for (let t = 0; t <= max_s; t += 10) {
    if (done()) return t;
    step(10);
  }
  return Infinity;
}

// The identification tests use a Royal design (the Vigilant picket corvette): the classifier knows
// each navy's designs and the hull library holds every commissioned hull in the sector.
test('identification comes piece by piece: the echo shows a vessel; her emissions her navy and class; her fingerprint with the radar her name', () => {
  const { player, raider, step, order } = duel(4_000, VIGILANT_BLUEPRINT);
  // Even with its open transponder on, a Royal ship's secure IFF answers only its own side.
  raider.transponder.on = false;
  raider.sensors.radar.on = false;
  order({ kind: 'radar', on: true });
  order({ kind: 'radarRange', km: 8_000 });
  const track = () => player.sensors.tracker.tracks.find((t) => t.key === raider.id && t.status !== 'lost');
  // A silent hull: its echo says it is a vessel, nothing firm of its navy (§5.6). A silent, cold
  // warship looks much like a trader: a "?" guess may name either, never firmly.
  const vessel = stepUntil(step, () => track()?.category !== undefined, 3_600);
  expect(track()?.category).toBe(Category.Vessel);
  expect(track()?.sideSure).toBeFalsy();
  expect(track()?.identity).toBe(StandardIdentity.Unknown);
  expect(trackRelation('blue', track()!)).toBe('unknown');
  // It lights its radar: the set and its navy's IFF mode name its navy and, in time, its class.
  raider.sensors.radar.on = true;
  const navy = stepUntil(step, () => track()?.identity === StandardIdentity.Hostile, 3_600);
  expect(track()?.idSide).toBe('red');
  expect(trackRelation('blue', track()!)).toBe('hostile');
  const cls = stepUntil(step, () => track()?.classGuess !== undefined, 3_600);
  expect(track()?.classGuess).toBe('Corvette');
  // Its units' own deviations, matched in the hull library with the radar's evidence: the name.
  const name = stepUntil(step, () => track()?.hull !== undefined, 3_600);
  expect(track()?.hull?.name).toBe(raider.identity.name);
  expect(track()?.iff).toBeNull();
  expect(track()?.lastIff).toBeUndefined();
  for (const time of [vessel, navy, cls, name]) expect(Number.isFinite(time)).toBe(true);
});

test('lighting a contact with the fire-control LOCK classifies it several times sooner than the search radar', () => {
  const classified = (lock: boolean): number => {
    const { player, raider, step, order } = duel(4_000, VIGILANT_BLUEPRINT);
    raider.transponder.on = false;
    order({ kind: 'radar', on: true });
    order({ kind: 'radarRange', km: 8_000 });
    step(2 * SENSOR_TUNING.radar.scan_s);
    if (lock) {
      order({ kind: 'fireControl', on: true });
      order({ kind: 'lock', track: raiderTrack(player, raider) });
    }
    return stepUntil(step, () => player.sensors.tracker.tracks.some((t) => t.key === raider.id && t.category !== undefined), 3_600);
  };
  const search = classified(false);
  const locked = classified(true);
  expect(Number.isFinite(search)).toBe(true);
  expect(locked).toBeLessThan(search / 2);
});

test('ESM alone gives the navy at once and the class in time, never the name: that needs the radar', () => {
  const { player, raider, step } = duel(4_000, VIGILANT_BLUEPRINT);
  raider.transponder.on = false;
  raider.sensors.radar.on = true;
  const track = () => player.sensors.tracker.tracks.find((t) => t.key === raider.id && t.status !== 'lost');
  const navy = stepUntil(step, () => track()?.idSide !== undefined, 600);
  expect(track()?.idSide).toBe('red');
  expect(trackRelation('blue', track()!)).toBe('hostile');
  const cls = stepUntil(step, () => track()?.classGuess !== undefined, 3_600);
  expect(track()?.classGuess).toBe('Corvette');
  expect(navy).toBeLessThan(cls);
  step(1_800);
  expect(track()?.pos).toBeNull();
  expect(track()?.hull).toBeUndefined();
  expect(track()?.lastIff).toBeUndefined();
});

test('radar echoes carry the track estimate\'s error: they gather at the symbol, not at the hidden true place', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(2 * SENSOR_TUNING.radar.scan_s);
  const track = player.sensors.tracker.tracks.find((t) => t.key === raider.id && t.status !== 'lost')!;
  const bias = track.bias!;
  expect(Math.hypot(bias.x, bias.y)).toBeGreaterThan(10);
  const echo = player.sensors.radar.afterglow.at(-1)!;
  const truth = raider.helm.s.pos;
  const estimate = trackPosition(track, encounter.tick * SIM_DT)!;
  // The latest echo lies by the estimate, off the truth by about the estimate's own error.
  expect(Math.hypot(echo.pos.x - estimate.x, echo.pos.y - estimate.y)).toBeLessThan(Math.hypot(echo.pos.x - truth.x, echo.pos.y - truth.y));
});

test('a destroyed ship breaks into a few large fragments that drift with it and that radar tracks', () => {
  const { player, raider, encounter, step, order } = duel();
  const d = WEAPON_TUNING.debris;
  shatter(encounter, raider, encounter.tick * SIM_DT);
  const debris = encounter.environment.objects.filter((object) => object.kind === 'debris');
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
  const tracked = player.sensors.tracker.tracks.filter((track) => ids.has(track.key) && track.status !== 'lost');
  expect(tracked.length).toBeGreaterThan(0);
});

test('an infrared seeker picks a plume up as far as its brightness allows: the range grows with its square root', () => {
  // Full Kestrel plume: the rated range; a quarter of it: half the range; a coasting drive: nothing.
  expect(irPickupRange('fast', 1)).toBe(TORPEDOES.fast.seeker.irRange_km);
  expect(irPickupRange('fast', 0.25)).toBeCloseTo(TORPEDOES.fast.seeker.irRange_km / 2, 9);
  expect(irPickupRange('fast', 0)).toBe(0);
  // ARM's eye reaches four times as far as FAST's: the round for a quiet, blind search.
  expect(irPickupRange('arm', 1)).toBe(4 * irPickupRange('fast', 1));
});
