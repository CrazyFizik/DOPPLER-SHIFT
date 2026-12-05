import { expect, test } from 'vitest';
import { pdsAmmo, stockPds, stockTorpedoes } from '../src/sim/ship/spaceShip';
import { SECTOR_DEBRIS } from '../src/game/sandboxScene';
import { advanceSectorFrame, createSectorRun as createRun, openMission, openMissions, radioCall, radioTimers, requestService, SECTOR_TUNING, sendSos, servicePoints, setSectorSimulationRate, tugMark } from '../src/game/sector';
import { SIM_DT, TICKS_PER_SECOND } from '../src/sim/clock';
import type { AiCaptain } from '../src/sim/ai/hunter';
import { RANK_VALUE } from '../src/sim/ship/registry';
import { combatFeedback } from '../src/game/combatFeedback';
import { eServiceKind, eMissionKind, eRadioCall, eReport } from '../src/game/enums';
import { eUnitStatus, eSide, eFleetClass } from '../src/sim/ship/enums';
import { eGroupRole } from '../src/sim/ai/enums';
import { COMMAND_TUNING } from '../src/sim/ai/fleetCommand';

const SECOND = Math.round(1 / SIM_DT);
const createSectorRun = (flight?: Parameters<typeof createRun>[0], seed?: number) => createRun(flight, seed, TICKS_PER_SECOND);
const destroy = (ship: { units: { hull: { structure: { condition: unknown } } } }) => {
  ship.units.hull.structure.condition = { status: 'destroyed', health: 0 };
};

test('the run opens with one order: a navigation mark, the first patrol on station far out', () => {
  const run = createSectorRun(undefined, 4);
  const open = openMissions(run);
  expect(open).toHaveLength(1);
  const mark = open[0];
  expect(mark.kind).toBe(eMissionKind.Navigate);
  expect(mark.marker).toBe('MARK 1');
  expect(mark.deadline_s).toBeUndefined();
  const o = SECTOR_TUNING.opening;
  const markOut = Math.hypot(mark.point!.x, mark.point!.y);
  expect(markOut).toBeGreaterThanOrEqual(o.mark_km[0]);
  expect(markOut).toBeLessThanOrEqual(o.mark_km[1]);
  // The HUNT waits behind the mark; its patrol is already there.
  // RECON and the HUNT wait behind the mark, in that order.
  expect(run.orders.map(order => order.kind)).toEqual([eMissionKind.Recon, eMissionKind.Hunt]);
  const zone = run.orders[1];
  expect(zone.kind).toBe(eMissionKind.Hunt);
  expect(zone.marker).toMatch(/^ZONE /);
  const radius = SECTOR_TUNING.zones.radius_km;
  expect(zone.radius_km).toBe(radius);
  expect(zone.detail).toContain(`within a ${radius.toLocaleString('en-US')} km radius`);
  const ships = run.duel.encounter.ships;
  // Swifts serve in formation: the first zone holds two, as every zone does.
  expect(ships.filter(ship => ship.identity.side === eSide.Red)).toHaveLength(SECTOR_TUNING.zones.boats);
  expect(zone.targetIds).toHaveLength(SECTOR_TUNING.zones.boats);
  for (const id of zone.targetIds!) expect(ships.find(ship => ship.id === id)!.identity.fleetClass).toBe('boat');
  const out = Math.hypot(zone.point!.x, zone.point!.y);
  expect(out).toBeGreaterThanOrEqual(o.encounter_km[0]);
  expect(out).toBeLessThanOrEqual(o.encounter_km[1]);
  // The mark lies off the line to the encounter.
  const off = Math.abs(Math.atan2(mark.point!.x * zone.point!.y - mark.point!.y * zone.point!.x, mark.point!.x * zone.point!.x + mark.point!.y * zone.point!.y));
  expect(off).toBeGreaterThanOrEqual(o.markOffset_rad[0] - 1e-9);
  expect(off).toBeLessThanOrEqual(o.markOffset_rad[1] + 1e-9);
  // Debris lies on rings around the base, a rock or two in each field; the anchorage stays clear.
  const { fields, objects } = run.duel.encounter.environment;
  expect(fields.length).toBe(SECTOR_DEBRIS.rings.reduce((sum, ring) => sum + ring.count, 0));
  expect(objects.length).toBeLessThanOrEqual(2 * fields.length);
  for (const field of fields) expect(Math.hypot(field.center.x, field.center.y) - field.radius_km).toBeGreaterThan(1_000);
});

