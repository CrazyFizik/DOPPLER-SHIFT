import { fixture, onWatchDuel, stepHunterDuel, decisions, contact, KESTREL_IFF, DECIDE_TICKS } from './fixtures/hunter';
import { expect, test } from 'vitest';
import { AiCaptain, HUNTER_TUNING, legToward } from '../src/sim/ai/hunter';
import { seekerChance } from '../src/sim/ai/weaponChoice';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, stepEncounter, TORPEDO_IDS } from '../src/sim/ship/encounter';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, type Order } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { weaponControls } from '../src/game/contactSelection';
import { eShipTypeCode, eSide, eFleetClass } from '../src/sim/ship/enums';
import { eTrackSource, eEmitterKind, eBroadcastRole } from '../src/sim/sensors/enums';
import { placedRound } from './fixtures/weapons';

test('IFF outranks closer anonymous returns; loss clears the contact order and restores patrol', () => {
  // A trial captain goes out to its target at once (`reaction_s` 0): the choice of target is tested.
  const { ship, captain, patrol } = fixture({ reaction_s: 0 });
  const known = contact(17, { key: -15, pos: { x: 10_000, y: 0 }, radial: -2,
    iff: { name: 'Kestrel', fleetClass: eFleetClass.Corvette, prefix: eShipTypeCode.FS, pennant: 'F11', side: eSide.Blue } });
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
  ship.sensors.tracker.tracks = [contact(3, { sources: [eTrackSource.Infrared], pos: null })];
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

test('under a seeker warning the captain can escape firing or escape dark', () => {
  let fired = 0, dark = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const { ship, captain, patrol } = fixture({ reaction_s: 0, seed });
    ship.sensors.tracker.tracks = [contact(17, { pos: { x: 3_000, y: 0 }, iff: KESTREL_IFF, lastIff: KESTREL_IFF })];
    ship.rwr.seeker = true;
    const orders = decisions(captain, ship, 2, true);
    expect(orders).toContainEqual({ kind: 'goTo', point: legToward(ship.helm.s.pos, patrol[1]) });
    if (orders.some(order => order.kind === 'launch')) fired++;
    if (!ship.sensors.radar.fireControlOn) {
      dark++;
      expect(ship.sensors.radar.on || ship.ew.jammer).toBe(false);
    }
  }
  expect(fired).toBeGreaterThan(0);
  expect(dark).toBeGreaterThan(0);
});

test('support, target change and going dark all remain possible; rounds and threats change only their weights', () => {
  const sample = (support: boolean, threat: boolean) => {
    const counts = { keep: 0, change: 0, dark: 0 };
    for (let seed = 1; seed <= 400; seed++) {
      const { ship, captain } = fixture({ reaction_s: 0, seed });
      ship.sensors.tracker.tracks = [
        contact(17, { pos: { x: 10_000, y: 0 }, cov: { pp: 500 ** 2, pv: 0, vv: 0 }, iff: KESTREL_IFF }),
        contact(18, { pos: { x: 3_000, y: 0 }, iff: { ...KESTREL_IFF, pennant: 'F12' } }),
      ];
      const encounter = createEncounter(1, [ship]);
      const round = placedRound(encounter, ship.id, { x: 1_000, y: 0 }, 10);
      Object.assign(round, { trackNumber: 17, seekerOn: true, homing: null });
      ship.weapons.rounds = support ? [round] : [];
      ship.rwr.seeker = threat;
      for (const order of captain.orders(ship)) applyOrder(ship, order);
      if (ship.sensors.radar.lock === 17) counts.keep++;
      else if (ship.sensors.radar.lock === 18) counts.change++;
      else {
        expect(ship.sensors.radar.on || ship.sensors.radar.fireControlOn || ship.ew.jammer).toBe(false);
        counts.dark++;
      }
    }
    return counts;
  };
  const unsupported = sample(false, false), supported = sample(true, false), threatened = sample(true, true);
  expect(supported.keep).toBeGreaterThan(unsupported.keep);
  expect(supported.keep).toBeGreaterThan(supported.change);
  expect(supported.change).toBeGreaterThan(0);
  expect(supported.dark).toBeGreaterThan(0);
  expect(threatened.dark).toBeGreaterThan(supported.dark);
  expect(threatened.keep).toBeGreaterThan(0);
});

test('another salvo at the same contact does not reset LOCK; a dark decision never queues a FAST launch', () => {
  let launched = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const { ship, captain } = fixture({ reaction_s: 0, seed });
    ship.sensors.tracker.tracks = [contact(17, { iff: KESTREL_IFF })];
    applyOrder(ship, { kind: 'fireControl', on: true });
    applyOrder(ship, { kind: 'lock', track: 17 });
    const encounter = createEncounter(1, [ship]);
    const round = placedRound(encounter, ship.id, { x: 1_000, y: 0 }, 10);
    round.trackNumber = 17;
    ship.weapons.rounds = [round];
    for (let decision = 0; decision < 2; decision++) {
      const orders = decisions(captain, ship, 1, true);
      if (!orders.some(order => order.kind === 'launch')) continue;
      launched++;
      expect(orders.some(order => order.kind === 'lock' || (order.kind === 'fireControl' && !order.on))).toBe(false);
      expect(ship.sensors.radar.lock).toBe(17);
    }
  }
  expect(launched).toBeGreaterThan(80);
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
    iff: { name: 'Northwest Picket', fleetClass: eFleetClass.Corvette, side: eSide.Red, prefix: eShipTypeCode.FS, pennant: 'F76' } })];
  expect(captain.orders(ship).map(o => o.kind).filter(kind => kind !== 'tubeLoad')).toEqual(['goTo']);
});

