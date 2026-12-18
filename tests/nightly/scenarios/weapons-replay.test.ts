import { duel, raiderTrack, hullAfter, hullAfterBurst, lockAndRefine, SURE_PDS, placedRound } from '../../fixtures/weapons';
import { SECTION_OF_SIDE } from '../../../src/sim/ship/damage';
import type { eHitSide } from '../../../src/sim/ship/enums';
import { eReport } from '../../../src/game/enums';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { recordBlast, stepEncounter } from '../../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { createSpaceShip, type Order, pdsAmmo, stockPds } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { hullRcs } from '../../../src/sim/sensors/classifier';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';
import { SHIPS, TRADER_BLUEPRINT } from '../../../src/sim/blueprints';
import { irPickupRange, TORPEDOES } from '../../../src/sim/weapons/torpedoBlueprints';
import { combatFeedback } from '../../../src/game/combatFeedback';
import { eSide } from '../../../src/sim/ship/enums';
import { eTrackStatus, eObjectKind, eTrackSource } from '../../../src/sim/sensors/enums';

test('SALVO shows the next occupied tube reloading for 600 game seconds, including when others are ready', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const view = () => shipView(player, null, encounter.tick * SIM_DT).weapons;
  expect(view()).toMatchObject({ tubesReady: 4, nextTubeReadyIn: 0, tubeReadyIn: [0, 0, 0, 0] });
  const track = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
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

test('a SARH torpedo rides our LOCK: the target hears the LOCK turn to illumination (LAUNCH), never a seeker, and is hit', () => {
  const run = duel();
  const { player, raider, encounter, step, order } = run;
  stockPds(raider, 0);
  const number = lockAndRefine(run);
  const sarh = player.weapons.stores.sarh;
  order({ kind: 'launch', track: number });
  step(1);
  expect(encounter.torpedoes).toMatchObject([{ type: 'sarh' }]);
  expect(player.weapons.stores.sarh).toBe(sarh - 1);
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
  expect(raider.weapons.hull).toBeCloseTo(hullAfter(raider, TORPEDOES.sarh.warhead.damage), 6);
  expect(encounter.torpedoes).toHaveLength(0);
  const ownShot = combatFeedback(encounter, player.id).filter((event) => event.weapon === 1);
  expect(ownShot.map((event) => event.kind)).toEqual(['launch', 'hit']);
  expect(ownShot[0].text).toContain('T' + String(number).padStart(2, '0'));
  const received = combatFeedback(encounter, raider.id);
  expect(received.filter((event) => event.kind === 'lock-warning')).toHaveLength(1);
  expect(received.filter((event) => event.kind === 'launch-warning')).toHaveLength(1);
  expect(received.filter((event) => event.kind === 'seeker-warning')).toHaveLength(0);
  // The log names the quadrant the burst came from; that quadrant's section took it.
  const side = /^HIT (BOW|PORT|STARBOARD|STERN),/.exec(received.find((event) => event.kind === 'damage')?.text ?? '')?.[1];
  expect(side).toBeDefined();
  expect(SECTION_OF_SIDE[side!.toLowerCase() as eHitSide]).toBe(raider.lastHit!.section);
  expect(received.find((event) => event.kind === 'damage')?.text).toContain(`${Math.round(hullAfter(raider, TORPEDOES.sarh.warhead.damage))}%`);
  expect(received.every((event) => event.weapon === undefined)).toBe(true);
  // Enough SARH hits sink the corvette: hit points are its full-load mass.
  const hits = Math.ceil(raider.units.hull.structure.spec.maxIntegrity / TORPEDOES.sarh.warhead.damage);
  for (let shot = 1; shot < hits && !raider.weapons.destroyed; shot++) {
    order({ kind: 'launch', track: number });
    step(1);
    for (let s = 0; s < 1_500 && encounter.torpedoes.length > 0; s++) step(1);
    // The next tube may still be loading.
    step(WEAPON_TUNING.tubes.reload_s);
  }
  expect(raider.weapons.destroyed).toBe(true);
});

test('with the LOCK released a SARH torpedo opens its own radar: the target hears the seeker', () => {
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
    // Every loader to ARM: the SARH tubes unload and reload (WEAPON_TUNING.tubes.reload_s).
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
    let radiators = 0;
    let seekerSeen = false;
    for (let s = 0; s < 4_000 && encounter.torpedoes.length > 0; s++) {
      step(1);
      const round = encounter.torpedoes.find((torpedo) => torpedo.homing === raider.id);
      if (round && !homed) {
        // Capture both sides of the assertion on the same tick. The final snapshot may be a wreck.
        homedFrom = Math.hypot(round.pos.x - raider.helm.s.pos.x, round.pos.y - raider.helm.s.pos.y);
        radiators = encounter.snapshot.find(signature => signature.id === raider.id)!.ir;
      }
      homed ||= round !== undefined;
      seekerSeen ||= raider.rwr.seeker;
    }
    expect(seekerSeen).toBe(false);
    if (transmitting) expect(homed).toBe(true);
    // A coasting ship shows no plume: the infrared fallback sees only its radiators' hotel load,
    // and only inside that heat's pickup range (a pass farther off never finds it).
    if (!transmitting && homed) expect(homedFrom).toBeLessThanOrEqual(irPickupRange('arm', radiators) + 1);
    if (transmitting) expect(raider.weapons.hull).toBeCloseTo(hullAfterBurst(raider, TORPEDOES.arm.warhead.damage), 6);
  }
});