test.each([1, 4, 7, 19, 33, 101])('seed %s keeps the opening rules P1 and P2', seed => {
  const run = createSectorRun(undefined, seed);
  const mark = openMissions(run)[0].point!;
  const zone = run.orders.find(order => order.kind === eMissionKind.Hunt)!;
  const near = (from: { x: number; y: number }) => Math.hypot(zone.point!.x - from.x, zone.point!.y - from.y) - zone.radius_km!;
  // P1: no Royal ship or patrol leg within the quiet radius of New Khiva.
  for (const ship of run.duel.encounter.ships.filter(ship => ship.identity.side === eSide.Red)) {
    expect(Math.hypot(ship.helm.s.pos.x, ship.helm.s.pos.y)).toBeGreaterThan(SECTOR_TUNING.baseSafe_km);
  }
  // P2: the encounter's near edge is beyond the quiet radius of the base and of the mark.
  expect(near({ x: 0, y: 0 })).toBeGreaterThanOrEqual(12_000);
  expect(near(mark)).toBeGreaterThanOrEqual(9_000);
});

test('passing the mark at speed completes it; the RECON point, then the HUNT, follow one at a time', () => {
  const run = createSectorRun(undefined, 4);
  const mark = openMissions(run)[0];
  // The flight state is replaced every step: set it through the helm each time.
  const helm = run.duel.player.helm;
  helm.s.pos = { x: mark.point!.x + 100, y: mark.point!.y };
  helm.s.vel = { x: 3, y: 0 };
  advanceSectorFrame(run, SECOND);
  expect(mark.status).toBe('done');
  const recon = openMissions(run)[0];
  expect(recon.kind).toBe(eMissionKind.Recon);
  expect(recon.net).toBeUndefined();
  const zone = run.orders[0];
  expect(Math.hypot(recon.point!.x - zone.point!.x, recon.point!.y - zone.point!.y)).toBeCloseTo(SECTOR_TUNING.opening.recon_km, 0);
  expect(run.bulletins.map(b => b.text)).toEqual(expect.arrayContaining(['TASK COMPLETE: NAVIGATE TO MARK 1', 'NEW ORDERS: 1 TASK']));
  helm.s.pos = { x: recon.point!.x + 100, y: recon.point!.y };
  advanceSectorFrame(run, SECOND);
  expect(recon.status).toBe('done');
  expect(run.orders).toHaveLength(0);
  expect(openMissions(run).map(m => m.kind)).toEqual([eMissionKind.Hunt]);
});

test('heading straight for the zone lets the navigation order lapse quietly', () => {
  const run = createSectorRun(undefined, 4);
  const zone = run.orders[1];
  run.duel.player.helm.s.pos = { x: zone.point!.x * 0.9, y: zone.point!.y * 0.9 };
  advanceSectorFrame(run, SECOND);
  expect(run.missions.map(m => m.kind)).toEqual([eMissionKind.Hunt]);
  expect(run.bulletins.some(b => b.text.startsWith('TASK FAILED'))).toBe(false);
});

test('the same seed gives the same sector', () => {
  const a = createSectorRun(undefined, 9);
  const b = createSectorRun(undefined, 9);
  for (const run of [a, b]) advanceSectorFrame(run, 2 * SECOND);
  expect(a.duel.encounter.ships.map(ship => ship.helm.s.pos)).toEqual(b.duel.encounter.ships.map(ship => ship.helm.s.pos));
});

