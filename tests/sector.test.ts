import { expect, test } from 'vitest';
import { pdsAmmo, stockPds, stockTorpedoes } from '../src/sim/ship/spaceShip';
import { advanceSectorFrame, createSectorRun, openMission, openMissions, requestService, SECTOR_TUNING, sendSos, servicePoints } from '../src/game/sector';
import { SIM_DT } from '../src/sim/clock';
import type { AiCaptain } from '../src/sim/ai/hunter';
import { RANK_VALUE } from '../src/sim/ship/registry';
import { combatFeedback } from '../src/game/combatFeedback';

const SECOND = Math.round(1 / SIM_DT);
const destroy = (ship: { units: { hull: { structure: { condition: unknown } } } }) => {
  ship.units.hull.structure.condition = { status: 'destroyed', health: 0 };
};

test('the run opens with a lesson: one task, the nearest zone, one patrol boat, nobody else', () => {
  const run = createSectorRun(undefined, 4);
  const open = openMissions(run);
  expect(open).toHaveLength(1);
  const zone = open[0];
  expect(zone.kind).toBe('hunt');
  expect(zone.marker).toMatch(/^ZONE /);
  const ships = run.duel.encounter.ships;
  expect(ships.filter(ship => ship.identity.side !== 'blue')).toHaveLength(1);
  const boat = ships.find(ship => ship.id === zone.targetIds![0])!;
  expect(boat.identity.fleetClass).toBe('boat');
  const [near, far] = SECTOR_TUNING.zones.lesson_km;
  const out = Math.hypot(zone.point!.x, zone.point!.y);
  expect(out).toBeGreaterThanOrEqual(near);
  expect(out).toBeLessThanOrEqual(far);
  expect(run.duel.encounter.environment.objects.length).toBeLessThanOrEqual(5);
});

test('the same seed gives the same sector', () => {
  const a = createSectorRun(undefined, 9);
  const b = createSectorRun(undefined, 9);
  for (const run of [a, b]) advanceSectorFrame(run, 2 * SECOND);
  expect(a.duel.encounter.ships.map(ship => ship.helm.s.pos)).toEqual(b.duel.encounter.ships.map(ship => ship.helm.s.pos));
});

test('clearing the lesson ends the round; the next round offers more tasks on rings farther out', () => {
  const run = createSectorRun(undefined, 2);
  const zone = openMissions(run)[0];
  for (const id of zone.targetIds!) destroy(run.duel.encounter.ships.find(ship => ship.id === id)!);
  advanceSectorFrame(run, SECOND);
  expect(zone.status).toBe('done');
  expect(run.kills).toBe(1);
  expect(run.score).toBe(SECTOR_TUNING.rewards.zone + SECTOR_TUNING.killScorePerRankValue * RANK_VALUE.IV);
  expect(run.tier).toBe(1);
  expect(run.nextMission_s).toBeGreaterThan(0);
  expect(openMissions(run)).toHaveLength(0);
  run.nextMission_s = 0;
  advanceSectorFrame(run, SECOND);
  // Round two: one task per ring for two rings.
  expect(openMissions(run).filter(mission => ['hunt', 'destroy', 'convoy'].includes(mission.kind))).toHaveLength(2);
});

test('a Royal ship under fire calls SOS on the open radio: captains answer it and Kestrel hears it', () => {
  const run = createSectorRun(undefined, 5);
  const boat = run.duel.encounter.ships.find(ship => ship.identity.fleetClass === 'boat')!;
  openMission(run, SECTOR_TUNING.missions.rings_km[0], 'searcher');
  advanceSectorFrame(run, SECOND);
  boat.units.hull.structure.condition = { status: 'damaged', health: 0.5 };
  advanceSectorFrame(run, 10 * SECOND);
  expect(run.command.lastReport?.pos).toBeDefined();
  expect(Math.hypot(run.command.lastReport!.pos.x - boat.helm.s.pos.x, run.command.lastReport!.pos.y - boat.helm.s.pos.y)).toBeLessThan(50);
  const searchers = run.command.groups.filter(group => group.role === 'hunter').map(group => run.duel.encounter.ships.find(ship => ship.id === group.leader)!);
  expect(searchers.length).toBeGreaterThan(0);
  expect(searchers.every(ship => (ship.controller as AiCaptain).currentOrder === 'recon')).toBe(true);
  expect(run.bulletins.some(entry => entry.text.startsWith('Radio intercept: SOS'))).toBe(true);
});

