import { KESTREL_BLUEPRINT } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { ShipTypeCode, StandardIdentity } from '../src/sim/ship/registry';
import { sandboxEnvironment } from '../src/game/sandboxScene';
import { AiCaptain, HUNTER_TUNING, legToward } from '../src/sim/ai/hunter';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, stepEncounter, TORPEDO_IDS } from '../src/sim/ship/encounter';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, type Order } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { weaponControls } from '../src/game/contactSelection';
import type { Track } from '../src/sim/sensors/tracker';
import { REFERENCE_BLUEPRINT } from './fixtures/radar';

/** `reaction_s: 0`: the crew has its fire solution at once, for trials of what it fires. */
function fixture(options: { reaction_s?: number; seed?: number } = {}) {
  const patrol = [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 750 }];
  const captain = new AiCaptain(patrol, 0, options.seed ?? 1, options);
  // Loader and salvo rules are tested on a four-tube corvette, whatever the current design carries.
  const ship = createSpaceShip(2, { side: 'red', hullNumber: 72, blueprint: { ...KESTREL_BLUEPRINT, tubes: 4, loadout: { fast: 10, arm: 6 } } }, captain);
  // FAST in every tube to start, the magazine adjusted (a ship sails with the types in turn).
  for (const tube of ship.weapons.tubes) {
    if (tube.loaded === 'arm') {
      ship.weapons.stores.arm++;
      ship.weapons.stores.fast--;
    }
    tube.load = 'fast';
    tube.loaded = 'fast';
  }
  return { patrol, ship, captain };
}

function onWatchDuel() {
  const playerHelm = new PlayerHelm();
  // Identity logic, not sensor pace: both ships carry the fast reference radar.
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11, blueprint: REFERENCE_BLUEPRINT }, playerHelm);
  const patrol = [{ x: 6000, y: 3000 }, { x: 3000, y: 6000 }];
  const raider = createSpaceShip(2, { side: 'red', hullNumber: 72, blueprint: REFERENCE_BLUEPRINT }, new AiCaptain(patrol));
  raider.helm.s.pos = patrol[0];
  const encounter = createEncounter(1, [player, raider], sandboxEnvironment());
  return { player, playerHelm, raider, encounter };
}

const stepHunterDuel = (duel: ReturnType<typeof onWatchDuel>) => stepEncounter(duel.encounter, SIM_DT);

/** Ticks between two of the captain's decisions. */
const DECIDE_TICKS = Math.round(HUNTER_TUNING.decide_s / SIM_DT);

/**
 * Every order of the captain's next `count` decisions. Each takes a whole decision period: the
 * decision call, then the quiet ticks up to the next, so calls stay aligned from a fresh captain.
 */
function decisions(captain: AiCaptain, ship: Parameters<AiCaptain['orders']>[0], count: number, apply = false): Order[] {
  const orders: Order[] = [];
  for (let i = 0; i < count * DECIDE_TICKS; i++) {
    for (const order of captain.orders(ship)) {
      orders.push(order);
      if (apply) applyOrder(ship, order);
    }
  }
  return orders;
}

function contact(number: number, changes: Partial<Track>): Track {
  return {
    number, key: 100 + number, status: 'confirmed', sources: ['R'], sourceSeen: {}, cov: { pp: 0.5, pv: 0, vv: 0 }, pos: { x: 3_000, y: 0 },
    vel: { x: 0, y: 0 }, radial: 0, errAlong: 1, errCross: 1, bearing: 0, origin: { x: 0, y: 0 },
    rangePlots: [], bearingPlots: [], lastRange: 0, lastBearing: 0, lastUpdate: 0, updates: 3, ...changes,
  };
}