test('a new game advances one game second in one simulation step by default', () => {
  const run = createRun();
  advanceSectorFrame(run, 1);
  expect(run.survived_s).toBe(1);
  expect(run.duel.player.helm.timeTicks * SIM_DT).toBe(1);
});

test('switching step in flight keeps elapsed time and still triggers the next director update', () => {
  const run = createSectorRun(undefined, 9);
  const { player, encounter } = run.duel;
  run.nextNeutral_s = 1;
  advanceSectorFrame(run, SECOND / 2);
  const state = player.helm.s;
  setSectorSimulationRate(run, 1);
  expect(player.helm.s).toBe(state);
  advanceSectorFrame(run, 1);
  expect(run.survived_s).toBe(1.5);
  expect(encounter.ships.filter(ship => ship.identity.side === eSide.Neutral)).toHaveLength(1);
  setSectorSimulationRate(run, 60);
  advanceSectorFrame(run, SECOND / 2);
  expect(run.survived_s).toBe(2);
  expect(encounter.tick).toBe(61);
});

test('clearing the first zone ends the round; the next round offers more tasks on rings farther out', () => {
  const run = createSectorRun(undefined, 2);
  for (const id of run.orders[1].targetIds!) destroy(run.duel.encounter.ships.find(ship => ship.id === id)!);
  advanceSectorFrame(run, SECOND);
  // The navigation order lapsed when its zone was cleared; the HUNT was issued and closed at once.
  const zone = run.missions.find(mission => mission.kind === eMissionKind.Hunt)!;
  expect(run.missions.some(mission => mission.kind === eMissionKind.Navigate)).toBe(false);
  expect(zone.status).toBe('done');
  const boats = SECTOR_TUNING.zones.boats;
  expect(run.kills).toBe(boats);
  expect(run.score).toBe(SECTOR_TUNING.rewards.zone + boats * (SECTOR_TUNING.rewards.boat + SECTOR_TUNING.killScorePerRankValue * RANK_VALUE.IV));
  expect(run.tier).toBe(1);
  expect(run.nextMission_s).toBeGreaterThan(0);
  expect(openMissions(run)).toHaveLength(0);
  run.nextMission_s = 0;
  advanceSectorFrame(run, SECOND);
  // Round two: one task per ring for two rings.
  expect(openMissions(run).filter(mission => ['hunt', 'destroy'].includes(mission.kind))).toHaveLength(2);
});

test('a Royal ship in distress calls SOS on the open radio: captains answer it and Kestrel hears it', () => {
  const run = createSectorRun(undefined, 5);
  const boat = run.duel.encounter.ships.find(ship => ship.identity.fleetClass === eFleetClass.Boat)!;
  // Far from New Khiva, so the searcher has no guard ship in sight to attack instead.
  run.duel.player.helm.s.pos = { x: -40_000, y: 0 };
  openMission(run, SECTOR_TUNING.missions.rings_km[0], 'searcher');
  advanceSectorFrame(run, SECOND);
  // A hit that leaves it at a quarter of its hull: critical damage, a distress.
  boat.units.hull.structure.condition = { status: eUnitStatus.Damaged, health: 0.25 };
  advanceSectorFrame(run, 10 * SECOND);
  // The commander heard it (a later contact report may have moved its last report since).
  expect(run.command.lastReport?.pos).toBeDefined();
  const searchers = run.command.groups.filter(group => group.role === eGroupRole.Hunter).map(group => run.duel.encounter.ships.find(ship => ship.id === group.leader)!);
  expect(searchers.length).toBeGreaterThan(0);
  expect(searchers.every(ship => (ship.controller as AiCaptain).currentOrder === 'recon')).toBe(true);
  expect(run.bulletins.some(entry => entry.report === eReport.Sos && entry.kind === 'sos')).toBe(true);
  // The SOS beacon stays on: Kestrel's ESM hears it with the caller's position and pennant.
  expect(boat.sosBeacon).toBe(true);
  const { player } = run.duel;
  expect(player.rwr.distress).toEqual([{ id: boat.id, pos: boat.helm.s.pos, label: `PB ${boat.identity.pennant}` }]);
  // Without the ESM receiver nothing is heard; a lost ship's beacon falls silent.
  player.units.avionics.esm.condition = { status: eUnitStatus.Offline, health: 0 };
  advanceSectorFrame(run, SECOND);
  expect(player.rwr.distress).toHaveLength(0);
  player.units.avionics.esm.condition = { status: eUnitStatus.Online, health: 1 };
  boat.units.hull.structure.condition = { status: eUnitStatus.Destroyed, health: 0 };
  advanceSectorFrame(run, SECOND);
  expect(player.rwr.distress).toHaveLength(0);
});

