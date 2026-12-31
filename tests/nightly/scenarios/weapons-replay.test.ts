import '../../fixtures/coldShips';
import { duel, raiderTrack, hullAfter, hullAfterBurst, lockAndRefine, SURE_PDS, placedRound, resumeRound } from '../../fixtures/weapons';
import { SECTION_OF_SIDE } from '../../../src/sim/ship/damage';
import type { eHitSide } from '../../../src/sim/ship/enums';
import { eReport } from '../../../src/game/enums';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { encounterTime, recordBlast, stepEncounter } from '../../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { createSpaceShip, type Order } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { Signature } from '../../../src/sim/sensors/signals/Signature';
import { DefencePattern } from '../../../src/sim/encounter/DefencePattern';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';
import { eFixSource, eGuidanceState, eRoundEnd } from '../../../src/sim/weapons/enums';
import { SHIPS, TRADER_BLUEPRINT } from '../../../src/sim/blueprints';
import { fragmentDamage } from '../../../src/sim/weapons/physics/fragmentation';
import { acquisitionRcs_m2, activeReach_km, irPickupRange } from '../../../src/sim/weapons/physics/seekerSignals';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { combatFeedback } from '../../../src/game/combatFeedback';
import { eSide } from '../../../src/sim/ship/enums';
import { eEmitterKind, eTrackStatus, eObjectKind, eTrackSource, eDefenceReason } from '../../../src/sim/sensors/enums';

// The synthetic four-tube duel issues pure SARH by default. Fit the backup explicitly.
function dualDuel()
{
    const run = duel();
    run.player.Bay.Issue({ dual: run.player.Bay.Aboard('sarh') });
    return run;
}

test('SALVO shows the next occupied tube reloading for 600 game seconds, including when others are ready', () => {
  const run = duel();
  const { player, encounter, step, order } = run;
  const track = lockAndRefine(run);
  const view = () => shipView(player, null, encounterTime(encounter)).weapons;
  expect(view()).toMatchObject({ tubesReady: 4, nextTubeReadyIn: 0, tubeReadyIn: [0, 0, 0, 0] });
  order({ kind: 'launch', track });
  step(SIM_DT);
  expect(view()).toMatchObject({ tubesReady: 3, nextTubeReadyIn: 600, tubeReadyIn: [600, 0, 0, 0] });
  step(60 - SIM_DT);
  for (let i = 0; i < 4; i++) order({ kind: 'launch', track });
  step(SIM_DT);
  expect(view()).toMatchObject({ tubesReady: 0, tubeQueued: [false, false, true, true] });
  expect(view().nextTubeReadyIn).toBeCloseTo(540);
  expect(view().tubeReadyIn.map(Math.round)).toEqual([540, 600, 0, 0]);
  step(60);
  expect(view().tubesReady).toBe(0);
  expect(view().tubeQueued).toEqual([false, false, false, true]);
  expect(view().tubeReadyIn.map(Math.round)).toEqual([480, 540, 600, 0]);
  step(60);
  expect(view().tubeReadyIn.map(Math.round)).toEqual([420, 480, 540, 600]);
  expect(player.Wcs.TotalLaunches).toBe(4);
  step(420);
  expect(view().tubesReady).toBe(1);
  expect(view().nextTubeReadyIn).toBeCloseTo(60);
  expect(view().tubeReadyIn.map(Math.round)).toEqual([0, 60, 120, 180]);
  step(180);
  expect(view()).toMatchObject({ tubesReady: 4, nextTubeReadyIn: 0 });
});

