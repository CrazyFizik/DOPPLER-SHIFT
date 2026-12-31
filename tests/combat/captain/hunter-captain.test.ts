import '../../fixtures/coldShips';
import { prepareBay, setTube } from '../../fixtures/bay';
import { RoundReadout } from '../../../src/sim/weapons/reports/RoundReadout';
import { bridgeFixture, preparedSolution, setFixtureEstimate } from '../../fixtures/sensors';
import { fixture, onWatchDuel, stepHunterDuel, decisions, contact, KESTREL_IFF } from '../../fixtures/hunter';
import { expect, test, vi } from 'vitest';
import { AiCaptain, HUNTER_TUNING, engagementChance, legToward, packChance } from '../../../src/sim/ai/hunter';
import { seekerChance } from '../../../src/sim/ai/weaponChoice';
import { SIM_DT } from '../../../src/sim/clock';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, type Order } from '../../../src/sim/ship/spaceShip';
import { ContactAffiliation } from '../../../src/sim/sensors/picture/ContactAffiliation';
import { shipView } from '../../../src/sim/ship/view';
import { weaponControls } from '../../../src/game/contactSelection';
import { eShipTypeCode, eSide, eShipType } from '../../../src/sim/ship/enums';
import { eStandardIdentity, eCategory, eClosureSource, eDefenceReason, eTrackSource, eEmitterKind, eBroadcastRole, eFireControlMode } from '../../../src/sim/sensors/enums';
import { placedRound } from '../../fixtures/weapons';



test('a captain withdraws the old report and stops issuing combat orders on total CMS loss', () =>
{
    const { ship, captain } = fixture({ reaction_s: 0 });
    bridgeFixture(ship).tracks = [contact(17, { pos: { x: 10_000, y: 0 }, radial: -2, iff: KESTREL_IFF })];
    decisions(captain, ship, 1, true);
    expect(captain.takeReports().some(report => report.kind === 'contact')).toBe(true);
    expect(shipView(ship).lock).toBe(17);
    ship.Cms.SetSwitchedOff(true);
    const orders = decisions(captain, ship, 3, true);
    expect(captain.engaged).toBe(false);
    expect(shipView(ship).tracks).toEqual([]);
    expect(orders.filter(order => ['launch', 'salvo', 'lock', 'fireControl', 'pursue'].includes(order.kind))).toEqual([]);
    expect(captain.takeReports().map(report => report.kind)).toEqual(['lost']);
});

test('IFF outranks closer anonymous returns; loss clears the contact order and restores patrol', () => {
  // A trial captain goes out to its target at once (`reaction_s` 0): the choice of target is tested.
  const { ship, captain, patrol } = fixture({ reaction_s: 0 });
  const known = contact(17, { key: -15, pos: { x: 10_000, y: 0 }, radial: -2,
    iff: { name: 'Kestrel', shipType: eShipType.Corvette, prefix: eShipTypeCode.FS, pennant: 'F11', side: eSide.Blue } });
  bridgeFixture(ship).tracks = [contact(18, {}), known];
  const orders = captain.orders(ship);
  expect(orders.filter(order => order.kind === 'lock')).toEqual([{ kind: 'lock', track: 17, reference: known.reference }]);
  for (const order of orders) applyOrder(ship, order);
  expect(shipView(ship).radar.fireControlOn).toBe(true);
  expect(shipView(ship).lock).toBe(17);
  expect(ship.helm.route?.points).not.toEqual([patrol[1]]);

  bridgeFixture(ship).tracks = [];
  const resumed: Order[] = [];
  for (let i = 0; i < 5 / SIM_DT; ++i) resumed.push(...captain.orders(ship));
  for (const order of resumed) applyOrder(ship, order);
  expect(ship.sensors.radar.lock).toBeNull();
  expect(ship.sensors.radar.on).toBe(false);
  expect(ship.sensors.radar.fireControlOn).toBe(false);
  expect(ship.helm.route?.points).toEqual([patrol[1]]);
});

test('hunters listen first on an anonymous bearing while a formation searches from its leader', () => {
  const searches = (formation: boolean, decisionsTaken: number) => {
    let count = 0;
    for (let seed = 1; seed <= 64; seed++) {
      const { ship, captain, patrol } = fixture({ seed });
      captain.command({ kind: 'patrol', route: patrol, leads: () => formation });
      bridgeFixture(ship).tracks = [contact(3, { sources: [eTrackSource.Infrared], pos: null })];
      decisions(captain, ship, decisionsTaken, true);
      expect(ship.helm.orderKind).toBe('goTo');
      if (ship.sensors.radar.on) count++;
    }
    return count;
  };
  const first = searches(false, 1);
  const later = searches(false, 60);
  expect(first).toBeLessThan(12);
  expect(later).toBeGreaterThan(40);
  expect(later).toBeLessThan(64);
  expect(searches(true, 1)).toBe(64);
});