test('kills bring escalation: a Raven-led patrol is sent to the last fight', () => {
  const run = createSectorRun(undefined, 6);
  run.command.lastReport = { pos: { x: 1_000, y: 1_000 }, time: 0 };
  run.kills = SECTOR_TUNING.escalation.reinforcementFrom;
  advanceSectorFrame(run, SECOND);
  const division = openMissions(run).find(mission => mission.kind === eMissionKind.Strike)!;
  expect(division.title).toBe('Patrol reinforcements');
  const ships = division.targetIds!.map(id => run.duel.encounter.ships.find(ship => ship.id === id)!);
  expect(ships.map(ship => ship.identity.fleetClass)).toEqual([eFleetClass.PatrolShip, eFleetClass.Boat]);
  expect(division.reward).toBe(SECTOR_TUNING.rewards.patrolShip + SECTOR_TUNING.rewards.boat);
});

test('later independent searches commission Resolute rather than deferred convoy hulls', () => {
  const run = createSectorRun(undefined, 8);
  run.kills = SECTOR_TUNING.escalation.frigatesFrom;
  run.random = () => 0.99;
  openMission(run, SECTOR_TUNING.missions.rings_km[0], 'searcher');
  advanceSectorFrame(run, SECOND);
  const search = openMissions(run).find(mission => mission.kind === eMissionKind.Destroy)!;
  expect(search.targetIds).toHaveLength(1);
  expect(run.duel.encounter.ships.find(ship => ship.id === search.targetIds![0])!.blueprint.id).toBe('sentinel');
  expect(openMissions(run).some(mission => mission.kind === eMissionKind.Convoy)).toBe(false);
});

test('a civilian destroyed costs a fine; a destroyed Kestrel ends the run', () => {
  const run = createSectorRun();
  run.nextNeutral_s = 0;
  advanceSectorFrame(run, SECOND);
  const trader = run.duel.encounter.ships.find(ship => ship.identity.side === eSide.Neutral)!;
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
  const trader = encounter.ships.find(ship => ship.identity.side === eSide.Neutral)!;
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
    .toContain('W01 HIT NEUTRAL');
  expect(run.collateralHits).toBe(1);
  expect(run.score).toBe(-SECTOR_TUNING.collateralFine);
  expect(run.bulletins.at(-1)?.report).toBe(eReport.Fined);
  expect(run.bulletins.at(-1)?.text).toMatch(/^FLEET: FINE \d+, W01 HIT NEUTRAL$/);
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
  expect(requestService(run, eServiceKind.Supply)).toBe(true);
  // One at a time.
  expect(requestService(run, eServiceKind.Supply)).toBe(false);
  const service = run.services.supply!;
  expect(service.point.x).toBeCloseTo(10_000 - t.service.meet_km, 6);
  expect(service.due_s - now(run)).toBeCloseTo(t.service.supply.prep_s + (10_000 - t.service.meet_km) / t.service.tenderSpeed_kms, 6);
  expect(servicePoints(run).map((point) => point.label)).toEqual([expect.stringMatching(/^SUPPLY TENDER \d+ MIN$/)]);
  // The radio lists the tender under way with its countdown; idle services are not listed.
  expect(radioTimers(run)).toEqual([{ label: 'SUPPLY TENDER', state: 'ETA', until_s: service.due_s }]);
  // Near the base nothing is sent: Kestrel comes alongside instead.
  const near = createSectorRun(undefined, 4);
  near.duel.player.helm.s.pos = { x: t.service.meet_km - 1, y: 0 };
  expect(requestService(near, eServiceKind.Supply)).toBe(false);
  expect(near.services.supply).toBeUndefined();
  expect(near.bulletins.at(-1)!.report).toBe(eReport.ComeAlongside);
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
  expect(run.bulletins.at(-1)!.report).toBe(eReport.SupplyComplete);
});