test('a DUAL torpedo rides our LOCK: the target hears the LOCK turn to illumination (LAUNCH), never a seeker, and is hit', () => {
  const run = dualDuel();
  const { player, raider, encounter, step, order } = run;
  raider.Pds.Issue(0);
  const number = lockAndRefine(run);
  const dual = player.Bay.Stores.dual;
  order({ kind: 'launch', track: number });
  step(1);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(encounter.torpedoes[0].type).toBe('dual');
  const launched = encounter.torpedoes[0];
  expect(player.Bay.Stores.dual).toBe(dual - 1);
  let seekerSeen = false;
  let launchSeen = false;
  let illuminated = false;
  let modes = new Set<string | null>();
  for (let s = 0; s < 1_500 && raider.Hull === WEAPON_TUNING.hull.points; s++) {
    step(1);
    seekerSeen ||= raider.rwr.seeker;
    launchSeen ||= raider.rwr.launch;
    illuminated ||= shipView(player, null, encounterTime(encounter), encounter.environment).radar.illuminating;
    for (const torpedo of encounter.torpedoes) modes.add(torpedo.mode);
  }
  expect(modes).toContain('semiActive');
  expect(modes).not.toContain('active');
  expect(seekerSeen).toBe(false);
  // Ship illumination (ILLUM) is audible as LAUNCH before the final burn.
  expect(launchSeen).toBe(true);
  expect(illuminated).toBe(true);
  // The target coasts. A proximity hit in the 5 km core uses their relative speed.
  const speed = Math.hypot(launched.vel.x - raider.helm.s.vel.x, launched.vel.y - raider.helm.s.vel.y);
  const points = fragmentDamage(TORPEDOES.dual, 0, speed);
  expect(raider.Hull).toBeCloseTo(hullAfter(raider, points), 6);
  expect(encounter.torpedoes).toHaveLength(0);
  const ownShot = combatFeedback(encounter, player.id).filter((event) => event.weapon === 1);
  expect(ownShot.map((event) => event.kind)).toEqual(['launch', 'hit']);
  expect(ownShot[0].text).toContain('T' + String(number).padStart(2, '0'));
  const received = combatFeedback(encounter, raider.id);
  // The hit ends ICW. The transmitter remains on the selected track in STT.
  expect(received.filter(event => event.kind === 'lock-warning' || event.kind === 'launch-warning')
    .map(event => event.kind)).toEqual(['lock-warning', 'launch-warning', 'lock-warning']);
  expect(received.filter((event) => event.kind === 'seeker-warning')).toHaveLength(0);
  // The log names the quadrant the burst came from; that quadrant's section took it.
  const side = /^HIT (BOW|PORT|STARBOARD|STERN),/.exec(received.find((event) => event.kind === 'damage')?.text ?? '')?.[1];
  expect(side).toBeDefined();
  expect(SECTION_OF_SIDE[side!.toLowerCase() as eHitSide]).toBe(raider.lastHit!.section);
  expect(received.find((event) => event.kind === 'damage')?.text).toContain(`${Math.round(hullAfter(raider, points))}%`);
  expect(received.every((event) => event.weapon === undefined)).toBe(true);
  // Enough DUAL hits sink the corvette: hit points are its full-load mass.
  const hits = Math.ceil(raider.units.hull.structure.spec.maxIntegrity / points);
  for (let shot = 1; shot < hits && !raider.Destroyed; shot++) {
    order({ kind: 'launch', track: number });
    step(1);
    for (let s = 0; s < 1_500 && encounter.torpedoes.length > 0; s++) step(1);
    // The next tube may still be loading.
    step(WEAPON_TUNING.tubes.reload_s);
  }
  expect(raider.Destroyed).toBe(true);
});

test('with the LOCK released a DUAL torpedo opens its own radar: the target hears the seeker', () => {
  const run = dualDuel();
  const { raider, encounter, step, order } = run;
  raider.Pds.Issue(0);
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
  expect(raider.Hull).toBeLessThan(WEAPON_TUNING.hull.points);
  expect(combatFeedback(encounter, raider.id).filter((event) => event.kind === 'seeker-warning')).toHaveLength(1);
});

