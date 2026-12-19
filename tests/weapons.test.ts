import { FOUR_TUBES, duel, raiderTrack, hullAfter, placedRound } from './fixtures/weapons';
import { eReport } from '../src/game/enums';
import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState } from '../src/sim/ship/flightState';
import { createSpaceShip, pdsAmmo, stockPds } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { SHIPS, TRADER_BLUEPRINT } from '../src/sim/blueprints';
import { fragmentDamage, TORPEDOES } from '../src/sim/weapons/torpedoBlueprints';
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
  encounter.ships.push(bystander);
  stockPds(raider, 0);
  const at = raider.helm.s.pos;
  raider.helm.s.vel = { x: 0, y: 0 };
  bystander.helm.s.pos = { x: at.x, y: at.y - 25 };
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'sarh', size: eTubeSize.Standard, mode: null, closest: null,
    pos: { x: at.x - 300, y: at.y - 15 }, vel: { x: 3, y: 0 }, launchVelocity: { x: 0, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: false, burning: false,
    aim: { pos: { x: at.x + 10_000, y: at.y - 15 }, vel: { x: 0, y: 0 }, time: 0 }, launched: encounter.tick * SIM_DT,
  });
  step(200);
  expect(encounter.torpedoes).toHaveLength(0);
  const expected = (d: number) => hullAfter(raider, fragmentDamage(TORPEDOES.sarh, d));
  expect(raider.weapons.hull).toBeCloseTo(expected(15), 0);
  expect(bystander.weapons.hull).toBeCloseTo(expected(10), 0);
  // The neutral bystander is named in our log as a non-hostile ship struck.
  expect(combatFeedback(encounter, player.id).filter((event) => event.weapon === 1).map((event) => event.kind)).toEqual(['collateral', 'hit']);
  expect(encounter.disarmed).toEqual([]);
});

test('each tube has its own loader: a change of type unloads that tube into the magazine and reloads it', () => {
  const { player, encounter, step, order } = duel();
  const w = player.weapons;
  expect(w.tubes.map((tube) => tube.loaded)).toEqual(['sarh', 'sarh', 'sarh', 'sarh']);
  // The magazine is the blueprint loadout, four SARH of it in the tubes.
  const sarh = FOUR_TUBES.loadout.sarh! - 4;
  const arm = FOUR_TUBES.loadout.arm!;
  const aboard = sarh + arm + 4;
  expect(w.stores).toEqual({ sarh, arm, cmd: 0 });
  expect(w.magazine).toBe(aboard);
  // Each tube has its own loader: tube 2 goes to ARM, the others keep SARH ready.
  order({ kind: 'tubeLoad', tube: 1, type: 'arm' });
  step(SIM_DT);
  expect(w.stores).toEqual({ sarh: sarh + 1, arm: arm - 1, cmd: 0 });
  expect(w.tubes.map((tube) => tube.loaded)).toEqual(['sarh', 'arm', 'sarh', 'sarh']);
  const view = () => shipView(player, null, encounter.tick * SIM_DT).weapons;
  expect(view().tubesReady).toBe(3);
  expect(view().tubeLoaders).toEqual(['sarh', 'arm', 'sarh', 'sarh']);
  step(WEAPON_TUNING.tubes.reload_s);
  expect(view().tubesReady).toBe(4);
  expect(w.magazine).toBe(aboard);
  // A loader set to the type already in the tube changes nothing.
  order({ kind: 'tubeLoad', tube: 0, type: 'sarh' });
  step(SIM_DT);
  expect(view().tubesReady).toBe(4);
});

test('uneven stock fills every available position before any spare is stowed', () => {
  const sample = { ...FOUR_TUBES, loadout: { sarh: 1, arm: 1, cmd: 3 } };
  const { player } = duel(4000, FOUR_TUBES, sample);
  expect(player.weapons.tubes.map(tube => tube.loaded)).toEqual(['sarh', 'arm', 'cmd', 'cmd']);
  expect(player.weapons.stores).toEqual({ sarh: 0, arm: 0, cmd: 1 });
  expect(player.weapons.magazine).toBe(5);
});