test('a repair tender takes longer than a supply run and restores the hull and every system', () => {
  const t = SECTOR_TUNING;
  const run = createSectorRun(undefined, 4);
  const { player } = run.duel;
  player.helm.s.pos = { x: 5_000, y: 0 };
  player.helm.s.vel = { x: 0, y: 0 };
  player.weapons.hull = 40;
  player.units.avionics.radar.condition = { status: eUnitStatus.Offline, health: 0 };
  requestService(run, eServiceKind.Supply);
  requestService(run, eServiceKind.Repair);
  expect(t.service.repair.prep_s).toBeGreaterThan(t.service.supply.prep_s);
  expect(run.services.repair!.due_s).toBeGreaterThan(run.services.supply!.due_s);
  run.services.repair!.due_s = now(run);
  player.helm.s.pos = { ...run.services.repair!.point };
  advanceSectorFrame(run, SECOND);
  expect(run.services.repair).toBeUndefined();
  expect(player.weapons.hull).toBe(100);
  expect(player.units.avionics.radar.status).toBe('online');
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
  // The call goes out first, with who and where; the tug waits for Fleet Command's answer.
  expect(run.bulletins.at(-1)).toMatchObject({ report: eReport.Sos, kind: 'sos', text: expect.stringMatching(/^SOS BUREVESTNIK \(.+\) \(2,000, -3,000\)$/) });
  expect(player.transponder.on).toBe(true);
  // A second press does nothing while the beacon is on.
  const sos = run.sos!;
  sendSos(run);
  expect(run.sos).toBe(sos);
  // The answer takes longer the farther out the call comes from.
  expect(sos.reply_s - now(run)).toBeCloseTo(t.service.replyBase_s + t.service.replyPer1000km_s * Math.hypot(2_000, 3_000) / 1_000, 6);
  expect(radioTimers(run)).toEqual([]);
  expect(tugMark(run)).toBeNull();
  advanceSectorFrame(run, SECOND);
  expect(run.command.lastReport?.pos.x).toBeCloseTo(2_000, 0);
  expect(run.tugShipId).toBeNull();
  sos.reply_s = now(run);
  advanceSectorFrame(run, SECOND);
  expect(run.bulletins.at(-1)!.report).toBe(eReport.TugSent);
  // The tug covers the distance in Kestrel's drifting frame at the tender speed.
  expect(sos.due_s - sos.launched_s).toBeCloseTo(Math.hypot(sos.offset.x, sos.offset.y) / t.service.tenderSpeed_kms, 6);
  expect(Math.hypot(sos.offset.x, sos.offset.y)).toBeCloseTo(Math.hypot(2_000, 3_000), -1);
  expect(radioTimers(run)).toEqual([{ label: 'TUG', state: 'ETA', until_s: sos.due_s }]);
  advanceSectorFrame(run, SECOND);
  // The tug is a ship on NAV, not a service point: a ship of ours in the encounter, transponder on.
  expect(tugMark(run)!.label).toMatch(/^TUG \d+ MIN$/);
  const tugShip = run.duel.encounter.ships.find((ship) => ship.id === run.tugShipId)!;
  expect(tugShip.identity.side).toBe('blue');
  expect(tugShip.transponder.on).toBe(true);
  expect(tugShip.helm.s.pos.x).toBeCloseTo(tugMark(run)!.pos.x, 3);
  expect(servicePoints(run).some((point) => point.label.startsWith('TUG'))).toBe(false);
  // The beacon repeats her position; the transponder stays on even if switched off.
  player.transponder.on = false;
  sos.lastCall_s -= t.service.beacon_s;
  advanceSectorFrame(run, SECOND);
  expect(player.transponder.on).toBe(true);
  // Fleet Command reads the call on its next step.
  advanceSectorFrame(run, SECOND);
  expect(run.command.lastReport?.pos.x).toBeGreaterThan(2_000);
  // The tug arrives wherever she has drifted: tanks full, beacon off, transponder as it was.
  // A destroyed unit: beyond the damage control party, so only the tug restores it.
  const drive = player.units.avionics.ew;
  drive.condition = { status: eUnitStatus.Destroyed, health: -1 };
  sos.due_s = now(run);
  advanceSectorFrame(run, SECOND);
  expect(run.sos).toBeNull();
  expect(player.helm.s.propellant).toBeCloseTo(run.propellantCapacity, 0);
  expect(player.transponder.on).toBe(false);
  expect(run.bulletins.at(-1)!.report).toBe(eReport.TugAlongsideRepair);
  // She is damaged: the tug stays alongside and repairs her on its timer.
  expect(run.tug?.phase).toBe('alongside');
  expect(tugMark(run)!.label).toMatch(/^TUG REPAIR \d+ MIN$/);
  expect(tugMark(run)!.pos).toEqual(player.helm.s.pos);
  expect(drive.health).toBe(-1);
  run.tug!.until_s = now(run);
  advanceSectorFrame(run, SECOND);
  expect(drive.condition).toEqual({ status: 'online', health: 1 });
  expect(run.bulletins.at(-1)!.report).toBe(eReport.TugRepairComplete);
  // Then it heads home to New Khiva, and is gone when it gets there.
  expect(run.tug?.phase).toBe('returning');
  expect(tugMark(run)!.label).toBe('TUG RTB');
  const before = Math.hypot(tugMark(run)!.pos.x - t.anchorage.x, tugMark(run)!.pos.y - t.anchorage.y);
  advanceSectorFrame(run, 60 * SECOND);
  expect(Math.hypot(tugMark(run)!.pos.x - t.anchorage.x, tugMark(run)!.pos.y - t.anchorage.y)).toBeLessThan(before);
  run.tug!.until_s = now(run);
  advanceSectorFrame(run, SECOND);
  expect(run.tug).toBeNull();
  expect(tugMark(run)).toBeNull();
  // Home: the tug ship leaves the encounter.
  expect(run.tugShipId).toBeNull();
  expect(run.duel.encounter.ships.some((ship) => ship.identity.name === 'Tug Bogatyr')).toBe(false);
});