test('a silent patrol flies burn, coast, burn to each waypoint, then on to the next', () => {
  const { ship, patrol } = fixture();
  const encounter = createEncounter(1, [ship]);
  const visited: number[] = [];
  let burning = 0;
  let coasting = 0;
  const steps = 7_200 / SIM_DT;
  for (let i = 0; i < steps; ++i) {
    stepEncounter(encounter, SIM_DT);
    const at = patrol.findIndex((p) => Math.hypot(ship.helm.s.pos.x - p.x, ship.helm.s.pos.y - p.y) < 20);
    if (at >= 0 && visited[visited.length - 1] !== at) visited.push(at);
    if (ship.helm.thrust > 0.01) burning++;
    if (ship.helm.orderKind === 'coast') coasting++;
  }
  // It stands on each waypoint in turn.
  expect(visited.slice(0, 3)).toEqual([0, 1, 2]);
  // A coasting ship is dark to infrared: the drive is off most of the time.
  expect(coasting / steps).toBeGreaterThan(0.4);
  expect(burning / steps).toBeLessThan(0.5);
  expect(ship.sensors.radar.on).toBe(false);
});

test('IFF outranks closer anonymous returns; loss clears the contact order and restores patrol', () => {
  const { ship, captain, patrol } = fixture();
  const known = contact(17, { key: -15, pos: { x: 10_000, y: 0 }, radial: -2,
    iff: { name: 'Kestrel', fleetClass: 'corvette', prefix: ShipTypeCode.FS, pennant: 'F11', side: 'blue' } });
  ship.sensors.tracker.tracks = [contact(18, {}), known];
  const orders = captain.orders(ship);
  expect(orders.filter(order => order.kind === 'lock')).toEqual([{ kind: 'lock', track: 17 }]);
  for (const order of orders) applyOrder(ship, order);
  expect(shipView(ship).radar.fireControlOn).toBe(true);
  expect(shipView(ship).lock).toBe(17);
  expect(ship.helm.route?.points).not.toEqual([patrol[1]]);

  ship.sensors.tracker.tracks = [];
  const resumed: Order[] = [];
  for (let i = 0; i < 5 / SIM_DT; ++i) resumed.push(...captain.orders(ship));
  for (const order of resumed) applyOrder(ship, order);
  expect(ship.sensors.radar.lock).toBeNull();
  expect(ship.sensors.radar.on).toBe(false);
  expect(ship.sensors.radar.fireControlOn).toBe(false);
  expect(ship.helm.route?.points).toEqual([patrol[1]]);
});

test('an anonymous IR bearing leaves the patrol moving and turns the search radar on to range and identify it', () => {
  const { ship, captain } = fixture();
  for (const order of captain.orders(ship)) applyOrder(ship, order);
  ship.sensors.tracker.tracks = [contact(3, { sources: ['I'], pos: null })];
  for (let i = 0; i < 5 / SIM_DT; ++i) {
    for (const order of captain.orders(ship)) applyOrder(ship, order);
  }
  expect(ship.helm.orderKind).toBe('goTo');
  expect(ship.sensors.radar.on).toBe(true);
});

test('a seeker warning takes one scripted escape leg and the EW suite even without a ranged contact', () => {
  const { ship, captain, patrol } = fixture();
  for (const order of captain.orders(ship)) applyOrder(ship, order);
  ship.rwr.seeker = true;
  const orders: Order[] = [];
  for (let i = 0; i < 15 / SIM_DT; ++i) {
    for (const order of captain.orders(ship)) {
      orders.push(order);
      applyOrder(ship, order);
    }
  }
  expect(orders.filter(o => o.kind === 'goTo')).toEqual([{ kind: 'goTo', point: patrol[2] }]);
  // One decoy kit per alarm, the jammer and the DRFM: the suite answers a seeker.
  expect(orders.filter(o => o.kind === 'chaff')).toHaveLength(1);
  expect(orders.some(o => o.kind === 'drfm')).toBe(true);
  expect(ship.ew.jammer).toBe(true);
  ship.rwr.seeker = false;
  // The escape stands `dwell_s` before the captain weighs it again.
  for (let i = 0; i < (HUNTER_TUNING.dwell_s + 5) / SIM_DT; ++i) {
    for (const order of captain.orders(ship)) applyOrder(ship, order);
  }
  expect(ship.ew.jammer).toBe(false);
  expect(ship.helm.route?.points).toEqual([patrol[1]]);
});