test('kills bring escalation: a destroyer division is sent to the last fight', () => {
  const run = createSectorRun(undefined, 6);
  run.command.lastReport = { pos: { x: 1_000, y: 1_000 }, time: 0 };
  run.kills = SECTOR_TUNING.escalation.divisionFrom;
  advanceSectorFrame(run, SECOND);
  const division = openMissions(run).find(mission => mission.kind === 'strike')!;
  expect(division.title).toBe('Destroyer division');
  const ships = division.targetIds!.map(id => run.duel.encounter.ships.find(ship => ship.id === id)!);
  expect(ships.every(ship => ship.identity.fleetClass === 'destroyer')).toBe(true);
});

test('a convoy of colliers with destroyer escorts posts its route', () => {
  const run = createSectorRun(undefined, 8);
  openMission(run, SECTOR_TUNING.missions.rings_km[0], 'convoy');
  advanceSectorFrame(run, SECOND);
  const convoy = openMissions(run).find(mission => mission.kind === 'convoy')!;
  expect(convoy.route).toHaveLength(2);
  const colliers = convoy.targetIds!.map(id => run.duel.encounter.ships.find(ship => ship.id === id)!);
  expect(colliers.every(ship => ship.identity.fleetClass === 'auxiliary' && ship.identity.side === 'red')).toBe(true);
  expect(run.duel.encounter.ships.filter(ship => ship.identity.fleetClass === 'destroyer')).toHaveLength(SECTOR_TUNING.convoy.escorts);
});

test('a civilian destroyed costs a fine; a destroyed Kestrel ends the run', () => {
  const run = createSectorRun();
  run.nextNeutral_s = 0;
  advanceSectorFrame(run, SECOND);
  const trader = run.duel.encounter.ships.find(ship => ship.identity.side === 'neutral')!;
  destroy(trader);
  advanceSectorFrame(run, SECOND);
  expect(run.civiliansLost).toBe(1);
  expect(run.score).toBe(-SECTOR_TUNING.civilianFine);
  destroy(run.duel.player);
  advanceSectorFrame(run, SECOND);
  expect(run.over).toBe(true);
  const survived = run.survived_s;
  advanceSectorFrame(run, SECOND);
  expect(run.survived_s).toBe(survived);
});

test('Kestrel restocks only while slow at the anchorage', () => {
  const run = createSectorRun();
  const { player } = run.duel;
  player.helm.s.pos = { x: 0, y: 0 };
  player.helm.s.vel = { x: 0, y: 0 };
  stockTorpedoes(player, { fast: 0, arm: 0 });
  stockPds(player, 0);
  advanceSectorFrame(run, SECOND);
  expect(run.docked).toBe(true);
  run.torpedoClock_s = SECTOR_TUNING.resupply.torpedo_s - 1;
  advanceSectorFrame(run, SECOND);
  expect(player.weapons.magazine).toBe(1);
  expect(pdsAmmo(player)).toBeGreaterThan(0);
  player.helm.s.vel = { x: 5, y: 0 };
  advanceSectorFrame(run, SECOND);
  expect(run.docked).toBe(false);
});