test('a Royal ship that is only hit, not in distress, reports on the closed channel and sends no SOS', () => {
  const run = createSectorRun(undefined, 5);
  const boat = run.duel.encounter.ships.find(ship => ship.identity.fleetClass === eFleetClass.Boat)!;
  advanceSectorFrame(run, SECOND);
  boat.units.hull.structure.condition = { status: eUnitStatus.Damaged, health: 0.6 };
  advanceSectorFrame(run, 10 * SECOND);
  expect(boat.sosBeacon).toBe(false);
  expect(run.duel.player.rwr.distress).toHaveLength(0);
  expect(run.bulletins.some(entry => entry.kind === 'sos')).toBe(false);
});

test('New Khiva keeps a guard: Imperial corvettes on patrol round the base, formed by our Fleet Command', () => {
  const run = createSectorRun(undefined, 3);
  const guard = run.duel.encounter.ships.filter(ship => ship.identity.side === eSide.Blue && ship !== run.duel.player);
  expect(guard).toHaveLength(SECTOR_TUNING.guard.ships);
  for (const ship of guard) {
    expect(Math.hypot(ship.helm.s.pos.x - SECTOR_TUNING.anchorage.x, ship.helm.s.pos.y - SECTOR_TUNING.anchorage.y)).toBeLessThan(SECTOR_TUNING.guard.radius_km + 2 * SECTOR_TUNING.formationSpacing_km);
    expect(ship.identity.name.startsWith(run.duel.player.identity.name)).toBe(false);
  }
  const group = run.imperial.groupOf(guard[0].id)!;
  expect(group.role).toBe(eGroupRole.Patrol);
  expect(group.members).toEqual(guard.map(ship => ship.id));
  expect(run.imperial.groupOf(run.duel.player.id)).toBe(run.playerGroup);
});