test('hunters treat weak evidence for a neutral operator like any unknown', () => {
  const probes = (idSide?: eSide, sideSure = false) => {
    const emissions: number[] = [];
    for (let seed = 1; seed <= 32; seed++) {
      const { ship, captain } = fixture({ seed });
      bridgeFixture(ship).tracks = [contact(5, { idSide, sideSure, identity: eStandardIdentity.Unknown })];
      const orders = decisions(captain, ship, 120, true);
      if (orders.some(o => (o.kind === 'fireControl' || o.kind === 'radar') && o.on)) emissions.push(seed);
    }
    return emissions;
  };
  const unknown = probes();
  expect(unknown.length).toBeGreaterThan(20);
  expect(probes(eSide.Neutral)).toEqual(unknown);
  expect(probes(eSide.Neutral, true).length).toBeLessThan(2);
  expect(probes(eSide.Red).length).toBeLessThan(2);
});

test('leaders and wings take fewer risks on the same uncertain contact, and only the leader routinely probes', () => {
  const sample = (role: 'hunter' | 'leader' | 'escort') => {
    let probes = 0;
    let attacks = 0;
    for (let seed = 1; seed <= 96; seed++) {
      const { ship, captain, patrol } = fixture({ seed });
      if (role === 'escort') captain.command({ kind: 'escort', leader: () => patrol[0], offset: patrol[1] });
      else captain.command({ kind: 'patrol', route: patrol, leads: () => role === 'leader' });
      bridgeFixture(ship).tracks = [contact(17, { identity: eStandardIdentity.Suspect, idSide: eSide.Blue, sideSure: false })];
      decisions(captain, ship, 1, true);
      if (captain.takeReports().some(r => r.kind === 'contact')) attacks++;
      else if (decisions(captain, ship, 24, true).some(o => o.kind === 'lock')) probes++;
    }
    return { attacks, probes };
  };
  const hunter = sample('hunter');
  const leader = sample('leader');
  const wing = sample('escort');
  expect(leader.attacks).toBeGreaterThan(15);
  expect(leader.attacks).toBeLessThan(hunter.attacks);
  expect(wing.attacks).toBe(leader.attacks);
  expect(leader.probes).toBeGreaterThan(hunter.probes);
  expect(wing.probes).toBeLessThan(hunter.probes);
});

test.each([1, SIM_DT])('a single ICW alarm gets a helm decision and one independent pack choice at dt=%s', dt =>
{
    const runs = 256;
    let escapes = 0;
    let packs = 0;
    for (let seed = 1; seed <= runs; ++seed)
    {
        const { captain, ship } = fixture({ seed });
        ship.rwr.launch = true;
        const orders = captain.orders(ship, dt);
        const evading = orders.some(o => o.kind === 'jammer' && o.on);
        const fired = orders.some(o => o.kind === 'chaff');
        if (evading) ++escapes;
        if (fired) ++packs;
        if (fired && !evading) throw new Error('Released outside evasion');
        for (let i = 1; i < HUNTER_TUNING.decide_s / dt; ++i)
        {
            const interim = captain.orders(ship, dt);
            if (interim.some(o => o.kind === 'chaff' || o.kind === 'jammer')) throw new Error('Alarm rerolled between decisions');
        }
    }
    expect(escapes / runs).toBeGreaterThan(0.5);
    expect(escapes / runs).toBeLessThan(0.7);
    const p = HUNTER_TUNING.packChance;
    expect(packs).toBeGreaterThan(0);
    expect(Math.abs(packs / escapes - p)).toBeLessThan(3 * Math.sqrt(p * (1 - p) / escapes));
});