test('an anti-radiation torpedo homes in silence on a transmitting radar; on a silent one its infrared fallback sees only radiators, close', () => {
  for (const transmitting of [true, false]) {
    const run = duel();
    const { player, raider, encounter, step, order } = run;
    raider.Pds.Issue(0);
    // Every loader to ARM: the DUAL tubes unload and reload (WEAPON_TUNING.tubes.reload_s).
    for (let tube = 0; tube < 4; tube++) order({ kind: 'tubeLoad', tube, type: 'arm' });
    step(WEAPON_TUNING.tubes.reload_s + 1);
    expect(player.Bay.Tubes.map((tube) => tube.loaded)).toEqual(['arm', 'arm', 'arm', 'arm']);
    order({ kind: 'radar', on: true });
    step(4 * SensorTuning.radar.scan_s);
    // Both launches have a real radio cue. In the second run its source falls silent before release.
    raider.sensors.radar.on = true;
    step(SensorTuning.esm.update_s);
    const row = player.PublishPicture(encounterTime(encounter)).Resolve(raiderTrack(player, raider))!;
    expect(row.activeEmitters).toContain(eEmitterKind.Radar);
    raider.sensors.radar.on = transmitting;
    order({ kind: 'radar', on: false });
    order({ kind: 'launch', track: raiderTrack(player, raider) });
    step(1);
    // A silent target gives the anti-radiation receiver nothing: the seeker drops to infrared.
    expect(encounter.torpedoes).toMatchObject([{ type: 'arm', mode: transmitting ? 'antiRadiation' : 'infrared' }]);
    let homed = false;
    const launched = encounter.torpedoes[0];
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
    if (!transmitting && homed) expect(homedFrom).toBeLessThanOrEqual(irPickupRange(TORPEDOES.arm.seeker.infrared, radiators) + 1);
    if (transmitting) {
      const speed = Math.hypot(launched.vel.x - raider.helm.s.vel.x, launched.vel.y - raider.helm.s.vel.y);
      expect(raider.Hull).toBeCloseTo(hullAfterBurst(raider, fragmentDamage(TORPEDOES.arm, 0, speed)), 6);
    }
  }
});

test('an ARM fired at a bearing-only ESM contact flies on its own seeker to the transmitter on its line', () => {
  const { player, raider, encounter, step, order } = duel(6_000);
  raider.Pds.Issue(0);
  // A neutral 1,100 km from the raider, 10° off the line to it.
  const traderFlight = createDefaultFlight(TRADER_BLUEPRINT);
  traderFlight.s = { ...traderFlight.s, pos: { x: 5_800, y: 2_100 } };
  const trader = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31, blueprint: TRADER_BLUEPRINT }, traderFlight, { orders: () => [] });
  encounter.Join(trader);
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
  expect(raider.Hull).toBeLessThan(WEAPON_TUNING.hull.points);
  expect(trader.Hull).toBe(WEAPON_TUNING.hull.points);
});

test('ARM with a finite RF threshold completes a 15000 km shot from a passive observed bearing', () => {
  const { player, raider, encounter, step, order } = duel(15_000);
  raider.Pds.Issue(0);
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
  expect(raider.Hull).toBeLessThan(WEAPON_TUNING.hull.points);
});

test('a silent launch at 45000 km follows a slow emitter despite shared transverse motion', () =>
{
    const { player, raider, encounter, order } = duel(45_000, SHIPS.swift, SHIPS.burevestnik);
    raider.Pds.Issue(0);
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
    const round = encounter.torpedoes[0];
    expect(round.aim.bearing).toBeDefined();
    expect(round.aim).not.toHaveProperty('pos');
    // The launch frame is fixed even if the ship subsequently manoeuvres.
    order({ kind: 'goTo', point: { x: -100_000, y: -20_000 } });
    for (let s = 0; s < 12_000 && encounter.torpedoes.length; s++) stepEncounter(encounter, 1);
    // 45,000 km at 3.75 km/s already takes 12,000 s before accounting for boost.
    // A bearing alone cannot release a final sprint. Allow up to one powered start.
    if (encounter.torpedoes.includes(round))
    {
        expect(round.homing).toBe(raider.id);
        expect(round.aim).not.toHaveProperty('pos');
        const { motor } = TORPEDOES.arm;
        const start = Math.ceil(motor.cruise_kms / motor.accel_kms2);
        for (let s = 0; s < start && encounter.torpedoes.includes(round); s++) stepEncounter(encounter, 1);
    }
    expect(round.Outcome?.kind).toBe('burst');
    expect(player.sensors.radar.on || player.sensors.radar.fireControlOn).toBe(false);
    expect(raider.Hull).toBeLessThan(WEAPON_TUNING.hull.points);
});