test('an ARM fired at a bearing-only ESM contact flies on its own seeker to the transmitter on its line', () => {
  const { player, raider, encounter, step, order } = duel(6_000);
  stockPds(raider, 0);
  // A neutral 1,100 km from the raider, 10° off the line to it.
  const traderFlight = createDefaultFlight(TRADER_BLUEPRINT);
  traderFlight.s = { ...traderFlight.s, pos: { x: 5_800, y: 2_100 } };
  const trader = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31, blueprint: TRADER_BLUEPRINT }, traderFlight, { orders: () => [] });
  encounter.ships.push(trader);
  raider.sensors.radar.on = true;
  for (let tube = 0; tube < 4; tube++) order({ kind: 'tubeLoad', tube, type: 'arm' });
  step(WEAPON_TUNING.tubes.reload_s + 1);
  // Our radar stays off: the raider is a bearing heard by ESM, with no range.
  const heard = player.sensors.contacts.Records.find((t) => t.key === raider.id && t.status === eTrackStatus.Confirmed);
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

test('ARM with a finite RF threshold completes a 15000 km shot from a passive observed bearing', () => {
  const { player, raider, encounter, step, order } = duel(15_000);
  stockPds(raider, 0);
  raider.sensors.radar.on = true;
  order({ kind: 'tubeLoad', tube: 0, type: 'arm' });
  step(WEAPON_TUNING.tubes.reload_s + 1);
  expect(player.sensors.radar.on).toBe(false);
  // Select only the public solution. Truth is used below solely to score physical acquisition/damage.
  const heard = player.sensors.contacts.Records.find(track => track.status === eTrackStatus.Confirmed
    && track.sources.includes(eTrackSource.Esm));
  expect(heard).toBeDefined();
  order({ kind: 'launch', track: heard!.number });
  step(1);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(encounter.torpedoes[0]).toMatchObject({ type: 'arm', mode: 'antiRadiation', homing: raider.id });
  let rfHeld = false;
  for (let second = 0; second < 6000 && encounter.torpedoes.length > 0; second++) {
    step(1);
    rfHeld ||= encounter.torpedoes.some(round => round.mode === 'antiRadiation' && round.homing === raider.id);
  }
  expect(rfHeld).toBe(true);
  expect(encounter.torpedoes).toHaveLength(0);
  expect(raider.weapons.hull).toBeLessThan(WEAPON_TUNING.hull.points);
});