test('the last actual charge sets both ends of the recovery curve, including an aborted pack', () =>
{
    const { ship } = fixture();
    const blueprint = { ...ship.blueprint, cmee: { ...ship.blueprint.cmee, flareLife_s: 12, chaffLife_s: 52 } };
    const hull = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
    const world = createEncounter(21, [hull]);
    const advance = (seconds: number) => { for (let i = 0; i < seconds; ++i) world.Step(1); };
    const unit = hull.Cmee;
    const full = HUNTER_TUNING.packChance;
    expect(full).toBe(0.125);
    expect(packChance(unit)).toBe(full);
    hull.ApplyOrder({ kind: 'chaff' });
    expect(packChance(unit)).toBe(0);
    advance(4);
    unit.Abort();
    advance(12);
    expect(unit.Ready).toBe(true);
    expect(packChance(unit)).toBe(0);
    const copy = world.Clone();
    for (const fraction of [5 / 32, 0.5, 27 / 32, 1, 1])
    {
        advance(10);
        for (let tick = 0; tick < 10 / SIM_DT; ++tick) copy.Step(SIM_DT);
        expect(packChance(unit)).toBeCloseTo(full * fraction, 8);
        expect(packChance(copy.ships[0].Cmee)).toBeCloseTo(full * fraction, 8);
    }
    unit.SetSwitchedOff(true);
    expect(packChance(unit)).toBe(0);
    unit.SetSwitchedOff(false);
    hull.ApplyOrder({ kind: 'chaff' });
    unit.Abort();
    expect(packChance(unit)).toBe(full);
});