test('automatic point defence intercepts the incoming torpedo, spends ammunition and preserves the hull', () => {
  const run = duel(3_000, SURE_PDS);
  const { player, raider, encounter, step, order } = run;
  const track = lockAndRefine(run);
  order({ kind: 'launch', track });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  raider.ApplyOrder({ kind: 'radarRange', km: 500 });
  raider.ApplyOrder({ kind: 'mti', on: false });
  raider.ApplyOrder({ kind: 'radar', on: true });
  const full = raider.Pds.Total;
  const incoming = encounter.torpedoes[0];
  let paidSteps = 0;
  for (let k = 0; k < 1_500 / SIM_DT && encounter.torpedoes.length > 0; k++)
  {
    const previous = raider.Pds.Total;
    stepEncounter(encounter, SIM_DT);
    if (!raider.Pds.Firing) continue;

    // Permission follows the measured track. Even this high-rate fixture cannot hit beyond physical reach.
    const shot = raider.Pds.Engagement!;
    expect(shot.Mounts).toBe(2);
    expect(shot.Nearest.reason).toBe(eDefenceReason.Inbound);
    expect(shot.Nearest.range).toBeLessThanOrEqual(raider.Pds.Range);
    expect(raider.Pds.Total).toBeCloseTo(previous - 2 * SIM_DT, 10);
    paidSteps++;
    const aim = shot.Nearest.centre;
    const error = Math.hypot(incoming.pos.x - aim.x, incoming.pos.y - aim.y);
    const range = Math.hypot(incoming.pos.x - raider.helm.s.pos.x, incoming.pos.y - raider.helm.s.pos.y);
    const radius = DefencePattern.Radius_km(raider.helm.s.pos, aim, raider.Pds.spec.set.patternSpread_deg);
    // Between two looks the aim drifts off, and a pattern that does not reach the round is spent in vain.
    expect(incoming.Outcome?.kind === eRoundEnd.Intercepted).toBe(range <= raider.Pds.Range && error <= radius);
  }
  expect(encounter.torpedoes).toHaveLength(0);
  expect(incoming.Outcome?.kind).toBe(eRoundEnd.Intercepted);
  expect(paidSteps).toBeGreaterThan(0);
  expect(raider.Pds.Total).toBeCloseTo(full - paidSteps * 2 * SIM_DT, 10);
  expect(raider.Hull).toBe(WEAPON_TUNING.hull.points);
  expect(combatFeedback(encounter, player.id).filter(event => event.weapon === 1).map(event => event.kind)).toEqual(['launch', 'intercepted']);
  expect(combatFeedback(encounter, raider.id).filter(event => event.kind === 'defence')).toHaveLength(1);
});

test('a chaff cloud in the seeker basket, stronger than the ship, takes the torpedo', () => {
  const run = dualDuel();
  const { raider, encounter, step, order } = run;
  const track = lockAndRefine(run);
  order({ kind: 'launch', track });
  step(1);
  const round = encounter.torpedoes[0];
  // The test director times the kit by geometry. The flight computer never receives this distance.
  const measured = run.player.PublishPicture(encounterTime(encounter)).Resolve(track)!.rcs;
  const release = activeReach_km(TORPEDOES.dual.seeker.active!, acquisitionRcs_m2(measured)) + 300;
  const near = () => Math.hypot(round.pos.x - raider.helm.s.pos.x, round.pos.y - raider.helm.s.pos.y);
  for (let s = 0; s < 1_500 && near() > release; s++) step(1);
  expect(near()).toBeLessThanOrEqual(release);
  expect(round.homing).toBe(raider.id);
  (raider.controller as unknown as { orders: () => Order[] }).orders = () => [{ kind: 'chaff' }];
  step(raider.blueprint.cmee.interval_s);
  (raider.controller as unknown as { orders: () => Order[] }).orders = () => [];
  // The signal reaches its configured peak only after the bloom.
  expect(round.homing).toBe(raider.id);
  step(2 * SensorTuning.chaff.bloom_s);
  const chaff = encounter.environment.objects.find(o => o.kind === eObjectKind.Chaff)!;
  expect(chaff.rcs).toBeGreaterThan(Signature.HullRcs(raider.blueprint));
  expect(round.homing).toBe(chaff.id);
});