test('under a seeker warning the captain escapes but holds its lock and answers a good hostile track', () => {
  const { ship, captain, patrol } = fixture({ reaction_s: 0 });
  ship.sensors.tracker.tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 },
    iff: { name: 'Kestrel', fleetClass: 'corvette', prefix: ShipTypeCode.FS, pennant: 'F11', side: 'blue' } })];
  ship.rwr.seeker = true;
  // First decision: evade, and the solution is ready (aim); the second fires.
  const orders = decisions(captain, ship, 2);
  expect(orders).toContainEqual({ kind: 'goTo', point: legToward(ship.helm.s.pos, patrol[1]) });
  expect(orders).toContainEqual({ kind: 'jammer', on: true });
  expect(orders).toContainEqual({ kind: 'lock', track: 17 });
  expect(orders.filter(order => order.kind === 'launch')).toHaveLength(2);
});

test('a damaged captain releases one paired kit for a sustained alarm', () => {
  const { ship } = fixture();
  const encounter = createEncounter(1, [ship]);
  ship.units.hull.structure.hitPoints = 40;
  const initial = ship.ew.chaff;
  for (let i = 0; i < 180 / SIM_DT; i++) {
    ship.rwr.seeker = true;
    stepEncounter(encounter, SIM_DT);
    if (i === 0) expect(encounter.environment.objects.map(object => object.kind)).toEqual(['chaff', 'flare']);
  }
  // One kit for the whole alarm: its chaff and flare both still drift (a flare lasts 900 s).
  expect(ship.ew.chaff).toBe(initial - 1);
  expect(encounter.environment.objects.map(object => object.kind)).toEqual(['chaff', 'flare']);
});

test('a friendly signed track moving quickly past a silent patrol leaves its orders intact', () => {
  const { ship, captain } = fixture();
  ship.sensors.tracker.tracks = [contact(1, { radial: -3,
    iff: { name: 'Northwest Picket', fleetClass: 'corvette', side: 'red', prefix: ShipTypeCode.FS, pennant: 'F76' } })];
  expect(captain.orders(ship).map(o => o.kind).filter(kind => kind !== 'tubeLoad')).toEqual(['goTo']);
});

test('fixed navigation broadcasts are visible on both bridges without provoking SEARCH', () => {
  const duel = onWatchDuel();
  const magazine = duel.raider.weapons.magazine;
  duel.playerHelm.push({ kind: 'transponder', on: false });
  for (let i = 0; i < 40 / SIM_DT; ++i) stepHunterDuel(duel);
  for (const ship of [duel.player, duel.raider]) {
    expect(shipView(ship, null, duel.encounter.tick * SIM_DT).tracks.some(track => track.broadcastRole === 'NAV')).toBe(true);
  }
  expect(duel.raider.sensors.radar.on).toBe(false);
  expect(duel.raider.weapons.magazine).toBe(magazine);
});

test.each([true, false])('her own emissions give her away: the captain attacks with or without her reply, XPDR %s', xpdr => {
  const duel = onWatchDuel();
  duel.playerHelm.push({ kind: 'transponder', on: xpdr });
  duel.playerHelm.push({ kind: 'radar', on: true });
  // Identity logic, not pace: time enough to look her over, recognise her and work up a shot.
  for (let i = 0; i < 600 / SIM_DT && duel.encounter.torpedoes.length === 0; ++i) stepHunterDuel(duel);
  const launches = duel.encounter.torpedoes.filter(round => round.ownerId === duel.raider.id);
  expect(launches.length).toBeGreaterThan(0);
  const opponent = duel.raider.sensors.tracker.tracks.find(track => track.key === duel.player.id);
  expect(opponent).toBeDefined();
  expect(launches.every(round => round.trackNumber === opponent!.number)).toBe(true);
  if (!xpdr) {
    // No reply to its interrogation: her radar set and her navy's IFF mode, heard by its ESM, name
    // her navy (§5.6). Lighting her radar turned her from hunter into prey.
    expect(opponent!.iff ?? null).toBeNull();
    expect(opponent!.identity).toBe(StandardIdentity.Hostile);
    expect(opponent!.clues?.some(clue => clue.includes('blue IFF mode'))).toBe(true);
  }
});