test('every zone after the opening one lies beyond the far safe distance from New Khiva', () => {
  const run = createSectorRun(undefined, 9);
  for (let i = 0; i < 4; i++) openMission(run, SECTOR_TUNING.missions.rings_km[0], 'hunt');
  const zones = run.missions.filter(mission => mission.kind === eMissionKind.Hunt);
  expect(zones.length).toBeGreaterThan(1);
  for (const zone of zones.slice(1)) {
    expect(Math.hypot(zone.point!.x, zone.point!.y)).toBeGreaterThanOrEqual(SECTOR_TUNING.zoneSafe_km + SECTOR_TUNING.zones.radius_km - 1);
    // A squadron of Swifts: two to four.
    expect(zone.targetIds!.length).toBeGreaterThanOrEqual(2);
    expect(zone.targetIds!.length).toBeLessThanOrEqual(4);
  }
});

test('Kestrel calls on the fleet net as an AI captain does, and Fleet Command orders her group', () => {
  const run = createSectorRun(undefined, 2);
  const player = run.duel.player;
  const lines = () => run.bulletins.map(line => line.text);
  // READY with no fresh enemy report: a datum search round her, as a COMM task.
  expect(radioCall(run, eRadioCall.Ready)).toBe(true);
  advanceSectorFrame(run, SECOND);
  expect(lines()).toContain(`${player.identity.name.toUpperCase()}: READY (0, 0)`);
  expect(lines().some(text => text.startsWith(`FLEET: ${player.identity.name.toUpperCase()}, PATROL`))).toBe(true);
  const search = openMissions(run).find(mission => mission.kind === eMissionKind.Patrol)!;
  expect(search.route).toHaveLength(COMMAND_TUNING.searchPoints + 1);
  // Patrolling, she is a free hunter: a contact on the net sends her to attack it.
  run.imperial.inbox.push({ kind: 'contact', from: 999, time: 1, pos: { x: 5_000, y: 0 }, uncertainty: 10, track: 1 });
  advanceSectorFrame(run, SECOND);
  expect(openMissions(run).some(mission => mission.kind === eMissionKind.Patrol)).toBe(false);
  const attack = openMissions(run).find(mission => mission.kind === eMissionKind.Attack)!;
  expect(attack.point).toEqual({ x: 5_000, y: 0 });
  // A call that changes no order is acknowledged.
  expect(radioCall(run, eRadioCall.Damage)).toBe(true);
  advanceSectorFrame(run, SECOND);
  expect(lines()).toContain(`FLEET: ${player.identity.name.toUpperCase()}, ROGER`);
  // CONTACT needs a selected track with a position.
  expect(radioCall(run, eRadioCall.Contact, null)).toBe(false);
  // Out of torpedoes: recalled home. Arriving there completes the RTB.
  for (const type of Object.keys(player.weapons.stores) as (keyof typeof player.weapons.stores)[]) player.weapons.stores[type] = 0;
  for (const tube of player.weapons.tubes) tube.loaded = null;
  expect(radioCall(run, eRadioCall.Winchester)).toBe(true);
  advanceSectorFrame(run, SECOND);
  expect(lines()).toContain(`FLEET: ${player.identity.name.toUpperCase()}, RTB`);
  expect(openMissions(run).some(mission => mission.kind === eMissionKind.Attack)).toBe(false);
  // She is at New Khiva already: the RTB is done at once.
  expect(run.missions.find(mission => mission.kind === eMissionKind.Rtb)?.status).toBe('done');
});