test('losing a fix does not cut the four-hour lifetime short', () =>
{
    const { player, encounter, step } = duel();
    const remaining = 1_805;
    const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, TORPEDOES.dual.motor.deltaV_kms,
        { held: true, launched: remaining - WEAPON_TUNING.lifetime.TTL_max_s });
    step(remaining - 1);
    expect(encounter.torpedoes).toContain(round);
    step(1);
    expect(encounter.torpedoes).not.toContain(round);
    expect(round.deltaVLeft).toBeGreaterThan(0);
    const reports = combatFeedback(encounter, player.id).filter(event => event.kind !== 'contact');
    expect(reports.map(event => event.report)).toEqual([eReport.SafedLifetime]);
});

test('fresh observations do not extend a round past the launch limit', () =>
{
    const { player, encounter, step } = duel();
    let round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, TORPEDOES.cmd.motor.deltaV_kms,
        { type: 'cmd', held: true, launched: 121 - WEAPON_TUNING.lifetime.TTL_max_s });
    for (let minute = 0; minute < 2; minute++)
    {
        const time = encounterTime(encounter);
        round = resumeRound(encounter, round, {
            aim: { ...round.aim, time }, sourceTime: time, lastSource: eFixSource.Ship, guidanceState: eGuidanceState.Track,
        });
        step(60);
        expect(round.Outcome).toBeNull();
    }
    step(1);
    expect(encounter.torpedoes).not.toContain(round);
    expect(round.Outcome).toMatchObject({ kind: eRoundEnd.Expired, time: 121 });
});

test('battle damage assessment: a hit is HIT, silence and cold since make it MIA, a reactor flash makes it KIA', () => {
  const run = duel();
  const { player, raider, encounter, step, order } = run;
  raider.Pds.Issue(0);
  // Silent: an open transponder's replies to our IFF would be transmissions, signs of life.
  raider.transponder.Switch(false);
  const number = lockAndRefine(run);
  order({ kind: 'launch', track: number });
  for (let s = 0; s < 1_500 && raider.Hull === WEAPON_TUNING.hull.points; s++) step(1);
  const track = () => player.sensors.contacts.Records.find((t) => t.number === number)!;
  expect(track().assessment).toBe('HIT');
  // Seen burning or transmitting since the hit, it stays HIT; here the raider only coasts, silent
  // and cold: just before mia_s it is still HIT, after it MIA.
  step(SensorTuning.radar.mia_s - 30);
  expect(track().assessment).toBe('HIT');
  step(32);
  expect(track().assessment).toBe('MIA');
  // It transmits again (its radar on): heard by ESM, it is alive: back to HIT, then MIA once more
  // when it falls silent for mia_s.
  raider.sensors.radar.on = true;
  step(2 * SensorTuning.esm.update_s + 5);
  expect(track().assessment).toBe('HIT');
  raider.sensors.radar.on = false;
  step(SensorTuning.radar.mia_s + 30);
  expect(track().assessment).toBe('MIA');
  // Its reactor goes up: every working IRST sees the flash; the track is KIA and the log has the bearing.
  raider.units.flight.mainEngine.Destroy();
  raider.DestroyReactor();
  recordBlast(encounter, raider, encounterTime(encounter));
  expect(track().assessment).toBe('KIA');
  expect(combatFeedback(encounter, player.id).at(-1)?.text).toMatch(/^SPLASH T\d{2}, BRG \d{3}$/);
});
