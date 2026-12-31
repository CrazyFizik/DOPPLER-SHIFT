import { eRoundFormat } from '../src/sim/weapons/enums';
import { direction } from './fixtures/guidance';
import { CmsTuning } from '../src/sim/sensors/units/CmsTuning';
import { inbound, watchApproach } from './fixtures/defence';
import { eStreamPurpose } from '../src/sim/enums';
import { Torpedo } from '../src/sim/weapons/torpedo/Torpedo';
import { FOUR_TUBES, duel, raiderTrack, hullAfter, placedRound, resumeRound } from './fixtures/weapons';
import { eGuidanceMode } from '../src/sim/weapons/enums';
import { eReport } from '../src/game/enums';
import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { encounterTime, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState } from '../src/sim/ship/flightState';
import { createSpaceShip } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { SensorTuning } from '../src/sim/sensors/SensorTuning';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { SHIPS, TRADER_BLUEPRINT } from '../src/sim/blueprints';
import { TorpedoCatalogue, TORPEDOES } from '../src/sim/weapons/catalog/TorpedoCatalogue';
import { fragmentDamage } from '../src/sim/weapons/physics/fragmentation';
import { combatFeedback } from '../src/game/combatFeedback';
import { eTubeSize, eSide } from '../src/sim/ship/enums';
import { eObjectKind } from '../src/sim/sensors/enums';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';



/** The log without the contact picture's call-outs: these tests follow the rounds alone. */
const weaponFeedback = (encounter: Parameters<typeof combatFeedback>[0], shipId: number) =>
  combatFeedback(encounter, shipId).filter((event) => event.kind !== 'contact');

test('a near miss bursts at its closest approach: the fragment field strikes every ship inside it', () => {
  const { player, raider, encounter, step } = duel();
  // A neutral ship sits by the raider; the torpedo passes them at 15 and 10 km.
  const bystander = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), { orders: () => [] });
  encounter.Join(bystander);
  raider.Pds.Issue(0);
  const at = raider.helm.s.pos;
  raider.helm.s.vel = { x: 0, y: 0 };
  bystander.helm.s.pos = { x: at.x, y: at.y - 25 };
  encounter.AddRounds(Torpedo.Restore({
    id: encounter.AllocateRoundId(), ownerId: player.id, launchNumber: 1, trackNumber: 1, format: eRoundFormat.Split, type: 'sarh', size: eTubeSize.Standard, mode: null, closest: null,
    pos: { x: at.x - 300, y: at.y - 15 }, vel: { x: 3, y: 0 }, launchVelocity: { x: 0, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: false, burning: false,
    aim: direction(0, encounterTime(encounter)), launched: encounterTime(encounter),
  }));
  step(200);
  expect(encounter.torpedoes).toHaveLength(0);
  const expected = (d: number) => hullAfter(raider, fragmentDamage(TORPEDOES.sarh, d, 3));
  expect(raider.Hull).toBeCloseTo(expected(15), 0);
  expect(bystander.Hull).toBeCloseTo(expected(10), 0);
  // The neutral bystander is named in our log as a non-hostile ship struck.
  expect(combatFeedback(encounter, player.id).filter((event) => event.weapon === 1).map((event) => event.kind)).toEqual(['collateral', 'hit']);
  expect(encounter.disarmed).toEqual([]);
});

test('each tube has its own loader: a change of type unloads that tube into the magazine and reloads it', () => {
  const { player, encounter, step, order } = duel();
  const bay = player.Bay;
  expect(bay.Tubes.map((tube) => tube.loaded)).toEqual(['sarh', 'sarh', 'sarh', 'sarh']);
  // The magazine is the blueprint loadout, four SARH of it in the tubes.
  const sarh = FOUR_TUBES.loadout.sarh! - 4;
  const arm = FOUR_TUBES.loadout.arm!;
  const aboard = sarh + arm + 4;
  expect(bay.Stores).toEqual({ sarh, dual: 0, arm, cmd: 0 });
  expect(bay.Total).toBe(aboard);
  // Each tube has its own loader: tube 2 goes to ARM, the others keep SARH ready.
  order({ kind: 'tubeLoad', tube: 1, type: 'arm' });
  step(SIM_DT);
  expect(bay.Stores).toEqual({ sarh: sarh + 1, dual: 0, arm: arm - 1, cmd: 0 });
  expect(bay.Tubes.map((tube) => tube.loaded)).toEqual(['sarh', 'arm', 'sarh', 'sarh']);
  const view = () => shipView(player, null, encounterTime(encounter)).weapons;
  expect(view().tubesReady).toBe(3);
  expect(view().tubeLoaders).toEqual(['sarh', 'arm', 'sarh', 'sarh']);
  step(WEAPON_TUNING.tubes.reload_s);
  expect(view().tubesReady).toBe(4);
  expect(bay.Total).toBe(aboard);
  // A loader set to the type already in the tube changes nothing.
  order({ kind: 'tubeLoad', tube: 0, type: 'sarh' });
  step(SIM_DT);
  expect(view().tubesReady).toBe(4);
});