test('fixed navigation broadcasts are visible on both bridges without provoking SEARCH', () => {
  const duel = onWatchDuel();
  const magazine = duel.raider.weapons.magazine;
  duel.playerHelm.push({ kind: 'transponder', on: false });
  for (let i = 0; i < 40 / SIM_DT; ++i) stepHunterDuel(duel);
  for (const ship of [duel.player, duel.raider]) {
    expect(shipView(ship, null, duel.encounter.tick * SIM_DT).tracks.some(track => track.broadcastRole === eBroadcastRole.Nav)).toBe(true);
  }
  expect(duel.raider.sensors.radar.on).toBe(false);
  expect(duel.raider.weapons.magazine).toBe(magazine);
});

test('the captain spares known civilians and allies; the player may fire on anyone', () => {
  const { ship, captain } = fixture();
  ship.sensors.tracker.tracks = [
    contact(1, { broadcastRole: eBroadcastRole.Ship }),
    contact(2, { iff: { name: 'Relay Tender', fleetClass: eFleetClass.Corvette, side: eSide.Neutral, pennant: 'F31', prefix: eShipTypeCode.FS } }),
    contact(3, { iff: null, lastIff: { name: 'Northwest Picket', fleetClass: eFleetClass.Corvette, side: eSide.Red, pennant: 'F76', prefix: eShipTypeCode.FS } }),
  ];
  const orders = captain.orders(ship);
  expect(orders.some(o => o.kind === 'lock' || o.kind === 'launch')).toBe(false);
  expect(orders.some(o => o.kind === 'goTo')).toBe(true);
  const view = shipView(ship);
  for (const n of [1, 2, 3]) expect(weaponControls(view, { kind: 'track', number: n }).fireReason).toBe('');
  for (const n of [1, 2, 3]) applyOrder(ship, { kind: 'launch', track: n });
  expect(ship.weapons.launches).toEqual([1, 2, 3].map(track => ({ track, tube: null })));
});

test('a launch declaration cannot create an observation, position or pennant for a silent ship', () => {
  const shooter = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const observer = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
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
  expect(tracks.filter(t => t.declaredSide).every(t => t.key >= TORPEDO_IDS && t.declaredSide === eSide.Blue)).toBe(true);
});