test('the captain spares known civilians and allies; the player may fire on anyone', () => {
  const { ship, captain } = fixture();
  ship.sensors.tracker.tracks = [
    contact(1, { broadcastRole: 'SHIP' }),
    contact(2, { iff: { name: 'Relay Tender', fleetClass: 'corvette', side: 'neutral', pennant: 'F31', prefix: ShipTypeCode.FS } }),
    contact(3, { iff: null, lastIff: { name: 'Northwest Picket', fleetClass: 'corvette', side: 'red', pennant: 'F76', prefix: ShipTypeCode.FS } }),
  ];
  const orders = captain.orders(ship);
  expect(orders.some(o => o.kind === 'lock' || o.kind === 'launch')).toBe(false);
  expect(orders.some(o => o.kind === 'goTo')).toBe(true);
  const view = shipView(ship);
  for (const n of [1, 2, 3]) expect(weaponControls(view, { kind: 'track', number: n }).fireReason).toBe('');
  for (const n of [1, 2, 3]) applyOrder(ship, { kind: 'launch', track: n });
  expect(ship.weapons.launches).toEqual([1, 2, 3].map(track => ({ track, tube: null })));
});

test('a public launch declaration identifies the firing faction only on an independently observed track', () => {
  const duel = onWatchDuel();
  duel.playerHelm.push({ kind: 'transponder', on: false });
  duel.playerHelm.push({ kind: 'radar', on: true });
  for (let i = 0; i < 300 / SIM_DT; i++) stepHunterDuel(duel);
  expect(duel.raider.weapons.totalLaunches).toBe(0);
  const assigned = duel.player.sensors.tracker.tracks.find(t => t.key === duel.raider.id && t.status === 'confirmed')!;
  duel.playerHelm.push({ kind: 'launch', track: assigned.number });
  // The raider answers once its own track is precise enough to shoot (seeker chance times warhead, weighed by roulette).
  for (let i = 0; i < 900 / SIM_DT && duel.raider.weapons.totalLaunches === 0; i++) stepHunterDuel(duel);
  const seen = duel.raider.sensors.tracker.tracks.find(t => t.key === duel.player.id && t.status === 'confirmed')!;
  expect(seen.declaredSide).toBe('blue');
  expect(seen.iff).toBeNull();
  // No IFF reply ever: a name, if it has one by now, came from her fingerprint, not a reply.
  expect(seen.lastIff).toBeUndefined();
  expect(duel.player.transponder.on).toBe(false);
  expect(duel.encounter.torpedoes.some(t => t.ownerId === duel.raider.id && t.trackNumber === seen.number)).toBe(true);
});