test('a burst that strikes a neutral is logged and fined; every fifth such strike brings a warning letter', () => {
  const run = createSectorRun();
  run.nextNeutral_s = 0;
  advanceSectorFrame(run, SECOND);
  const { encounter, player } = run.duel;
  const trader = encounter.ships.find(ship => ship.identity.side === 'neutral')!;
  const strike = (n: number) => {
    // An armed, spent round of ours 3 km from the trader: its fuse bursts at once.
    const at = trader.helm.s.pos;
    encounter.torpedoes.push({
      id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: n, trackNumber: 99, type: 'fast', mode: null, closest: null,
      pos: { x: at.x + 3, y: at.y }, vel: { ...trader.helm.s.vel }, deltaVLeft: 0, homing: null, seekerOn: false, burning: false,
      aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: 0 }, launched: 0, armed: true,
    });
    trader.weapons.hull = 100;
    advanceSectorFrame(run, SECOND);
  };
  strike(1);
  expect(combatFeedback(encounter, player.id).map(entry => entry.text))
    .toContain(`W01 struck a non-hostile ship: ${trader.identity.name} ${trader.identity.pennant}.`);
  expect(run.collateralHits).toBe(1);
  expect(run.score).toBe(-SECTOR_TUNING.collateralFine);
  expect(run.bulletins.at(-1)?.text).toMatch(/^W01 struck .* a non-hostile ship\. The .* fines/);
  expect(run.letters).toHaveLength(0);
  for (let n = 2; n <= SECTOR_TUNING.collateralWarningEvery; n++) strike(n);
  expect(run.collateralHits).toBe(SECTOR_TUNING.collateralWarningEvery);
  expect(run.letters).toHaveLength(1);
  expect(run.letters[0]).toMatchObject({ title: 'Warning from Fleet Command' });
  expect(run.letters[0].body[0]).toContain(`${SECTOR_TUNING.collateralWarningEvery} ships`);
});

const now = (run: ReturnType<typeof createSectorRun>) => run.duel.encounter.tick * SIM_DT;

test('a supply tender meets Kestrel on the way to the anchorage, later the farther out, and restocks her there', () => {
  const t = SECTOR_TUNING;
  const run = createSectorRun(undefined, 4);
  const { player } = run.duel;
  player.helm.s.pos = { x: 10_000, y: 0 };
  player.helm.s.vel = { x: 0, y: 0 };
  expect(requestService(run, 'supply')).toBe(true);
  // One at a time.
  expect(requestService(run, 'supply')).toBe(false);
  const service = run.services.supply!;
  expect(service.point.x).toBeCloseTo(10_000 - t.service.meet_km, 6);
  expect(service.due_s - now(run)).toBeCloseTo(t.service.supply.prep_s + (10_000 - t.service.meet_km) / t.service.tenderSpeed_kms, 6);
  expect(servicePoints(run).map((point) => point.label)).toEqual(['NEW KHIVA', expect.stringMatching(/^SUPPLY TENDER · \d+ MIN$/)]);
  // Near the base nothing is sent: Kestrel comes alongside instead.
  const near = createSectorRun(undefined, 4);
  near.duel.player.helm.s.pos = { x: t.service.meet_km - 1, y: 0 };
  expect(requestService(near, 'supply')).toBe(false);
  expect(near.services.supply).toBeUndefined();
  expect(near.bulletins.at(-1)!.text).toMatch(/Come alongside the base/);
  // It arrives; Kestrel, 1,000 km off, is not served until she holds slow inside the dock radius.
  stockTorpedoes(player, { fast: 0, arm: 0 });
  stockPds(player, 0);
  player.ew.chaff = 0;
  player.helm.s.propellant /= 2;
  service.due_s = now(run);
  advanceSectorFrame(run, SECOND);
  expect(run.services.supply?.waiting).toBe(true);
  expect(player.weapons.stores.fast).toBe(0);
  player.helm.s.pos = { ...service.point };
  player.helm.s.vel = { x: 0, y: 0 };
  advanceSectorFrame(run, SECOND);
  expect(run.services.supply).toBeUndefined();
  const aboard = (type: 'fast' | 'arm') => player.weapons.stores[type] + player.weapons.tubes.filter((tube) => tube.loaded === type).length;
  expect(aboard('fast')).toBe(player.blueprint.loadout.fast);
  expect(aboard('arm')).toBe(player.blueprint.loadout.arm);
  expect(player.ew.chaff).toBe(player.blueprint.ew.decoyKits);
  expect(pdsAmmo(player)).toBeGreaterThan(0);
  expect(player.helm.s.propellant).toBeCloseTo(run.propellantCapacity, 0);
  expect(run.bulletins.at(-1)!.text).toMatch(/^Supply tender alongside/);
});