test('a silent launch at 45000 km follows a slow emitter despite shared transverse motion', () =>
{
    const { player, raider, encounter, order } = duel(45_000, SHIPS.swift, SHIPS.burevestnik);
    stockPds(raider, 0);
    raider.sensors.radar.on = true;
    player.helm.s = { ...player.helm.s, pos: { x: 0, y: 0 }, vel: { x: 0, y: 4 } };
    raider.helm.s = { ...raider.helm.s, pos: { x: 45_000, y: 0 }, vel: { x: 0, y: 4.5 } };
    for (let i = 0; i < 120; i++) stepEncounter(encounter, 1);
    const heard = player.sensors.contacts.Records.find(track => track.status === eTrackStatus.Confirmed
        && track.sources.includes(eTrackSource.Esm));
    expect(heard?.pos).toBeNull();
    order({ kind: 'launch', track: heard!.number, tube: 1 });
    stepEncounter(encounter, 1);
    expect(encounter.torpedoes).toMatchObject([{ type: 'arm', launchVelocity: { x: 0, y: 4 } }]);
    // The launch frame is fixed even if the ship subsequently manoeuvres.
    order({ kind: 'goTo', point: { x: -100_000, y: -20_000 } });
    for (let s = 0; s < 12_000 && encounter.torpedoes.length; s++) stepEncounter(encounter, 1);
    expect(player.sensors.radar.on || player.sensors.radar.fireControlOn).toBe(false);
    expect(raider.weapons.hull).toBeLessThan(WEAPON_TUNING.hull.points);
});

test('automatic point defence intercepts the incoming torpedo, spends ammunition and preserves the hull', () => {
  const { player, raider, encounter, step, order } = duel(3_000, SURE_PDS);
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const track = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  order({ kind: 'launch', track });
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

test('a chaff cloud in the seeker basket, stronger than the ship, takes the torpedo', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const track = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  order({ kind: 'launch', track });
  step(1);
  const near = () => Math.hypot(encounter.torpedoes[0].pos.x - raider.helm.s.pos.x, encounter.torpedoes[0].pos.y - raider.helm.s.pos.y);
  for (let s = 0; s < 1_500 && near() > TORPEDOES.sarh.midcourse!.handover_km + 300; s++) step(1);
  (raider.controller as unknown as { orders: () => Order[] }).orders = () => [{ kind: 'chaff' }];
  step(SIM_DT);
  (raider.controller as unknown as { orders: () => Order[] }).orders = () => [];
  // A kit's bloom is drawn per kit; this one blooms stronger than the ship at any aspect (m²).
  const strong = 2 * hullRcs(raider.blueprint);
  for (const object of encounter.environment.objects) if (object.kind === eObjectKind.Chaff) object.rcs = object.initial = strong;
  // The seeker opens at handover and searches: it takes what it finds first (seeker.ts reaches).
  for (let s = 0; s < 1_500 && !encounter.torpedoes.some((t) => t.seekerOn && t.homing !== null); s++) step(1);
  const torpedo = encounter.torpedoes.find((t) => t.seekerOn);
  const chaff = encounter.environment.objects.filter((o) => o.kind === eObjectKind.Chaff).map((o) => o.id);
  expect(chaff).toContain(torpedo?.homing);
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
  expect(combatFeedback(encounter, player.id).filter((event) => event.kind !== 'contact').map((event) => event.report)).toEqual([eReport.SafedLost]);
});

test('a round that keeps its fix is never timed out, however long it flies', () => {
  const { player, encounter, step } = duel();
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 1_000, true);
  round.launched -= 10 * TORPEDOES.sarh.life_s;
  for (let s = 0; s < 2 * WEAPON_TUNING.guidance.lostLifetime_s; s += 60) {
    round.aim.time = encounter.tick * SIM_DT;
    step(60);
  }
  expect(encounter.torpedoes).toContain(round);
});

test('battle damage assessment: a hit is HIT, silence and cold since make it MIA, a reactor flash makes it KIA', () => {
  const run = duel();
  const { player, raider, encounter, step, order } = run;
  stockPds(raider, 0);
  // Silent: an open transponder's replies to our IFF would be transmissions, signs of life.
  raider.transponder.Switch(false);
  const number = lockAndRefine(run);
  order({ kind: 'launch', track: number });
  for (let s = 0; s < 1_500 && raider.weapons.hull === WEAPON_TUNING.hull.points; s++) step(1);
  const track = () => player.sensors.contacts.Records.find((t) => t.number === number)!;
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
  raider.units.flight.mainEngine.Destroy();
  raider.reactorLost = true;
  recordBlast(encounter, raider, encounter.tick * SIM_DT);
  expect(track().assessment).toBe('KIA');
  expect(combatFeedback(encounter, player.id).at(-1)?.text).toMatch(/^SPLASH T\d{2}, BRG \d{3}$/);
});