test('a launch declaration cannot create an observation, position or pennant for a silent ship', () => {
  const shooter = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const observer = createSpaceShip(2, { side: 'red', hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  // Far enough that the shooter's radiators do not show on its IRST: the shooter is silent and cold.
  observer.helm.s.pos = { x: 40_000, y: 0 };
  shooter.transponder.on = false;
  shooter.sensors.tracker.tracks = [contact(14, { key: 2, pos: { x: 4000, y: 0 } })];
  const encounter = createEncounter(1, [shooter, observer]);
  applyOrder(shooter, { kind: 'launch', track: 14 });
  for (let i = 0; i < 125 / SIM_DT; i++) stepEncounter(encounter, SIM_DT);
  expect(shooter.weapons.totalLaunches).toBe(1);
  const tracks = observer.sensors.tracker.tracks;
  expect(tracks.some(t => t.key === shooter.id)).toBe(false);
  // The call's bearing can name only a track the observer already holds: here the round's motor,
  // seen by IRST on the same bearing (a faint plume looks as much a ship as a round).
  expect(tracks.filter(t => t.declaredSide).every(t => t.key >= TORPEDO_IDS && t.declaredSide === 'blue')).toBe(true);
});

test('switching off a transponder leaves its earlier reply on the same continuous track', () => {
  const duel = onWatchDuel();
  duel.playerHelm.push({ kind: 'radar', on: true });
  for (let i = 0; i < 300 / SIM_DT && duel.raider.sensors.radar.lock === null; ++i) stepHunterDuel(duel);
  const before = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
  const identified = before.tracks.find(track => track.number === before.lock);
  expect(identified?.iff?.pennant).toBe('F11');
  duel.playerHelm.push({ kind: 'transponder', on: false });
  for (let i = 0; i < 5 / SIM_DT; ++i) stepHunterDuel(duel);
  const after = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
  const contact = after.tracks.find(track => track.number === before.lock);
  expect(contact?.iff).toBeNull();
  expect(contact?.lastIff?.pennant).toBe('F11');
  expect(after.lock).toBe(before.lock);
});

const KESTREL_IFF = { name: 'Kestrel', fleetClass: 'corvette', prefix: ShipTypeCode.FS, pennant: 'F11', side: 'blue' } as const;

test('the captain fires an ARM at a hostile radar or jammer heard only on ESM, from the tube that holds it', () => {
  for (const emitter of ['radar', 'jammer'] as const) {
    const { ship, captain } = fixture({ reaction_s: 0 });
    ship.weapons.tubes[3] = { load: 'arm', loaded: 'arm', readyAt: 0 };
    ship.sensors.tracker.tracks = [contact(9, { pos: null, sources: ['E'], emitter, errCross: 0.2 * Math.PI / 180, iff: KESTREL_IFF })];
    const launches = decisions(captain, ship, 2).filter(order => order.kind === 'launch');
    expect(launches).toEqual([{ kind: 'launch', track: 9, tube: 3 }]);
  }
});

test('a silent contact draws no ARM, and a FAST needs a range', () => {
  const { ship, captain } = fixture();
  ship.weapons.tubes[3] = { load: 'arm', loaded: 'arm', readyAt: 0 };
  ship.sensors.tracker.tracks = [contact(9, { pos: null, sources: ['I'], errCross: 0.2 * Math.PI / 180, iff: KESTREL_IFF })];
  expect(captain.orders(ship).some(order => order.kind === 'launch')).toBe(false);
});

test('out of contact the captain shares its tubes by the mix aboard; in contact it never unloads a torpedo', () => {
  const { ship, captain } = fixture();
  ship.weapons.stores = { fast: 2, arm: 6 };
  // Aboard: 6 FAST (4 in the tubes) and 6 ARM: two tubes each.
  const orders = captain.orders(ship).filter(order => order.kind === 'tubeLoad');
  expect(orders).toEqual([{ kind: 'tubeLoad', tube: 2, type: 'arm' }, { kind: 'tubeLoad', tube: 3, type: 'arm' }]);

  const engaged = fixture();
  engaged.ship.weapons.stores = { fast: 2, arm: 6 };
  engaged.ship.sensors.tracker.tracks = [contact(17, { key: -15, pos: { x: 30_000, y: 0 }, iff: KESTREL_IFF })];
  expect(engaged.captain.orders(engaged.ship).some(order => order.kind === 'tubeLoad')).toBe(false);
});

test('the roulette fires a lone shot with the chance its seeker finds the target', () => {
  // A FAST track whose error equals the seeker basket: the target is inside it with 1 − 1/e.
  const chance = 1 - Math.exp(-1);
  let fired = 0;
  const runs = 400;
  for (let seed = 1; seed <= runs; seed++) {
    const ship = createSpaceShip(2, { side: 'red', hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
    const captain = new AiCaptain([{ x: 0, y: 0 }], 0, seed, { reaction_s: 0 });
    const basket = 400;
    ship.sensors.tracker.tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, cov: { pp: basket ** 2 / 2, pv: 0, vv: 0 }, iff: KESTREL_IFF })];
    // The first decision readies the solution; the second is the one roulette spin measured.
    if (decisions(captain, ship, 2).some(order => order.kind === 'launch')) fired++;
  }
  expect(fired / runs).toBeGreaterThan(chance - 0.08);
  expect(fired / runs).toBeLessThan(chance + 0.08);
});

test('a crew needs time for a fire solution: the first salvo comes after a scattered delay, not at once', () => {
  const first: number[] = [];
  for (let seed = 1; seed <= 60; seed++) {
    const { ship, captain } = fixture({ seed });
    ship.sensors.tracker.tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, iff: KESTREL_IFF })];
    for (let decision = 0; decision < 4 * HUNTER_TUNING.reaction_s / HUNTER_TUNING.decide_s; decision++) {
      if (decisions(captain, ship, 1).some(order => order.kind === 'launch')) {
        first.push(decision * HUNTER_TUNING.decide_s);
        break;
      }
    }
  }
  // Nearly every crew fires within four mean reaction times, but hardly any at the first decisions.
  expect(first.length).toBeGreaterThan(50);
  expect(first.filter(t => t <= 2 * HUNTER_TUNING.decide_s).length).toBeLessThan(5);
  const mean = first.reduce((a, b) => a + b, 0) / first.length;
  expect(mean).toBeGreaterThan(0.5 * HUNTER_TUNING.reaction_s);
  expect(mean).toBeLessThan(1.5 * HUNTER_TUNING.reaction_s);
});