test('a repair tender takes longer than a supply run and restores the hull and every system', () => {
  const t = SECTOR_TUNING;
  const run = createSectorRun(undefined, 4);
  const { player } = run.duel;
  player.helm.s.pos = { x: 5_000, y: 0 };
  player.helm.s.vel = { x: 0, y: 0 };
  player.weapons.hull = 40;
  player.units.avionics.radar.condition = { status: 'offline', health: 0 };
  requestService(run, 'supply');
  requestService(run, 'repair');
  expect(t.service.repair.prep_s).toBeGreaterThan(t.service.supply.prep_s);
  expect(run.services.repair!.due_s).toBeGreaterThan(run.services.supply!.due_s);
  run.services.repair!.due_s = now(run);
  player.helm.s.pos = { ...run.services.repair!.point };
  advanceSectorFrame(run, SECOND);
  expect(run.services.repair).toBeUndefined();
  expect(player.weapons.hull).toBe(100);
  expect(player.units.avionics.radar.status).toBe('normal');
  // The supply tender is still on its way.
  expect(run.services.supply?.waiting).toBe(false);
});

test('an SOS beacon gives Kestrel away and brings a tug that catches her drift and fills her tanks', () => {
  const t = SECTOR_TUNING;
  const run = createSectorRun(undefined, 4);
  const { player } = run.duel;
  // Out of propellant, drifting away from the base.
  player.helm.s.pos = { x: 2_000, y: -3_000 };
  player.helm.s.vel = { x: 0.5, y: 0 };
  player.helm.s.propellant = 0;
  player.transponder.on = false;
  sendSos(run);
  expect(run.bulletins.at(-1)!.text).toMatch(/^SOS beacon on/);
  expect(player.transponder.on).toBe(true);
  // A second press does nothing while the beacon is on.
  const sos = run.sos!;
  sendSos(run);
  expect(run.sos).toBe(sos);
  // The tug covers the distance in Kestrel's drifting frame at the tender speed.
  expect(sos.due_s - now(run)).toBeCloseTo(Math.hypot(2_000, 3_000) / t.service.tenderSpeed_kms, 6);
  advanceSectorFrame(run, SECOND);
  expect(run.command.lastReport?.pos.x).toBeCloseTo(2_000, 0);
  expect(servicePoints(run).at(-1)!.label).toMatch(/^TUG · \d+ MIN$/);
  // The beacon repeats her position; the transponder stays on even if switched off.
  player.transponder.on = false;
  sos.lastCall_s -= t.service.beacon_s;
  advanceSectorFrame(run, SECOND);
  expect(player.transponder.on).toBe(true);
  // Fleet Command reads the call on its next step.
  advanceSectorFrame(run, SECOND);
  expect(run.command.lastReport?.pos.x).toBeGreaterThan(2_000);
  // The tug arrives wherever she has drifted: tanks full, beacon off, transponder as it was.
  sos.due_s = now(run);
  advanceSectorFrame(run, SECOND);
  expect(run.sos).toBeNull();
  expect(player.helm.s.propellant).toBeCloseTo(run.propellantCapacity, 0);
  expect(player.transponder.on).toBe(false);
  expect(run.bulletins.at(-1)!.text).toMatch(/^Tug alongside/);
});
