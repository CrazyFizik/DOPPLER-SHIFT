import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, stepEncounter, type Encounter } from '../src/sim/ship/encounter';
import { createFlightState } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type Order, type SpaceShip, pdsAmmo, stockPds } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { lockInterval } from '../src/sim/sensors/radar';
import { trackUncertainty } from '../src/sim/sensors/tracker';
/** A track refined by LOCK well inside a FAST seeker's basket: the player's shot in these tests, km. */
const REFINED_KM = 60;
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { PDS_SETS } from '../src/sim/weapons/pdsBlueprints';
import { KESTREL_BLUEPRINT, TRADER_BLUEPRINT, type ShipBlueprint } from '../src/sim/blueprints';
import { fragmentDamage, TORPEDOES } from '../src/sim/weapons/torpedoBlueprints';
import { combatFeedback } from '../src/game/combatFeedback';
import { warningText } from '../src/game/bridgeWarnings';

/** The tube and salvo mechanics are tested on a four-tube corvette, whatever the current design carries. */
const FOUR_TUBES: ShipBlueprint = { ...KESTREL_BLUEPRINT, tubes: 4, loadout: { fast: 10, arm: 6 } };

function duel(range = 4_000, raiderBlueprint = FOUR_TUBES): { player: SpaceShip; raider: SpaceShip; encounter: Encounter; step: (s: number) => void; order: (o: Order) => void } {
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11, blueprint: FOUR_TUBES }, createFlightState('m8', 'bangBang'), new PlayerHelm());
  const raiderFlight = createFlightState('m8', 'bangBang');
  raiderFlight.s = { ...raiderFlight.s, pos: { x: range, y: 1_000 }, vel: { x: -0.2, y: 0.05 } };
  const raider = createSpaceShip(2, { side: 'red', hullNumber: 72, blueprint: raiderBlueprint }, raiderFlight, { orders: () => [] });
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

test('a fast torpedo rides our LOCK in silence: the target hears the LOCK, never a seeker, and is hit', () => {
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
  let modes = new Set<string | null>();
  for (let s = 0; s < 1_500 && raider.weapons.hull === WEAPON_TUNING.hull.points; s++) {
    step(1);
    seekerSeen ||= raider.rwr.seeker;
    for (const torpedo of encounter.torpedoes) modes.add(torpedo.mode);
  }
  expect(modes).toContain('semiActive');
  expect(modes).not.toContain('active');
  expect(seekerSeen).toBe(false);
  expect(raider.weapons.hull).toBeCloseTo(hullAfter(raider, TORPEDOES.fast.warhead.damage), 6);
  expect(encounter.torpedoes).toHaveLength(0);
  const ownShot = combatFeedback(encounter, player.id).filter((event) => event.weapon === 1);
  expect(ownShot.map((event) => event.kind)).toEqual(['launch', 'hit']);
  expect(ownShot[0].text).toContain('T' + String(number).padStart(2, '0'));
  const received = combatFeedback(encounter, raider.id);
  expect(received.filter((event) => event.kind === 'lock-warning')).toHaveLength(1);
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

test('an anti-radiation torpedo homes in silence on a transmitting radar, and falls back to infrared on a silent one', () => {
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
    let seekerSeen = false;
    for (let s = 0; s < 4_000 && encounter.torpedoes.length > 0; s++) {
      step(1);
      homed ||= encounter.torpedoes.some((torpedo) => torpedo.homing === raider.id);
      seekerSeen ||= raider.rwr.seeker;
    }
    expect(seekerSeen).toBe(false);
    // A coasting ship shows no plume: the infrared fallback has nothing to see either.
    expect(homed).toBe(transmitting);
    if (transmitting) expect(raider.weapons.hull).toBeCloseTo(Math.max(0, hullAfter(raider, TORPEDOES.arm.warhead.damage)), 6);
  }
});

test('an ARM fired at a bearing-only ESM contact flies on its own seeker to the transmitter on its line', () => {
  const { player, raider, encounter, step, order } = duel(6_000);
  stockPds(raider, 0);
  // A neutral 1,100 km from the raider, 10° off the line to it.
  const traderFlight = createFlightState('m8', 'bangBang');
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
  expect(combatFeedback(encounter, player.id).filter((event) => event.weapon === 1).map((event) => event.kind)).toEqual(['hit']);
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

test('a torpedo that loses its target self-destructs once it has had no fix for selfDestruct_s', () => {
  const { player, raider, encounter, step, order } = duel();
  stockPds(raider, 0);
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  order({ kind: 'launch', track: raiderTrack(player, raider) });
  step(1);
  expect(encounter.torpedoes).toHaveLength(1);
  // The target vanishes: far out of every sensor, our radar off, our track dropped.
  order({ kind: 'radar', on: false });
  raider.helm.s = { ...raider.helm.s, pos: { x: 1_000_000, y: 1_000_000 }, vel: { x: 0, y: 0 } };
  const lostAt = encounter.tick * SIM_DT;
  let gone = Infinity;
  for (let s = 0; s < 2 * WEAPON_TUNING.guidance.selfDestruct_s && gone === Infinity; s++) {
    player.sensors.tracker.tracks.length = 0;
    step(1);
    if (encounter.torpedoes.length === 0) gone = encounter.tick * SIM_DT - lostAt;
  }
  expect(gone).toBeGreaterThanOrEqual(WEAPON_TUNING.guidance.selfDestruct_s - 2);
  expect(gone).toBeLessThan(WEAPON_TUNING.guidance.selfDestruct_s + 2);
  expect(encounter.combatReports.get(player.id)?.some((report) => report.kind === 'expired')).toBe(true);
});