test('a seeker on a captain in contact: it evades or fights on by chance, and the choice stands a while', () => {
  let evaded = 0;
  const runs = 200;
  for (let seed = 1; seed <= runs; seed++) {
    const { ship, captain } = fixture({ seed });
    ship.sensors.tracker.tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, iff: KESTREL_IFF })];
    decisions(captain, ship, 1, true);
    // In contact long enough for a new choice; then the seeker.
    decisions(captain, ship, HUNTER_TUNING.dwell_s / HUNTER_TUNING.decide_s + 1, true);
    ship.rwr.seeker = true;
    const answer = decisions(captain, ship, 1, true);
    const evading = answer.some(order => order.kind === 'jammer' && order.on);
    if (evading) evaded++;
    // A captain that fights on keeps its LOCK and does not reconsider before `dwell_s`.
    if (!evading) {
      const next = decisions(captain, ship, HUNTER_TUNING.dwell_s / HUNTER_TUNING.decide_s - 1, true);
      expect(next.some(order => order.kind === 'jammer' && order.on)).toBe(false);
    }
  }
  expect(evaded / runs).toBeGreaterThan(HUNTER_TUNING.evade - 0.1);
  expect(evaded / runs).toBeLessThan(HUNTER_TUNING.evade + 0.1);
});

test('a ship sailing with its transponder on (a convoy) switches it off at the first sign of a threat', () => {
  const { ship, captain } = fixture();
  ship.transponder.on = true;
  decisions(captain, ship, 1, true);
  expect(ship.transponder.on).toBe(true);
  // An unidentified contact appears: off it goes.
  ship.sensors.tracker.tracks = [contact(5, { pos: { x: 8_000, y: 0 } })];
  decisions(captain, ship, 1, true);
  expect(ship.transponder.on).toBe(false);
});

test('a captain lights an unidentified contact in fire-control range with its LOCK, sooner or later', () => {
  let locked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const { ship, captain } = fixture({ seed });
    ship.sensors.tracker.tracks = [contact(5, { pos: { x: 5_000, y: 0 } })];
    if (decisions(captain, ship, 2 * HUNTER_TUNING.probe_s / HUNTER_TUNING.decide_s, true).some(order => order.kind === 'lock' && order.track === 5)) locked++;
  }
  // Within two mean probe times: about 1 - e^-2 = 86 % of the captains.
  expect(locked).toBeGreaterThan(28);
  expect(locked).toBeLessThan(40);
});