test('a seeker warning can prompt one scripted escape leg and EW while the captain saves the pack', () => {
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
  // This captain declines the pack. The decision stands while the warning continues.
  expect(orders.filter(o => o.kind === 'chaff')).toHaveLength(0);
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
    preparedSolution(ship);
    bridgeFixture(ship).tracks = [contact(17, { pos: { x: 3_000, y: 0 }, iff: KESTREL_IFF, lastIff: KESTREL_IFF })];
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

test('DUAL support, transfer and silence remain weighted choices after an alarm', () => {
  // Hold the contact error where correlated single-FOV capture gives moderate weight. Also retain a poorly located contact.
  const sample = (support: boolean, threat: boolean, error = 200) => {
    const counts = { keep: 0, change: 0, dark: 0 };
    for (let seed = 1; seed <= 400; seed++) {
      const { ship, captain } = fixture({ reaction_s: 0, seed });
      bridgeFixture(ship).tracks = [
        contact(17, { pos: { x: 10_000, y: 0 }, uncertainty: error, iff: KESTREL_IFF }),
        contact(18, { pos: { x: 3_000, y: 0 }, iff: { ...KESTREL_IFF, pennant: 'F12' } }),
      ];
      const encounter = createEncounter(1, [ship]);
      const round = placedRound(encounter, ship.id, { x: 1_000, y: 0 }, 5, { type: 'dual', trackNumber: 17, seekerOn: true });
      ship.PublishTelemetry(support ? [RoundReadout.Capture(round)] : []);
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
  // The lit footprint spans the approach, so test a genuinely poor bearing at this range.
  const blurred = sample(true, false, Math.hypot(2500, 2500));
  expect(blurred.change).toBeGreaterThan(blurred.keep);
  expect(blurred.keep).toBeLessThan(supported.keep);
  expect(supported.keep).toBeGreaterThan(unsupported.keep);
  expect(supported.keep).toBeGreaterThan(supported.change);
  expect(supported.change).toBeGreaterThan(0);
  expect(supported.dark).toBeGreaterThan(0);
  expect(threatened.dark).toBeGreaterThan(supported.dark);
  expect(threatened.keep).toBeGreaterThan(0);
});

test('another salvo at the same contact does not reset LOCK; a dark decision never queues a SARH launch', () => {
  let launched = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const { ship, captain } = fixture({ reaction_s: 0, seed });
    preparedSolution(ship);
    bridgeFixture(ship).tracks = [contact(17, { iff: KESTREL_IFF })];
    applyOrder(ship, { kind: 'fireControl', on: true });
    applyOrder(ship, { kind: 'lock', track: 17 });
    const encounter = createEncounter(1, [ship]);
    const round = placedRound(encounter, ship.id, { x: 1_000, y: 0 }, 5, { type: 'sarh', trackNumber: 17 });
    ship.PublishTelemetry([RoundReadout.Capture(round)]);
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

test('a damaged captain releases one CMEE pack for a sustained alarm', () => {
  const { ship } = fixture({ seed: 12 });
  const encounter = createEncounter(1, [ship]);
  ship.units.hull.structure.SetIntegrityFraction(40 / ship.units.hull.structure.spec.maxIntegrity);
  const initial = ship.Cmee.Packs;
  for (let i = 0; i < 180 / SIM_DT; i++) {
    ship.rwr.seeker = true;
    stepEncounter(encounter, SIM_DT);
    if (i === 0) expect(encounter.environment.objects).toHaveLength(0);
  }
  // A sustained warning must not drain the magazine after the post-release guard.
  expect(ship.Cmee.Packs).toBe(initial - 1);
  expect(encounter.environment.objects.map(object => object.kind)).toEqual(
    Array.from({ length: ship.blueprint.cmee.charges }, () => ['chaff', 'flare']).flat());
});

test('reacquiring illumination can restart the escape without firing through a previous flare', () =>
{
    const { ship } = fixture({ seed: 12 });
    const world = createEncounter(37, [ship]);
    const initial = ship.Cmee.Packs;
    const illuminate = (alarm: boolean, seconds: number) =>
    {
        for (let t = 0; t < seconds; ++t)
        {
            ship.rwr.launch = alarm;
            world.Step(1);
        }
    };
    illuminate(true, 20);
    expect(ship.Cmee.Packs).toBe(initial - 1);
    expect(ship.Cmee.Ready).toBe(true);
    illuminate(false, 105);
    expect(ship.ew.jammer).toBe(false);
    illuminate(true, 30);
    expect(ship.ew.jammer).toBe(true);
    expect(ship.Cmee.Packs).toBe(initial - 1);
    // The player's manual command is limited only by the hardware cycle.
    ship.ApplyOrder({ kind: 'chaff' });
    expect(ship.Cmee.Packs).toBe(initial - 2);
});

test('a continuation preserves the next pack decision without sharing the draw', () =>
{
    const { ship, captain } = fixture({ seed: 18 });
    const blueprint = { ...ship.blueprint, cmee: { ...ship.blueprint.cmee, flareLife_s: 12, chaffLife_s: 52 } };
    const vessel = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, blueprint }, captain);
    const world = createEncounter(41, [vessel]);
    const stock = vessel.Cmee.Packs;
    const alarm = (run: typeof world, active: boolean, seconds: number) =>
    {
        for (let t = 0; t < seconds; ++t)
        {
            run.ships[0].rwr.launch = active;
            run.Step(1);
        }
    };
    alarm(world, true, 20);
    expect(vessel.Cmee.Packs).toBe(stock - 1);
    const branch = world.Clone();
    for (const run of [world, branch])
    {
        alarm(run, false, 140);
        expect(packChance(run.ships[0].Cmee)).toBe(HUNTER_TUNING.packChance);
        alarm(run, true, 40);
        expect(run.ships[0].ew.jammer).toBe(true);
        expect(run.ships[0].Cmee.Packs).toBe(stock - 1);
    }
});

test('a friendly signed track moving quickly past a silent patrol leaves its orders intact', () => {
  const { ship, captain } = fixture();
  bridgeFixture(ship).tracks = [contact(1, { radial: -3,
    iff: { name: 'Northwest Picket', shipType: eShipType.Corvette, side: eSide.Red, prefix: eShipTypeCode.FS, pennant: 'F76' } })];
  expect(captain.orders(ship).map(o => o.kind).filter(kind => kind !== 'tubeLoad')).toEqual(['goTo']);
});

test('fixed navigation broadcasts are charted, not contacts, and provoke no SEARCH', () => {
  const duel = onWatchDuel();
  const magazine = duel.raider.Bay.Total;
  duel.playerHelm.push({ kind: 'transponder', on: false });
  for (let i = 0; i < 40 / SIM_DT; ++i) stepHunterDuel(duel);
  for (const ship of [duel.player, duel.raider]) {
    expect(shipView(ship, null, duel.encounter.tick * SIM_DT).tracks.some(track => track.broadcastRole === eBroadcastRole.Nav)).toBe(false);
  }
  expect(duel.raider.sensors.radar.on).toBe(false);
  expect(duel.raider.Bay.Total).toBe(magazine);
});

test('the captain spares known civilians and allies; the player may fire on anyone', () => {
  const { ship, captain } = fixture();
  bridgeFixture(ship).tracks = [
    contact(1, { reference: 11, broadcastRole: eBroadcastRole.Ship }),
    contact(2, { reference: 12, iff: { name: 'Relay Tender', shipType: eShipType.Corvette, side: eSide.Neutral, pennant: 'F31', prefix: eShipTypeCode.FS } }),
    contact(3, { reference: 13, iff: null, lastIff: { name: 'Northwest Picket', shipType: eShipType.Corvette, side: eSide.Red, pennant: 'F76', prefix: eShipTypeCode.FS } }),
  ];
  const orders = captain.orders(ship);
  expect(orders.some(o => o.kind === 'lock' || o.kind === 'launch')).toBe(false);
  expect(orders.some(o => o.kind === 'goTo')).toBe(true);
  const view = shipView(ship);
  // Vary affiliation with the same available bridge action in every row.
  const radar = { ...view.radar, fireControlOn: true, fireControlMode: eFireControlMode.Track, fireControlReady: true };
  for (const n of [1, 2, 3]) expect(weaponControls({ ...view, radar, lock: n }, { kind: 'track', number: n }).fireReason).toBe('');
  for (const n of [1, 2, 3]) applyOrder(ship, { kind: 'launch', track: n });
  expect(ship.Wcs.Launches).toEqual([1, 2, 3].map(track => ({ track, reference: 10 + track, tube: null })));
});

test('the captain fires an ARM at a hostile radar or jammer heard only on ESM, from the tube that holds it', () => {
  for (const emitter of [eEmitterKind.Radar, eEmitterKind.Jammer] as const) {
    const { ship, captain } = fixture({ reaction_s: 0 });
    setTube(ship, 3, { load: 'arm', loaded: 'arm', readyAt: 0 });
    const target = contact(9, { pos: null, sources: [eTrackSource.Esm], emitter, errCross: 0.2 * Math.PI / 180, iff: KESTREL_IFF });
    bridgeFixture(ship).tracks = [target];
    const orders: Order[] = [];
    for (let tick = 0; tick < 2 * HUNTER_TUNING.decide_s / SIM_DT; tick++) {
      // This fixture holds a continuously heard transmitter, not just its recognition memory.
      target.emitterSeen = { [emitter]: tick * SIM_DT };
      orders.push(...captain.orders(ship));
    }
    const launches = orders.filter(order => order.kind === 'launch');
    expect(launches).toEqual([{ kind: 'launch', track: 9, reference: target.reference, tube: 3 }]);
  }
});

test('a silent contact draws no ARM, and a SARH needs a range', () => {
  const { ship, captain } = fixture();
  setTube(ship, 3, { load: 'arm', loaded: 'arm', readyAt: 0 });
  bridgeFixture(ship).tracks = [contact(9, { pos: null, sources: [eTrackSource.Infrared], errCross: 0.2 * Math.PI / 180, iff: KESTREL_IFF })];
  expect(captain.orders(ship).some(order => order.kind === 'launch')).toBe(false);
});

test('out of contact the captain shares its tubes by the mix aboard; in contact it never unloads a torpedo', () => {
  const { ship, captain } = fixture();
  prepareBay(ship, ship.Bay.Tubes, { sarh: 2, arm: 6, cmd: 0 });
  // Aboard: 6 SARH (4 in the tubes) and 6 ARM: two tubes each.
  const orders = captain.orders(ship).filter(order => order.kind === 'tubeLoad');
  expect(orders).toEqual([{ kind: 'tubeLoad', tube: 2, type: 'arm' }, { kind: 'tubeLoad', tube: 3, type: 'arm' }]);

  const engaged = fixture();
  prepareBay(engaged.ship, engaged.ship.Bay.Tubes, { sarh: 2, arm: 6, cmd: 0 });
  bridgeFixture(engaged.ship).tracks = [contact(17, { key: -15, pos: { x: 30_000, y: 0 }, iff: KESTREL_IFF })];
  expect(engaged.captain.orders(engaged.ship).some(order => order.kind === 'tubeLoad')).toBe(false);
});

test('with fire control maintained, the roulette fires a lone shot with its seeker chance', () => {
  // A moderately uncertain track keeps both outcomes common enough to test the draw.
  let fired = 0;
  let chance = 0;
  let eligible = 0;
  const runs = 400;
  for (let seed = 1; seed <= runs; seed++) {
    const ship = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
    const captain = new AiCaptain([{ x: 0, y: 0 }], 0, seed, { reaction_s: 0 });
    ship.Bay.Issue({ sarh: 1 });
    const error = 300;
    preparedSolution(ship);
    bridgeFixture(ship).tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, uncertainty: error, iff: KESTREL_IFF })];
    chance = seekerChance('sarh', shipView(ship, null, 0).tracks[0], ship);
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

test('a prospective SARH lock cannot force a low-quality CMD shot', () =>
{
    const attempts = 128;
    const launches = (errCross: number) =>
    {
        let fired = 0;
        for (let seed = 1; seed <= attempts; seed++)
        {
            const { ship, captain } = fixture({ seed, reaction_s: 0 });
            prepareBay(ship, ship.Bay.Tubes.map((tube, i) => i ? tube : { load: 'cmd', loaded: 'cmd', readyAt: 0 }),
                { sarh: 6, cmd: 2, arm: 0 });
            bridgeFixture(ship).tracks = [contact(17, {
                key: -15, iff: KESTREL_IFF, errCross, uncertainty: Math.hypot(1, errCross), rangeHeld: true, rangePeriod: 10,
            })];
            // The beam can be ordered, but there have been no illumination returns yet.
            const orders = decisions(captain, ship, 2, true);
            for (const order of orders) if (order.kind === 'launch')
            {
                expect(order.tube).toBe(0);
                fired++;
            }
        }
        return fired;
    };
    const broad = launches(50), precise = launches(1);
    expect(broad).toBeGreaterThan(0);
    expect(broad).toBeLessThan(attempts / 3);
    expect(precise).toBeGreaterThan(2 * attempts / 3);
});

test('a crew needs time for a fire solution: the first salvo comes after a scattered delay, not at once', () => {
  const first: number[] = [];
  const runs = 400;
  for (let seed = 1; seed <= runs; seed++) {
    const { ship, captain } = fixture({ seed });
    preparedSolution(ship);
    bridgeFixture(ship).tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, iff: KESTREL_IFF, lastIff: KESTREL_IFF })];
    // The weapons work on their own: the helm going out to the target is not what fires.
    for (let decision = 0; decision < 12 * HUNTER_TUNING.reaction_s / HUNTER_TUNING.decide_s; decision++) {
      // This tests crew delay, not the falling value of a stale, never-updated contact.
      const track = ship.sensors.contacts.Records[0];
      const now = decision * HUNTER_TUNING.decide_s;
      setFixtureEstimate(track, { publishedAt: now, lastRange: now, lastUpdate: now });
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
    // Hold weapons on cooldown while testing the helm independently.
    vi.spyOn(ship, 'Wcs', 'get').mockReturnValue(Object.freeze({ ...ship.Wcs, LastLaunch: 0 }));
    bridgeFixture(ship).tracks = [contact(17, { key: -15, pos: { x: 3_000, y: 0 }, iff: KESTREL_IFF })];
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
  ship.transponder.Switch(true);
  decisions(captain, ship, 1, true);
  expect(ship.transponder.On).toBe(true);
  // An unidentified contact appears: off it goes.
  bridgeFixture(ship).tracks = [contact(5, { pos: { x: 8_000, y: 0 } })];
  decisions(captain, ship, 1, true);
  expect(ship.transponder.On).toBe(false);
});

test('a captain lights an unidentified contact in fire-control range with its LOCK, sooner or later', () => {
  let locked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const { ship, captain } = fixture({ seed });
    bridgeFixture(ship).tracks = [contact(5, { pos: { x: 5_000, y: 0 } })];
    if (decisions(captain, ship, 2 * HUNTER_TUNING.probe_s / HUNTER_TUNING.decide_s, true).some(order => order.kind === 'lock' && order.track === 5)) locked++;
  }
  // Within two mean probe times: about 1 - e^-2 = 86 % of the captains.
  expect(locked).toBeGreaterThan(28);
  expect(locked).toBeLessThan(40);
});

test('willingness to engage uses the observer’s estimates and distinguishes an attack from a flag', () => {
  const { ship } = fixture();
  bridgeFixture(ship).tracks = [contact(1, {})];
  const hold = shipView(ship).tracks[0];
  const chance = (identity: eStandardIdentity, idSide?: eSide, hostileAction = false) => {
    const track = { ...hold, identity, idSide, hostileAction };
    return engagementChance(track, new ContactAffiliation(track, eSide.Red), false);
  };
  expect(chance(eStandardIdentity.Friend, eSide.Red, true)).toBe(0);
  const ordered = [
    chance(eStandardIdentity.AssumedFriend, eSide.Red),
    chance(eStandardIdentity.Neutral, eSide.Neutral),
    chance(eStandardIdentity.Unknown),
    chance(eStandardIdentity.Suspect, eSide.Blue),
    chance(eStandardIdentity.Hostile, eSide.Blue),
  ];
  expect(ordered[0]).toBeGreaterThan(0);
  for (let i = 1; i < ordered.length; i++) expect(ordered[i]).toBeGreaterThan(ordered[i - 1]);
  expect(ordered.at(-1)).toBeGreaterThan(0.98);
  expect(ordered.at(-1)).toBeLessThan(1);
  for (const identity of Object.values(eStandardIdentity)) {
    if (identity !== eStandardIdentity.Friend) expect(chance(identity, undefined, true)).toBe(ordered.at(-1));
  }
  const cloud = { ...hold, inert: true, category: eCategory.Decoy };
  expect(engagementChance(cloud, new ContactAffiliation(cloud, eSide.Red), false)).toBe(0);
});

test('DRFM weighs the observed source once per sustained lock and revises the decision with IFF', () =>
{
    const { ship, patrol } = fixture();
    const picture = bridgeFixture(ship);
    const source = (identity: eStandardIdentity, idSide?: eSide) =>
        contact(5, { reference: 31, identity, idSide, sideSure: identity === eStandardIdentity.Hostile });
    ship.rwr.lock = true;
    ship.rwr.lockBearings = [0];
    ship.rwr.lockReferences = [31];
    const counts = [0, 0, 0, 0];
    for (let seed = 1; seed <= 256; seed++)
    {
        const captain = new AiCaptain(patrol, 0, seed);
        const responds = () => captain.orders(ship, HUNTER_TUNING.decide_s).some(order => order.kind === 'drfm');
        const trial = [
            source(eStandardIdentity.Friend, eSide.Red),
            source(eStandardIdentity.Unknown),
            source(eStandardIdentity.Suspect, eSide.Blue),
            source(eStandardIdentity.Hostile, eSide.Blue),
        ].map((track, index) =>
        {
            picture.tracks = [track];
            const answer = responds();
            if (answer) counts[index]++;
            if (index === 1) for (let i = 0; i < 5; i++) expect(responds()).toBe(answer);
            return answer;
        });
        for (let i = 1; i < trial.length; i++) if (trial[i - 1]) expect(trial[i]).toBe(true);
        picture.tracks = [source(eStandardIdentity.Friend, eSide.Red)];
        expect(responds()).toBe(false);
    }
    expect(counts[0]).toBe(0);
    expect(counts[1]).toBeGreaterThan(0);
    expect(counts[1]).toBeLessThan(64);
    expect(counts[2]).toBeGreaterThan(100);
    expect(counts[2]).toBeLessThan(230);
    expect(counts[3]).toBeGreaterThan(235);
});

test('friendly ICW permits self-protection without overriding another warning', () =>
{
    const { ship, patrol } = fixture();
    bridgeFixture(ship).tracks = [
        contact(5, { reference: 31, identity: eStandardIdentity.Friend, idSide: eSide.Red }),
        contact(6, { reference: 35, identity: eStandardIdentity.Hostile, idSide: eSide.Blue, sideSure: true }),
    ];
    ship.rwr.launch = true;
    ship.rwr.launchBearings = [0];
    let friendly = 0;
    let enemy = 0;
    let unattributedAttack = 0;
    for (let seed = 1; seed <= 128; seed++)
    {
        const captain = new AiCaptain(patrol, 0, seed);
        const responds = () => captain.orders(ship, HUNTER_TUNING.decide_s).some(order => order.kind === 'drfm');
        ship.rwr.lock = false;
        ship.rwr.lockBearings = [];
        ship.rwr.lockReferences = [];
        ship.rwr.launchReferences = [];
        if (responds()) unattributedAttack++;
        ship.rwr.launchReferences = [31];
        const selfProtection = responds();
        if (selfProtection) friendly++;
        ship.rwr.lock = true;
        ship.rwr.lockBearings = [Math.PI / 2];
        expect(responds()).toBe(selfProtection);
        ship.rwr.lockReferences = [35];
        if (responds()) enemy++;
    }
    expect(friendly).toBe(unattributedAttack);
    expect(unattributedAttack).toBeGreaterThan(95);
    expect(enemy).toBeGreaterThan(115);
});

test('an unchanged suspicion divides captains, a firmer identification wins more of them and IFF stands them down', () => {
  const { ship, patrol } = fixture();
  const tracks = bridgeFixture(ship);
  const trial = (seed: number) => new AiCaptain(patrol, 0, seed);
  const suspect = contact(5, { reference: 31, identity: eStandardIdentity.Suspect, idSide: eSide.Blue, sideSure: false });
  let early = 0;
  let firm = 0;
  for (let seed = 1; seed <= 128; seed++) {
    const captain = trial(seed);
    tracks.tracks = [suspect];
    const report = () => {
      captain.orders(ship, HUNTER_TUNING.decide_s);
      return captain.takeReports().filter(report => report.kind === 'contact' || report.kind === 'lost').map(r => r.kind);
    };
    const willing = report().includes('contact');
    if (willing) early++;
    for (let i = 0; i < 8; i++) expect(report()).toEqual([]);
    tracks.tracks = [{ ...suspect, identity: eStandardIdentity.Hostile, sideSure: true }];
    const identified = report();
    if (willing) expect(identified).toEqual([]);
    const engaged = willing || identified.includes('contact');
    if (engaged) firm++;
    tracks.tracks = [{ ...suspect, identity: eStandardIdentity.Friend, idSide: eSide.Red, sideSure: true }];
    ship.rwr.launchReferences = [suspect.reference];
    expect(report()).toEqual(engaged ? ['lost'] : []);
    ship.rwr.launchReferences = [];
  }
  expect(early).toBeGreaterThan(32);
  expect(early).toBeLessThan(96);
  expect(firm).toBeGreaterThan(122);
});

test('an identified public design with an unknown operator still merits a closer look', () => {
  const { ship, captain } = fixture();
  bridgeFixture(ship).tracks = [contact(6, { classSure: true, designSure: true, category: eCategory.Vessel,
    identity: eStandardIdentity.Unknown, pos: { x: 4_000, y: 0 } })];
  const orders = decisions(captain, ship, 200, true);
  expect(orders.some(o => o.kind === 'lock' && o.track === 6)).toBe(true);
  expect(orders.some(o => o.kind === 'launch')).toBe(false);
});

test('a captain evades and deploys countermeasures on radar-detected inbound ordnance without RWR', () => {
  const { ship, captain } = fixture({ reaction_s: 0, seed: 12 });
  const distant = {
    reference: 91, number: 9, rangeHeld: true, measuredAt: 0, validUntil: 20,
    centre: { x: 4_000, y: 0 }, range: 4_000, bearing: 0, uncertainty: 10, radial: -4,
    category: eCategory.Ordnance, identity: eStandardIdentity.Unknown,
    closure: eClosureSource.Doppler, reason: eDefenceReason.Inbound,
  };
  const defence = vi.spyOn(ship.Cms, 'Defence', 'get').mockReturnValue([distant]);
  // Beyond CmsTuning.InboundAlert_km, do not waste decoys early.
  let orders = decisions(captain, ship, 2, true);
  expect(orders.some(o => o.kind === 'chaff')).toBe(false);
  expect(ship.ew.jammer).toBe(false);

  // Inside that range with zero RWR warning (silent CMD or passive ARM): evade, drop chaff/flare and jam, no blind DRFM.
  defence.mockReturnValue([{ ...distant, centre: { x: 800, y: 0 }, range: 800 }]);
  orders = decisions(captain, ship, 2, true);
  expect(orders.filter(o => o.kind === 'chaff')).toHaveLength(1);
  expect(orders.some(o => o.kind === 'drfm')).toBe(false);
  expect(ship.ew.jammer).toBe(true);
  expect(captain.engaged).toBe(true);
});

test('a standalone captain without a patrol route jinks perpendicular to an inbound threat', () => {
  const { ship } = fixture({ reaction_s: 0 });
  const captain = new AiCaptain([], 0, 6);
  vi.spyOn(ship.Cms, 'Defence', 'get').mockReturnValue([{
    reference: 92, number: 10, rangeHeld: true, measuredAt: 0, validUntil: 20,
    centre: { x: 600, y: 0 }, range: 600, bearing: 0, uncertainty: 5, radial: -5,
    category: eCategory.Ordnance, identity: eStandardIdentity.Unknown,
    closure: eClosureSource.Doppler, reason: eDefenceReason.Inbound,
  }]);
  const orders = decisions(captain, ship, 1, true);
  const move = orders.find((o): o is Extract<Order, { kind: 'goTo' }> => o.kind === 'goTo');
  expect(move).toBeDefined();
  expect(Math.abs(move!.point.x - ship.helm.s.pos.x)).toBeLessThan(1e-6);
  expect(Math.abs(move!.point.y - ship.helm.s.pos.y)).toBeCloseTo(HUNTER_TUNING.leg_km, 4);
});