test('uneven stock fills every available position before any spare is stowed', () => {
  const sample = { ...FOUR_TUBES, loadout: { sarh: 1, arm: 1, cmd: 3 } };
  const { player } = duel(4000, FOUR_TUBES, sample);
  expect(player.Bay.Tubes.map(tube => tube.loaded)).toEqual(['sarh', 'arm', 'cmd', 'cmd']);
  expect(player.Bay.Stores).toEqual({ sarh: 0, dual: 0, arm: 0, cmd: 1 });
  expect(player.Bay.Total).toBe(5);
});

test('the frigate retains its fitted models after launch and accounts for both loaded positions', () => {
  const { player, raider, encounter, step, order } = duel(4_000, FOUR_TUBES, SHIPS.sentinel);
  expect(shipView(player).weapons.tubeLoads).toEqual(['dual', 'arm']);
  order({ kind: 'radar', on: true });
  step(4 * SensorTuning.radar.scan_s);
  const track = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  step(CmsTuning.Run * player.sensors.radar.spec.fireControl.lockInterval_s);
  order({ kind: 'launch', track, tube: 0 });
  order({ kind: 'launch', track, tube: 1 });
  step(SIM_DT);
  const { motor: dual } = TorpedoCatalogue.Get('dual', eTubeSize.Medium);
  const { motor: arm } = TorpedoCatalogue.Get('arm', eTubeSize.Medium);
  expect(encounter.torpedoes.map(r => r.deltaVLeft)).toEqual([dual.deltaV_kms]);
  expect(shipView(player).weapons.magazine).toBe(47);
  step(1);
  expect(encounter.torpedoes[0].deltaVLeft).toBeCloseTo(dual.deltaV_kms - dual.accel_kms2, 9);
  step(WEAPON_TUNING.tubes.salvoInterval_s - 1);
  expect(encounter.torpedoes.map(round => [round.type, round.size])).toEqual([
    ['dual', eTubeSize.Medium], ['arm', eTubeSize.Medium],
  ]);
  expect(encounter.torpedoes[1].deltaVLeft).toBe(arm.deltaV_kms);
  expect(shipView(player).weapons.magazine).toBe(46);
  step(1);
  expect(encounter.torpedoes[1].deltaVLeft).toBeCloseTo(arm.deltaV_kms - arm.accel_kms2, 9);
});