test('the opening patrol lies toward the nearest Royal outpost, its home', () => {
  for (const seed of [1, 4, 11, 23]) {
    const run = createSectorRun(undefined, seed);
    const outpost = run.map.bases.filter(base => base.side === eSide.Red)
      .sort((a, b) => Math.hypot(a.pos.x, a.pos.y) - Math.hypot(b.pos.x, b.pos.y))[0];
    const zone = run.orders.find(order => order.kind === eMissionKind.Hunt)!.point!;
    const off = Math.atan2(zone.y, zone.x) - Math.atan2(outpost.pos.y, outpost.pos.x);
    expect(Math.abs(Math.atan2(Math.sin(off), Math.cos(off)))).toBeLessThanOrEqual(SECTOR_TUNING.opening.line_rad / 2 + 1e-9);
  }
});

test('a garrison wakes as Kestrel nears its base, patrols round it and goes home when she leaves', () => {
  const run = createSectorRun(undefined, 4);
  const g = SECTOR_TUNING.garrison;
  const base = run.map.bases.find(b => b.side === eSide.Red && b.garrison.length > 0 && b.kind === 'outpost')!;
  const before = base.garrison.map(group => group.length);
  // No garrison at the start: every Royal base lies beyond the wake distance of New Khiva.
  advanceSectorFrame(run, SECOND);
  expect(run.garrisons).toHaveLength(0);
  const toBase = Math.atan2(base.pos.y, base.pos.x);
  const r = Math.hypot(base.pos.x, base.pos.y);
  run.duel.player.helm.s.pos = { x: Math.cos(toBase) * (r - g.wake_km + 1_000), y: Math.sin(toBase) * (r - g.wake_km + 1_000) };
  advanceSectorFrame(run, SECOND);
  expect(run.garrisons.length).toBeGreaterThan(0);
  const { group } = run.garrisons[0];
  expect(group.role).toBe(eGroupRole.Patrol);
  for (const id of group.members) {
    const ship = run.duel.encounter.ships.find(s => s.id === id)!;
    expect(Math.hypot(ship.helm.s.pos.x - base.pos.x, ship.helm.s.pos.y - base.pos.y)).toBeLessThan(1_000);
  }
  expect(base.garrison.length).toBe(before.length - run.garrisons.filter(e => e.base === base).length);
  // Kestrel leaves: the untouched group goes back into the garrison, its ships out of the encounter.
  run.duel.player.helm.s.pos = { x: 0, y: 0 };
  advanceSectorFrame(run, SECOND);
  expect(run.garrisons.filter(e => e.base === base)).toHaveLength(0);
  expect(base.garrison.map(group => group.length).sort()).toEqual([...before].sort());
  for (const id of group.members) expect(run.duel.encounter.ships.some(s => s.id === id)).toBe(false);
});

test('a lane trader starts on the trade lane nearest Kestrel', () => {
  const run = createSectorRun(undefined, 6);
  const lane = run.map.lanes[0];
  const a = run.map.bases[lane.from].pos;
  const b = run.map.bases[lane.to].pos;
  run.duel.player.helm.s.pos = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  run.nextNeutral_s = 0;
  advanceSectorFrame(run, SECOND);
  const trader = run.duel.encounter.ships.find(ship => ship.identity.side === eSide.Neutral)!;
  const p = trader.helm.s.pos;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const k = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy);
  expect(k).toBeGreaterThanOrEqual(0);
  expect(k).toBeLessThanOrEqual(1);
  expect(Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / Math.hypot(dx, dy)).toBeLessThan(50);
  const half = Math.hypot(dx, dy) / 2;
  expect(Math.abs(Math.hypot(p.x - (a.x + b.x) / 2, p.y - (a.y + b.y) / 2) - SECTOR_TUNING.trade.lead_km)).toBeLessThan(Math.min(half, 100));
});