test('switching off a transponder leaves its earlier reply on the same continuous track', () => {
  const duel = onWatchDuel({ reaction_s: 0 });
  duel.playerHelm.push({ kind: 'radar', on: true });
  // The raider's weapons take the LOCK onto the player once they work up a shot (a probe may hold it first).
  const lockedOnPlayer = () => {
    const view = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
    return view.tracks.find(track => track.number === view.lock)?.iff?.pennant === 'F11';
  };
  for (let i = 0; i < 3_600 / SIM_DT && (i % DECIDE_TICKS !== 0 || !lockedOnPlayer()); ++i) stepHunterDuel(duel);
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

test('the captain fires an ARM at a hostile radar or jammer heard only on ESM, from the tube that holds it', () => {
  for (const emitter of [eEmitterKind.Radar, eEmitterKind.Jammer] as const) {
    const { ship, captain } = fixture({ reaction_s: 0 });
    ship.weapons.tubes[3] = { load: 'arm', loaded: 'arm', readyAt: 0 };
    ship.sensors.tracker.tracks = [contact(9, { pos: null, sources: [eTrackSource.Esm], emitter, errCross: 0.2 * Math.PI / 180, iff: KESTREL_IFF })];
    const launches = decisions(captain, ship, 2).filter(order => order.kind === 'launch');
    expect(launches).toEqual([{ kind: 'launch', track: 9, tube: 3 }]);
  }
});

test('a silent contact draws no ARM, and a FAST needs a range', () => {
  const { ship, captain } = fixture();
  ship.weapons.tubes[3] = { load: 'arm', loaded: 'arm', readyAt: 0 };
  ship.sensors.tracker.tracks = [contact(9, { pos: null, sources: [eTrackSource.Infrared], errCross: 0.2 * Math.PI / 180, iff: KESTREL_IFF })];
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

test('with fire control maintained, the roulette fires a lone shot with its seeker chance', () => {
  // A FAST track with an 800 km error: the only shot, fired with the chance the shot model gives
  // it (weaponChoice.seekerChance), whatever that is.
  let fired = 0;
  let chance = 0;
  let eligible = 0;
  const runs = 400;
  for (let seed = 1; seed <= runs; seed++) {
    const ship = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
    const captain = new AiCaptain([{ x: 0, y: 0 }], 0, seed, { reaction_s: 0 });
    const error = 800;
    ship.sensors.tracker.tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, cov: { pp: error ** 2 / 2, pv: 0, vv: 0 }, iff: KESTREL_IFF })];
    chance = seekerChance('fast', shipView(ship, null, 0).tracks[0], ship);
    decisions(captain, ship, 1, true);
    const locked = ship.sensors.radar.lock === 17;
    const orders = decisions(captain, ship, 1, true);
    if (locked && ship.sensors.radar.lock === 17) {
      eligible++;
      if (orders.some(order => order.kind === 'launch')) fired++;
    }
  }
  expect(chance).toBeGreaterThan(0.2);
  expect(chance).toBeLessThan(0.8);
  expect(eligible).toBeGreaterThan(0.7 * runs);
  expect(fired / eligible).toBeGreaterThan(chance - 0.08);
  expect(fired / eligible).toBeLessThan(chance + 0.08);
});

test('a crew needs time for a fire solution: the first salvo comes after a scattered delay, not at once', () => {
  const first: number[] = [];
  const runs = 400;
  for (let seed = 1; seed <= runs; seed++) {
    const { ship, captain } = fixture({ seed });
    ship.sensors.tracker.tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, iff: KESTREL_IFF, lastIff: KESTREL_IFF })];
    // The weapons work on their own: the helm going out to the target is not what fires.
    for (let decision = 0; decision < 12 * HUNTER_TUNING.reaction_s / HUNTER_TUNING.decide_s; decision++) {
      // This tests crew delay, not the falling value of a stale, never-updated contact.
      const track = ship.sensors.tracker.tracks[0];
      track.lastUpdate = track.lastRange = decision * HUNTER_TUNING.decide_s;
      if (decisions(captain, ship, 1, true).some(order => order.kind === 'launch')) {
        first.push(decision * HUNTER_TUNING.decide_s);
        break;
      }
    }
  }
  // Nearly every crew fires within four mean reaction times (1 − e⁻⁴ = 98 %),
  // but hardly any by the third decision: that needs the solution on one of the first two,
  // 1 − e^(−2·decide_s/reaction_s) = 3.3 %; 6 % is three binomial deviations above it over 400 crews.
  expect(first.filter(t => t <= 4 * HUNTER_TUNING.reaction_s).length / runs).toBeGreaterThan(0.9);
  expect(first.filter(t => t <= 2 * HUNTER_TUNING.decide_s).length / runs).toBeLessThan(0.06);
  const mean = first.reduce((a, b) => a + b, 0) / first.length;
  expect(mean).toBeGreaterThan(0.5 * HUNTER_TUNING.reaction_s);
  expect(mean).toBeLessThan(1.5 * HUNTER_TUNING.reaction_s);
});

test('a seeker on a captain in contact: it evades or fights on by chance, and the choice stands a while', () => {
  let evaded = 0;
  const runs = 200;
  for (let seed = 1; seed <= runs; seed++) {
    // A trial captain (`reaction_s` 0) is in contact at the first decision.
    const { ship, captain } = fixture({ seed, reaction_s: 0 });
    ship.sensors.tracker.tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, iff: KESTREL_IFF })];
    decisions(captain, ship, 1, true);
    // In contact long enough for a new choice; then the seeker.
    decisions(captain, ship, HUNTER_TUNING.dwell_s / HUNTER_TUNING.decide_s + 1, true);
    ship.rwr.seeker = true;
    const answer = decisions(captain, ship, 1, true);
    const evading = answer.some(order => order.kind === 'jammer' && order.on);
    if (evading) evaded++;
    // The helm choice stands; the separate fire-control choice may still go dark.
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