test('SALVO fires every ready tube one after another; a tube key fires that tube alone', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SensorTuning.radar.scan_s);
  const track = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  step(CmsTuning.Run * player.sensors.radar.spec.fireControl.lockInterval_s);
  order({ kind: 'launch', track, tube: 2 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(player.Bay.Tubes[2].readyAt).toBeGreaterThan(encounterTime(encounter));
  order({ kind: 'launch', track, tube: 2 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  order({ kind: 'salvo', track });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  step(WEAPON_TUNING.tubes.salvoInterval_s - 2 * SIM_DT);
  expect(encounter.torpedoes).toHaveLength(2);
  step(WEAPON_TUNING.tubes.salvoInterval_s * 2 + 1);
  expect(encounter.torpedoes).toHaveLength(4);
  // With no tube ready the salvo ends.
  step(WEAPON_TUNING.tubes.salvoInterval_s);
  expect(player.Wcs.Salvo).toBeNull();
  const times = combatFeedback(encounter, player.id).filter((event) => event.kind === 'launch').map((event) => event.time);
  expect(times[2] - times[1]).toBeCloseTo(WEAPON_TUNING.tubes.salvoInterval_s, 6);
});

test('each PDS mount engages one torpedo, nearest first; an empty mount reloads from the reserve', () => {
  const { player, raider, encounter, step } = duel();
  const set = raider.blueprint.pds;
  expect(set.mounts).toBe(2);
  watchApproach(raider);
  for (const d of [40, 50, 70]) inbound(encounter, raider, player, d, .2);
  encounter.streams.set(raider.id + ':' + eStreamPurpose.Weapons, () => .99);
  const pds = raider.Pds;
  const loaded = () => pds.Loaded;
  let before = loaded();
  for (let i = 0; i < 3 / SIM_DT && pds.Engagement?.Mounts !== 2; i++) {
    before = loaded();
    stepEncounter(encounter, SIM_DT);
  }
  expect(pds.Engagement?.Mounts).toBe(2);
  expect(before - loaded()).toBeCloseTo(2 * SIM_DT, 10);
  pds.RestoreLoad({ reserve_s: pds.Reserve, mounts: [{ ammo_s: SIM_DT / 2, reloadUntil: 0 }, pds.State.mounts[1]] });
  const reserve = pds.Reserve;
  step(SIM_DT * 2);
  expect(pds.State.mounts[0].reloadUntil).toBeGreaterThan(0);
  expect(shipView(raider).weapons.pds).toMatchObject({ mounts: 2, reloading: 1 });
  step(set.reload_s);
  expect(pds.State.mounts[0].reloadUntil).toBe(0);
  expect(pds.State.mounts[0].ammo_s).toBeGreaterThan(set.magazine_s - 1);
  expect(pds.Reserve).toBeCloseTo(reserve - set.magazine_s, 6);
});

test('an offline PDS unit holds its fire and its ammunition', () => {
  const { player, raider, encounter } = duel();
  raider.units.weapons.pds.SetSwitchedOff(true);
  watchApproach(raider);
  inbound(encounter, raider, player);
  const ammo = raider.Pds.Total;
  for (let i = 0; i < 60; i++) stepEncounter(encounter, SIM_DT);
  expect(raider.Pds.Total).toBe(ammo);
  expect(shipView(raider).weapons.pds.effectiveness).toBe(0);
});

test('a torpedo whose Δv runs out coasts for the post-burn TTL, then disarms and is lost without a burst', () => {
  const { player, raider, encounter, step } = duel();
  raider.Pds.Issue(0);
  raider.helm.s.vel = { x: 0, y: 0 };
  // Dry from the start, 20 km from the raider and at rest beside it: the fuse never closes.
  const at = raider.helm.s.pos;
  const round = placedRound(encounter, player.id, { x: at.x, y: at.y + 20 }, 0);
  const start = encounterTime(encounter);
  let gone = Infinity;
  for (let s = 0; s < 2 * WEAPON_TUNING.lifetime.TTL_s && gone === Infinity; s++) {
    step(1);
    if (!encounter.torpedoes.includes(round)) gone = encounterTime(encounter) - start;
  }
  expect(gone).toBeGreaterThanOrEqual(WEAPON_TUNING.lifetime.TTL_s);
  expect(gone).toBeLessThan(WEAPON_TUNING.lifetime.TTL_s + 2);
  expect(raider.Hull).toBe(WEAPON_TUNING.hull.points);
  expect(weaponFeedback(encounter, player.id).map((event) => event.kind)).toEqual(['expired']);
  // The plot draws no burst for it.
  expect(encounter.disarmed).toEqual([round.id]);
});

test('a torpedo that burns its last Δv keeps flying until the coast runs out, then disarms', () => {
  const { player, encounter, step } = duel();
  // Below cruise speed on an empty bearing, ARM spends the last 0.1 km/s on forward thrust.
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 0.1, {
    type: 'arm', seekerOn: true, mode: eGuidanceMode.Infrared, vel: { x: 3, y: 0 },
    aim: direction(),
  });
  step(20);
  expect(round.deltaVLeft).toBe(0);
  const dryAt = round.dryAt!;
  step(WEAPON_TUNING.lifetime.TTL_s - 1 - (encounterTime(encounter) - dryAt));
  expect(encounter.torpedoes).toContain(round);
  step(2);
  expect(encounter.torpedoes).not.toContain(round);
  const reports = weaponFeedback(encounter, player.id);
  expect(reports.map((event) => event.kind)).toEqual(['expired']);
  expect(reports[0].report).toBe(eReport.SafedFuel);
  expect(reports[0].text).toBe('W01 SAFED, FUEL OUT');
});

test('a round without any fix expires at the launch limit and reports once', () => {
  const { player, encounter, step } = duel();
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, TORPEDOES.sarh.motor.deltaV_kms, {
    launched: 5 - WEAPON_TUNING.lifetime.TTL_max_s,
  });
  step(4);
  expect(encounter.torpedoes).toContain(round);
  step(2);
  expect(encounter.torpedoes).not.toContain(round);
  expect(weaponFeedback(encounter, player.id)).toMatchObject([
    { report: eReport.SafedLifetime, text: 'W01 SAFED, TIME LIMIT', time: 5 },
  ]);
});

test('the fuse is safe until the round clears its launcher by its fragment radius with a margin', () => {
  const { player, raider, encounter, step } = duel();
  raider.Pds.Issue(0);
  player.helm.s.vel = { x: 0, y: 0 };
  // A hostile 3 km from our own ship, a round just out of the tube beside us.
  const at = player.helm.s.pos;
  raider.helm.s = { ...raider.helm.s, pos: { x: at.x + 3, y: at.y }, vel: { x: 0, y: 0 } };
  const round = placedRound(encounter, player.id, { ...at }, 0);
  step(5);
  expect(encounter.torpedoes).toContain(round);
  expect(round.armed).toBe(false);
  expect(raider.Hull).toBe(WEAPON_TUNING.hull.points);
  // Carried clear of us, it arms and stays armed.
  const cleared = resumeRound(encounter, round, { pos: { x: at.x, y: at.y + TORPEDOES.sarh.warhead.fragmentRadius_km * WEAPON_TUNING.fuse.armMargin + 1_000 } });
  step(1);
  expect(cleared.armed).toBe(true);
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
      encounter.Join(createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31, blueprint: TRADER_BLUEPRINT }, flight, { orders: () => [] }));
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