test('the frigate retains its fitted models after launch and accounts for both loaded positions', () => {
  const { player, raider, encounter, step, order } = duel(4_000, FOUR_TUBES, SHIPS.sentinel);
  expect(shipView(player).weapons.tubeLoads).toEqual(['sarh', 'arm']);
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const track = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  step(SENSOR_TUNING.tracker.radarVisits * player.sensors.radar.spec.fireControl.lockInterval_s);
  order({ kind: 'launch', track, tube: 0 });
  order({ kind: 'launch', track, tube: 1 });
  step(SIM_DT);
  expect(encounter.torpedoes.map(round => [round.type, round.size])).toEqual([
    ['sarh', eTubeSize.Medium], ['arm', eTubeSize.Medium],
  ]);
  // The launch tick creates the records. Travel begins on the following tick.
  expect(encounter.torpedoes.map(round => round.deltaVLeft)).toEqual([9.5, 8.5]);
  expect(shipView(player).weapons.magazine).toBe(46);
  step(1);
  expect(encounter.torpedoes[0].deltaVLeft).toBeCloseTo(9.5 - 0.020 / 1.5, 9);
  expect(encounter.torpedoes[1].deltaVLeft).toBeCloseTo(8.5 - 0.016 / 1.5, 9);
});

test('SALVO fires every ready tube one after another; a tube key fires that tube alone', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const track = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  step(SENSOR_TUNING.tracker.radarVisits * player.sensors.radar.spec.fireControl.lockInterval_s);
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

test('each PDS mount engages one torpedo, nearest first; an empty mount reloads from the reserve', () => {
  const { player, raider, encounter, step } = duel();
  const set = raider.blueprint.pds;
  expect(set.mounts).toBe(2);
  raider.helm.s.vel = { x: 0, y: 0 };
  const at = raider.helm.s.pos;
  // Three stationary torpedoes inside the engagement range, outside their fragment fields' reach.
  for (const d of [40, 50, 70]) {
    encounter.torpedoes.push({
      id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: d, trackNumber: 1, type: 'sarh', size: eTubeSize.Standard, mode: null, closest: null,
      pos: { x: at.x + d, y: at.y }, vel: { x: 0, y: 0 }, launchVelocity: { x: 0, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: false, burning: false,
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
  raider.units.weapons.pds.SetSwitchedOff(true);
  const at = raider.helm.s.pos;
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'sarh', size: eTubeSize.Standard, mode: null, closest: null,
    pos: { x: at.x + 50, y: at.y }, vel: { x: 0, y: 0 }, launchVelocity: { x: 0, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: false, burning: false,
    aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: 0 }, launched: encounter.tick * SIM_DT,
  });
  const ammo = pdsAmmo(raider);
  for (let i = 0; i < 60; i++) stepEncounter(encounter, SIM_DT);
  expect(pdsAmmo(raider)).toBe(ammo);
  expect(shipView(raider).weapons.pds.effectiveness).toBe(0);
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
  // A nearby crossing estimate makes PN spend the last 0.1 km/s on a turn.
  // Keep the real ships outside seeker range so they cannot replace that estimate.
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 0.1);
  Object.assign(round, { type: 'arm', seekerOn: true, mode: 'infrared', vel: { x: 4, y: 0 } });
  round.aim.pos = { x: round.pos.x + 1_000, y: round.pos.y };
  round.aim.vel = { x: 0, y: 2 };
  step(20);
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
  round.launched -= TORPEDOES.sarh.life_s - 5;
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
  round.pos = { x: at.x, y: at.y + TORPEDOES.sarh.warhead.fragmentRadius_km * WEAPON_TUNING.fuse.armMargin + 1_000 };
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
