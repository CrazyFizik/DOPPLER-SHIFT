// The sector run: a roguelike hunt. Kestrel of the Imperial Fleet starts alone at Arrival
// Anchorage in an open sector and raids the Royal Fleet until it is lost. A director keeps the
// sector alive and answers the player:
//
//   Tasks           in rounds. The run opens with a lesson: the nearest hunting zone, one patrol
//                   boat, one bearing to follow, so the first fight comes at once. When every main
//                   task of a round is closed, the director offers the next round: several tasks
//                   on rings at different distances, each kind weighed by roulette (a hunting zone
//                   always; a lone searcher from the first round; a convoy from the second). Each
//                   round has more tasks, farther out and heavier than the last.
//   Searchers       lone corvettes (later frigates, cruisers) roam far out. The Royal Fleet's
//                   commander (fleetCommand.ts) hears its captains' reports and SOS calls and sends
//                   them where the enemy was last reported.
//   Convoys         colliers escorted by destroyers cross the sector; COMM posts the route.
//   Escalation      every few kills the fleet sends more: destroyer divisions to the last fight, then
//                   battle groups around a battlecruiser, then the full fleet.
//   Traders         neutral traffic crosses now and then. Weapons are free, but a civilian destroyed
//                   costs the run a fine.
//
// Kestrel restocks slowly while it holds station at the anchorage. Everything here is seeded.
import { crossedInterval, DEFAULT_GAME_RATE, type SimulationRate } from '../sim/clock';
import { CRUISE_TUNING } from '../sim/ai/cruise';
import { AiCaptain } from '../sim/ai/hunter';
import { LaneTraffic } from '../sim/ai/traffic';
import { TRADER_BLUEPRINT } from '../sim/blueprints';
import { fleetCombatProject, fleetProject } from '../sim/fleetBlueprints';
import { FleetCommand } from '../sim/ai/fleetCommand';
import { roulette } from '../sim/ai/stateMachine/roulette';
import { NameRegistry, sizeTag } from '../sim/shipNames';
import { massBudget } from '../sim/blueprints';
import { createRng } from '../sim/rng';
import { createDefaultFlight, setFlightStep, type FlightState } from '../sim/ship/flightState';
import { FACTIONS, FLEET_CLASSES, RANK_VALUE, trackRelation } from '../sim/ship/registry';
import { createSpaceShip, type Controller, type SpaceShip, pdsAmmo, stockPds } from '../sim/ship/spaceShip';
import { needsRepair, repairShip } from '../sim/ship/damage';
import { SENSOR_TUNING } from '../sim/sensors/tuning';
import { fromAngle, add, type Vec2 } from '../sim/vec';
import { TORPEDO_TYPES, type TorpedoType } from '../sim/weapons/torpedoBlueprints';
import { encounterTime, stepEncounter } from '../sim/ship/encounter';
import { createOpenDuel, type HunterDuel } from './hunterDuel';
import { sectorEnvironment } from './sandboxScene';
import { eCombatSlot, eNavy, eNameStyle, eRank, eSide, eRelation, eFleetClass } from '../sim/ship/enums';
import { eGroupRole } from '../sim/ai/enums';
import { eDuelStatus, eServiceKind, eMissionKind, eMissionStatus } from './enums';

export const SECTOR_TUNING = {
  anchorage: { x: 0, y: 0 },
  /** Kestrel restocks inside this radius, slower than this, km and km/s. */
  dockRadius_km: 500,
  dockSpeed_kms: 0.3,
  /** One torpedo, one chaff kit per interval; PDC seconds and propellant fraction per game second. */
  resupply: { torpedo_s: 120, chaff_s: 300, pdcPerSecond: 0.2, propellantPerSecond: 1 / 1_200 },
  /**
   * Services Fleet Command sends on request from COMM. A tender loads at the anchorage for the
   * service's `prep_s` (a repair crew takes longer than a supply load), then sails at
   * `tenderSpeed_kms` to a rendezvous `meet_km` from Kestrel on the line to the anchorage, so the
   * wait grows with the distance from the fleet's base. Nearer the base than `meet_km` nothing is
   * sent: Kestrel comes alongside the base instead. At the rendezvous it serves Kestrel inside the dock radius at dock speed, as the
   * anchorage does. Speed: the farthest task ring (18,000 km) lies five hours out, about five
   * minutes at x60. Meeting point: two dock radii out, so Kestrel moves to meet it.
   */
  service: {
    [eServiceKind.Supply]: { prep_s: 1_800 },
    [eServiceKind.Repair]: { prep_s: 3_600 },
    tenderSpeed_kms: 1,
    meet_km: 1_000,
    /**
     * SOS: the beacon keeps the transponder on and repeats Kestrel's position on the open channel
     * every `beacon_s` (the tracker's coasting time, so every listener's track of her stays held)
     * until a tug reaches her. The tug stands by at the anchorage (no loading time), matches her
     * drift and closes at the tender speed: the one way home for a ship with no propellant.
     */
    beacon_s: SENSOR_TUNING.tracker.coast_s,
    /**
     * Alongside, the tug's crew patches Kestrel up: half an hour, half the repair tender's hour of
     * preparation (the tug brings no yard, only hands and spares). Then it heads home at the
     * tender speed.
     */
    tugRepair_s: 1_800,
  },
  /**
   * Hunting zones: how many at the start, how far out (km), their radius, the boats in each, and
   * how long after a zone is cleared the next one is reported (s).
   */
  /** The lesson zone is the nearest; zone radius; boats per zone at most; a patrol ship leads from this round. */
  zones: { lesson_km: [3_000, 5_000], radius_km: 1_500, maxBoats: 4, patrolShipFrom: 3 },
  /**
   * Rounds: the next comes `next_s` after the last main task of a round closes. A round offers one
   * task per ring (nearest first), as many as the round number allows. Each round (the tier)
   * carries the rings out by `growth` of their base and adds a boat every two rounds. Roulette
   * weights per kind, and the round from which a kind is offered.
   */
  missions: {
    next_s: 1_800, growth: 0.25, rings_km: [[5_000, 8_000], [8_000, 12_000], [12_000, 18_000]],
    weights: { hunt: 2, searcher: 1, convoy: 1 }, searcherFrom: 1, convoyFrom: 2,
    /** Clustered tasks lie within this angle of the round's bearing, rad: a sector a zone wide at the near ring. */
    clusterSpread_rad: 0.5,
  },
  /** Boats keep this far apart in a formation, km. */
  formationSpacing_km: 60,
  /** Searchers: how many to start with, how far out, how wide they roam (km). */
  searchers: { roam_km: 12_000 },
  /** Convoys: first and interval (s), how far from Kestrel they start and end, closest pass (km). */
  convoy: { reach_km: 15_000, colliers: 2, escorts: 2 },
  /** Neutral traffic. */
  neutralFirst_s: 1_800,
  neutralInterval_s: 5_400,
  neutralsMax: 2,
  neutralLane_km: 16_000,
  laneStep_km: 600,
  /**
   * Escalation by Royal Fleet kills: frigates join the search from `frigatesFrom`, cruisers from
   * `cruisersFrom`; a destroyer division
   * every `divisionEvery` kills from `divisionFrom`; a strike group every `strikeEvery` from
   * `strikeFrom`; the full fleet from `fleetFrom`.
   */
  escalation: {
    frigatesFrom: 3, cruisersFrom: 8,
    divisionFrom: 4, divisionEvery: 4, divisionSize: 3,
    strikeFrom: 8, strikeEvery: 8, fleetFrom: 14,
    arrival_km: 20_000,
  },
  /** Ships farther than this from Kestrel and in no open task leave the sector; wrecks after `wreck_s`. */
  cull_km: 60_000,
  wreck_s: 3_600,
  /** No more ships than this in the encounter (wrecks count): sensor cost grows with n². */
  shipsMax: 22,
  /** Score for each Royal Fleet kill by class, for tasks, and the fine for a civilian destroyed. */
  /** Score for a Royal Fleet kill, per rank value (registry.ts RANK_VALUE: IV 1, III 2, II 4, I 8). */
  killScorePerRankValue: 100,
  rewards: { zone: 200, convoy: 600, strike: 800, identify: 100 },
  civilianFine: 500,
  /** Fine for each non-hostile ship our torpedo bursts strike, and a warning letter every so many. */
  collateralFine: 100,
  collateralWarningEvery: 5,
} as const;

export interface Mission {
  id: number;
  kind: eMissionKind;
  title: string;
  detail: string;
  status: eMissionStatus;
  reward: number;
  posted_s: number;
  closed_s?: number;
  deadline_s?: number;
  targetId?: number;
  /** Every ship the task is about (a zone's boats, a convoy's colliers, a group). */
  targetIds?: number[];
  /** Where the task is: a zone's centre, a convoy's crossing point. Marked on the plot. */
  point?: Vec2;
  radius_km?: number;
  /** A reported route (a convoy's), marked on the plot. */
  route?: Vec2[];
  /** Short label for the plot marker. */
  marker?: string;
  held_s?: number;
}

interface Convoy {
  mission: number;
  colliers: number[];
  escorts: number[];
  end: Vec2;
}

export interface SectorRun {
  duel: HunterDuel;
  simulationRate: SimulationRate;
  seed: number;
  random: () => number;
  missions: Mission[];
  nextMissionId: number;
  nextShipId: number;
  nextRedHull: number;
  nextNeutralHull: number;
  /** Ship names handed out in this run (shipNames.ts): never twice, so a name keys a ship. */
  names: NameRegistry;
  /** The Royal Fleet's commander: its captains' reports and its orders. */
  command: FleetCommand;
  /** Ships whose SOS the director has passed on to Kestrel's radio log. */
  sosLogged: Set<number>;
  zonesOpened: number;
  /** Rounds done: how many tasks the next round offers, how far out and how heavy. */
  tier: number;
  /** When the director offers the next round. */
  nextMission_s: number;
  nextNeutral_s: number;
  /** Kills at which the next division and strike group come. */
  nextDivisionAt: number;
  nextStrikeAt: number;
  fleetSent: boolean;
  /** When each ship was destroyed. */
  wreckedAt: Map<number, number>;
  convoys: Convoy[];
  /** Resupply clocks, game seconds of docking accumulated. */
  torpedoClock_s: number;
  chaffClock_s: number;
  propellantCapacity: number;
  docked: boolean;
  score: number;
  kills: number;
  civiliansLost: number;
  /** Ship ids already counted as kills or civilian losses. */
  counted: Set<number>;
  over: boolean;
  survived_s: number;
  /** Things the director said, for COMM: newest last. */
  bulletins: { time: number; text: string; kind?: 'sos' }[];
  /** Tenders Fleet Command has sent on request, by service. */
  services: Partial<Record<eServiceKind, Service>>;
  /** The SOS beacon and the tug it called, while they last. */
  sos: Sos | null;
  /** The tug after it reached Kestrel: repairing alongside, then heading home. */
  tug: Tug | null;
  /** The tug as a ship in the encounter (sensors track it, IFF answers), while it is out. */
  tugShipId: number | null;
  /** Non-hostile ships struck by our torpedo bursts. */
  collateralHits: number;
  /** The last combat report of ours the director has read. */
  lastReportId: number;
  /** Letters from Fleet Command for the COMM inbox: newest last. */
  letters: Letter[];
}

/** A tender on its way to, or waiting at, a rendezvous. */
export interface Service {
  kind: eServiceKind;
  point: Vec2;
  requested_s: number;
  /** When the tender reaches the rendezvous. */
  due_s: number;
  waiting: boolean;
}

/**
 * An SOS: the beacon is on, and a tug that left the anchorage at `launched_s` reaches the ship at
 * `due_s`. It flies in the ship's drifting frame, so in that frame it covers `offset` (anchorage
 * minus ship, at launch) at the tender speed.
 */
export interface Sos {
  sent_s: number;
  lastCall_s: number;
  launched_s: number;
  due_s: number;
  offset: Vec2;
  /** The transponder setting before the beacon forced it on. */
  transponder: boolean;
}

/**
 * The tug once it has reached Kestrel: alongside until `until_s` (repairs), then returning from
 * `from` to the anchorage, arriving at `until_s`.
 */
export interface Tug {
  phase: 'alongside' | 'returning';
  started_s: number;
  until_s: number;
  from: Vec2;
}

export interface Letter {
  id: number;
  time: number;
  title: string;
  body: string[];
}

/**
 * A wandering chain of close waypoints from `from` toward `to`: legs of `step` km, each turned by
 * up to `jitter` radians off the line to the goal, then the goal itself.
 */
export function wanderRoute(from: Vec2, to: Vec2, random: () => number, step: number, jitter: number): Vec2[] {
  const points: Vec2[] = [];
  let at = from;
  for (let i = 0; i < 200 && Math.hypot(to.x - at.x, to.y - at.y) > step; i++) {
    const heading = Math.atan2(to.y - at.y, to.x - at.x) + jitter * (2 * random() - 1);
    at = add(at, fromAngle(heading, step));
    points.push(at);
  }
  points.push({ ...to });
  return points;
}

/** A 32-bit mix of two integers, for per-ship random streams. */
function mix(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ b;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function time(run: SectorRun): number {
  return encounterTime(run.duel.encounter);
}

function between(random: () => number, [low, high]: readonly [number, number]): number {
  return low + (high - low) * random();
}

const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const where = (p: Vec2) => `${Math.round(p.x).toLocaleString('en-US')}, ${Math.round(p.y).toLocaleString('en-US')}`;
const playerPos = (run: SectorRun) => run.duel.player.helm.s.pos;
const live = (ship: SpaceShip) => !ship.weapons.destroyed;
const ZONE_NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima'];

function label(ship: SpaceShip): string {
  return `${ship.identity.name} (${FLEET_CLASSES[ship.identity.fleetClass].prefix} ${ship.identity.pennant})`;
}

function post(run: SectorRun, mission: Omit<Mission, 'id' | 'status' | 'posted_s'>): Mission {
  const posted: Mission = { ...mission, id: run.nextMissionId++, status: eMissionStatus.Open, posted_s: time(run) };
  run.missions.push(posted);
  return posted;
}

function bulletin(run: SectorRun, text: string, kind?: 'sos'): void {
  run.bulletins.push({ time: time(run), text, ...(kind ? { kind } : {}) });
  if (run.bulletins.length > 40) run.bulletins.shift();
}

function room(run: SectorRun, ships: number): boolean {
  return run.duel.encounter.ships.length + ships <= SECTOR_TUNING.shipsMax;
}

type FormationSlot = eCombatSlot | eFleetClass.PatrolShip | eFleetClass.Auxiliary;

/** Fill the requested place in the formation. The selected design supplies the ship's exact type. */
function royalShip(run: SectorRun, slot: FormationSlot, pos: Vec2, controller: (id: number) => Controller): SpaceShip {
  const id = run.nextShipId++;
  const hullNumber = run.nextRedHull++;
  const serial = 1 + mix(run.seed, hullNumber);
  const blueprint = slot === eFleetClass.PatrolShip || slot === eFleetClass.Auxiliary
    ? fleetProject(eNavy.Royal, slot, serial)
    : fleetCombatProject(eNavy.Royal, slot, serial);
  // The Royal Fleet sails under the English names of the ship's size group.
  const name = `HMS ${run.names.draw(eNameStyle.English, sizeTag(massBudget(blueprint).wet, FLEET_CLASSES[blueprint.fleetClass].hull), id)}`;
  const ship = createSpaceShip(id, { side: eSide.Red, hullNumber, name, blueprint }, controller(id));
  ship.helm.s.pos = { ...pos };
  // EMCON: the Royal Fleet sails with open transponders off. Its secure IFF answers its own ships
  // only, so Kestrel must identify each one piece by piece (sensor-model 7.6). Convoys are the
  // exception: they sail as traffic, transponders on, until they sense a threat (goDark).
  ship.transponder.on = false;
  run.duel.encounter.ships.push(ship);
  return ship;
}

const captain = (run: SectorRun, route: readonly Vec2[], patrolSpeed_kms?: number) =>
  (id: number) => new AiCaptain(route, 0, mix(run.seed, id), { patrolSpeed_kms });

/** Waypoints inside a circle, for a zone patrol or a search. */
function areaRoute(random: () => number, center: Vec2, radius: number, points: number): Vec2[] {
  return Array.from({ length: points }, () => add(center, fromAngle(2 * Math.PI * random(), radius * Math.sqrt(random()))));
}

/**
 * A formation for the commander: ships placed on their stations around the route's start (the
 * first ship leads, or the guarded ship does), then formed into one group with one order.
 */
function formation(run: SectorRun, slots: readonly FormationSlot[], route: readonly Vec2[], role: eGroupRole,
  task: Parameters<FleetCommand['form']>[2], speed?: number, guarded?: SpaceShip): SpaceShip[] {
  const spacing = SECTOR_TUNING.formationSpacing_km;
  const stationCount = slots.length + (guarded ? 1 : 0);
  const offsets: Vec2[] = [];
  const ships = slots.map((kind, slot) => {
    const index = slot + (guarded ? 1 : 0);
    const offset = index === 0 ? { x: 0, y: 0 } : fromAngle(2 * Math.PI * index / stationCount, spacing * Math.ceil(index / 2));
    offsets.push(offset);
    return royalShip(run, kind, add(route[0], offset), captain(run, route, speed));
  });
  run.command.form(ships, role, task, offsets, guarded);
  return ships;
}

// ── Hunting zones ─────────────────────────────────────────────────────────────────────────────

function openZone(run: SectorRun, center: Vec2): void {
  const t = SECTOR_TUNING;
  const boats = Math.min(t.zones.maxBoats, 1 + Math.floor(run.tier / 2));
  const slots: FormationSlot[] = [...(run.tier >= t.zones.patrolShipFrom ? [eFleetClass.PatrolShip] as const : []), ...Array.from({ length: boats }, () => eCombatSlot.SmallCraft)];
  if (!room(run, slots.length)) return;
  const name = ZONE_NAMES[run.zonesOpened++ % ZONE_NAMES.length];
  const route = areaRoute(run.random, center, t.zones.radius_km, 4);
  const group = formation(run, slots, route, eGroupRole.Patrol, { kind: 'patrol', route, speed_kms: CRUISE_TUNING.patrol_kms });
  post(run, {
    kind: eMissionKind.Hunt, title: `Hunting zone ${name}`, marker: `ZONE ${name.toUpperCase()}`,
    detail: `Royal patrols operate within a ${t.zones.radius_km.toLocaleString('en-US')} km radius of (${where(center)}) km. `
      + `Destroy ${group.map(label).join(', ')}.`,
    reward: t.rewards.zone, targetIds: group.map((ship) => ship.id), point: { ...center }, radius_km: t.zones.radius_km,
  });
}

/** How far out the tasks are now: the base distance carried out by the tier. */
function reach(run: SectorRun): number {
  return 1 + SECTOR_TUNING.missions.growth * run.tier;
}

type Band = readonly [number, number];

/**
 * A point `band` away from `from` (the band carried out by the round, but never past the far
 * ring's outer edge), toward `bearing` if given, else in a random direction.
 */
function placed(run: SectorRun, from: Vec2, band: Band, bearing?: number): Vec2 {
  const rings = SECTOR_TUNING.missions.rings_km;
  const distance = Math.min(rings[rings.length - 1][1], reach(run) * between(run.random, band));
  return add(from, fromAngle(bearing ?? 2 * Math.PI * run.random(), distance));
}

// ── Searchers, divisions, strike groups ───────────────────────────────────────────────────────

function searcherSlot(run: SectorRun): eCombatSlot {
  const e = SECTOR_TUNING.escalation;
  const pool: eCombatSlot[] = [eCombatSlot.Corvette];
  if (run.kills >= e.frigatesFrom) pool.push(eCombatSlot.Frigate);
  if (run.kills >= e.cruisersFrom) pool.push(eCombatSlot.Cruiser);
  return pool[Math.floor(run.random() * pool.length)];
}

function spawnSearcher(run: SectorRun, band: Band, bearing?: number): void {
  const t = SECTOR_TUNING;
  if (!room(run, 1)) return;
  const start = placed(run, playerPos(run), band, bearing);
  const route = [start, ...areaRoute(run.random, playerPos(run), t.searchers.roam_km, 6)];
  const ship = royalShip(run, searcherSlot(run), start, captain(run, route, CRUISE_TUNING.approach_kms));
  run.command.form([ship], eGroupRole.Hunter, { kind: 'patrol', route, speed_kms: CRUISE_TUNING.approach_kms });
  post(run, {
    kind: eMissionKind.Destroy, title: `Hunt ${label(ship)}`,
    detail: `Signals intelligence: a Royal ${FLEET_CLASSES[ship.identity.fleetClass].name.toLowerCase()} is searching for you, last placed near ${where(start)} km. Find it first.`,
    reward: t.rewards.strike, targetIds: [ship.id],
  });
}

/** A group sent at the last fight from far out: it flies there, then searches around it. */
function sendGroup(run: SectorRun, slots: FormationSlot[], what: string, reward: number): void {
  const e = SECTOR_TUNING.escalation;
  if (!room(run, slots.length)) return;
  const goal = run.command.lastReport?.pos ?? playerPos(run);
  const start = add(goal, fromAngle(2 * Math.PI * run.random(), e.arrival_km));
  const route = [start, ...areaRoute(run.random, goal, SECTOR_TUNING.zones.radius_km * 2, 4)];
  const group = formation(run, slots, route, eGroupRole.Hunter, { kind: 'attack', point: goal }, CRUISE_TUNING.approach_kms);
  post(run, {
    kind: eMissionKind.Strike, title: what, marker: what.toUpperCase(),
    detail: `${group.map(label).join(', ')}. Sent toward ${where(goal)} km, where the fleet last heard of you. Destroy them all, or stay out of their way.`,
    reward, targetIds: group.map((ship) => ship.id), point: { ...goal }, radius_km: SECTOR_TUNING.zones.radius_km * 2,
  });
  bulletin(run, `Royal Fleet: ${what.toLowerCase()} is under way toward ${where(goal)} km.`);
}

function escalate(run: SectorRun): void {
  const e = SECTOR_TUNING.escalation;
  if (run.kills >= run.nextDivisionAt) {
    run.nextDivisionAt += e.divisionEvery;
    sendGroup(run, Array.from({ length: e.divisionSize }, () => eCombatSlot.Destroyer), 'Destroyer division', SECTOR_TUNING.rewards.strike);
  }
  if (run.kills >= run.nextStrikeAt) {
    run.nextStrikeAt += e.strikeEvery;
    sendGroup(run, [eCombatSlot.Capital, eCombatSlot.Destroyer, eCombatSlot.Destroyer, eCombatSlot.SmallCraft, eCombatSlot.SmallCraft], 'Battle group', SECTOR_TUNING.rewards.strike * 2);
  }
  if (!run.fleetSent && run.kills >= e.fleetFrom) {
    run.fleetSent = true;
    sendGroup(run, [eCombatSlot.Capital, eCombatSlot.Cruiser, eCombatSlot.Frigate, eCombatSlot.Destroyer, eCombatSlot.Destroyer, eCombatSlot.Corvette, eFleetClass.PatrolShip, eCombatSlot.SmallCraft], 'Home Fleet', SECTOR_TUNING.rewards.strike * 4);
  }
}

// ── Convoys and traders ───────────────────────────────────────────────────────────────────────

function spawnConvoy(run: SectorRun, band: Band, bearing?: number): void {
  const c = SECTOR_TUNING.convoy;
  if (!room(run, c.colliers + c.escorts)) return;
  const here = playerPos(run);
  const pass = placed(run, here, band, bearing);
  const across = Math.atan2(pass.y - here.y, pass.x - here.x);
  const heading = across + Math.PI / 2;
  const start = add(pass, fromAngle(heading + Math.PI, c.reach_km));
  const end = add(pass, fromAngle(heading, c.reach_km));
  const speed = CRUISE_TUNING.trade_kms;
  const colliers = Array.from({ length: c.colliers }, (_, i) => {
    const offset = fromAngle(heading + Math.PI / 2, SECTOR_TUNING.formationSpacing_km * (i - (c.colliers - 1) / 2));
    return royalShip(run, eFleetClass.Auxiliary, add(start, offset),
      (id) => new LaneTraffic([add(start, offset), add(end, offset)], SECTOR_TUNING.laneStep_km / 10, createRng(mix(run.seed, id)), speed));
  });
  const escorts = formation(run, Array.from({ length: c.escorts }, () => eCombatSlot.Destroyer), [start, end], eGroupRole.Convoy,
    { kind: 'patrol', route: [end], speed_kms: speed }, speed, colliers[0]);
  const transit_s = 2 * c.reach_km / speed;
  const mission = post(run, {
    kind: eMissionKind.Convoy, title: `Convoy ${colliers[0].identity.pennant}`, marker: `CONVOY ${colliers[0].identity.pennant}`,
    detail: `${colliers.map(label).join(' and ')}, escorted by ${escorts.map(label).join(' and ')}, cross the sector from ${where(start)} to ${where(end)} km. `
      + 'Destroy the colliers before they get through.',
    reward: SECTOR_TUNING.rewards.convoy, targetIds: colliers.map((ship) => ship.id), route: [start, end], point: pass,
    deadline_s: time(run) + transit_s * 1.5,
  });
  for (const ship of [...colliers, ...escorts]) ship.transponder.on = true;
  run.convoys.push({ mission: mission.id, colliers: colliers.map((ship) => ship.id), escorts: escorts.map((ship) => ship.id), end });
  bulletin(run, `Intercepted signal: a Royal convoy is crossing the sector. Route on COMM and on the plot.`);
}

function spawnNeutral(run: SectorRun): void {
  const t = SECTOR_TUNING;
  if (!room(run, 1)) return;
  const angle = 2 * Math.PI * run.random();
  const from = add(playerPos(run), fromAngle(angle, t.neutralLane_km));
  const to = add(playerPos(run), fromAngle(angle + Math.PI + (run.random() - 0.5), t.neutralLane_km));
  const id = run.nextShipId++;
  const ship = createSpaceShip(id, { side: eSide.Neutral, hullNumber: run.nextNeutralHull++, name: 'Lane Trader', blueprint: TRADER_BLUEPRINT },
    new LaneTraffic([from, to], t.laneStep_km / 10, createRng(mix(run.seed, id))));
  ship.helm.s.pos = { ...from };
  stockPds(ship, 0);
  run.duel.encounter.ships.push(ship);
  // Half the traders arrive unidentified on purpose: someone has to look at them.
  if (run.random() < 0.5) {
    post(run, { kind: eMissionKind.Identify, title: 'Identify the contact entering the sector',
      detail: `An unannounced hull is crossing the sector. Get an IFF reply or a declaration from it before anyone fires: ${FACTIONS[eSide.Neutral].name} pay no fines.`,
      reward: t.rewards.identify, targetId: ship.id });
  }
}

// ── The run ───────────────────────────────────────────────────────────────────────────────────

export function createSectorRun(flight: FlightState = createDefaultFlight(), seed = 1, simulationRate: SimulationRate = DEFAULT_GAME_RATE): SectorRun {
  const t = SECTOR_TUNING;
  const duel = createOpenDuel(flight, sectorEnvironment(mix(seed, 7) % 1_000_000));
  const run: SectorRun = {
    duel, simulationRate, seed, random: createRng(seed ^ 0x5eed), missions: [], nextMissionId: 1, nextShipId: 2, nextRedHull: 20, nextNeutralHull: 40,
    names: new NameRegistry(createRng(mix(seed, 77))), command: new FleetCommand(eSide.Red, fromAngle(2 * Math.PI * ((seed % 360) / 360), 70_000), createRng(mix(seed, 99))),
    sosLogged: new Set(), zonesOpened: 0, tier: 0, nextMission_s: Infinity,
    nextNeutral_s: t.neutralFirst_s, nextDivisionAt: t.escalation.divisionFrom, nextStrikeAt: t.escalation.strikeFrom, fleetSent: false,
    wreckedAt: new Map(), convoys: [],
    torpedoClock_s: 0, chaffClock_s: 0, propellantCapacity: duel.player.units.flight.tank.spec.capacity_t,
    docked: false, score: 0, kills: 0, civiliansLost: 0, counted: new Set(), over: false, survived_s: 0, bulletins: [],
    collateralHits: 0, lastReportId: 0, letters: [], services: {}, sos: null, tug: null, tugShipId: null,
  };
  // The lesson: the nearest zone, one boat, one bearing to follow.
  openZone(run, placed(run, t.anchorage, t.zones.lesson_km));
  for (const ship of duel.encounter.ships) setFlightStep(ship.helm, 1 / simulationRate);
  bulletin(run, `${run.duel.player.identity.name} of the ${FACTIONS[eSide.Blue].name} is on station at New Khiva. Hunting zones are on COMM and marked on the plot. `
    + 'Hold here, slow, to restock.');
  return run;
}

function identified(player: SpaceShip, targetId: number): boolean {
  return player.sensors.tracker.tracks.some(track => track.key === targetId
    && trackRelation(player.identity.side, track) !== eRelation.Unknown);
}

function resupply(run: SectorRun): void {
  const t = SECTOR_TUNING;
  const { player } = run.duel;
  const s = player.helm.s;
  const docked = distance(s.pos, t.anchorage) < t.dockRadius_km && Math.hypot(s.vel.x, s.vel.y) < t.dockSpeed_kms;
  if (docked && !run.docked) bulletin(run, 'Docked at New Khiva: restocking.');
  run.docked = docked;
  if (!docked) return;
  const w = player.weapons;
  // Torpedoes come back one at a time, the type furthest below its loadout first.
  const aboard = (type: TorpedoType) => w.stores[type] + w.tubes.filter((tube) => tube.loaded === type).length;
  const shortBy = (type: TorpedoType) => aboard(type) - (player.blueprint.loadout[type] ?? 0);
  const short = TORPEDO_TYPES.filter((type) => shortBy(type) < 0).sort((a, b) => shortBy(a) - shortBy(b))[0];
  if (short && (run.torpedoClock_s += 1) >= t.resupply.torpedo_s) {
    run.torpedoClock_s = 0;
    w.stores[short]++;
  }
  if (player.ew.chaff < player.blueprint.ew.decoyKits && (run.chaffClock_s += 1) >= t.resupply.chaff_s) {
    run.chaffClock_s = 0;
    player.ew.chaff++;
  }
  const pdsFull = player.blueprint.pds.mounts * player.blueprint.pds.magazine_s + player.blueprint.pds.reserve_s;
  stockPds(player, Math.min(pdsFull, pdsAmmo(player) + t.resupply.pdcPerSecond));
  s.propellant = Math.min(run.propellantCapacity, s.propellant + run.propellantCapacity * t.resupply.propellantPerSecond);
}

function close(run: SectorRun, mission: Mission, status: eMissionStatus, note: string): void {
  mission.status = status;
  mission.closed_s = time(run);
  if (status === eMissionStatus.Done) run.score += mission.reward;
  bulletin(run, `${status === eMissionStatus.Done ? 'Task complete' : 'Task failed'}: ${mission.title}. ${note}`);
}

/** Kills, civilian losses, and non-hostile ships our bursts struck. */
function account(run: SectorRun): void {
  const now = time(run);
  const t = SECTOR_TUNING;
  const player = run.duel.player;
  for (const report of run.duel.encounter.combatReports.get(player.id) ?? []) {
    if (report.id <= run.lastReportId) continue;
    run.lastReportId = report.id;
    if (report.kind !== 'collateral') continue;
    run.collateralHits++;
    run.score -= t.collateralFine;
    bulletin(run, `W${String(report.weapon).padStart(2, '0')} struck ${report.ship}, a non-hostile ship. `
      + `The ${FACTIONS[eSide.Blue].name} fines ${player.identity.name} ${t.collateralFine}.`);
    if (run.collateralHits % t.collateralWarningEvery === 0) {
      run.letters.push({
        id: run.letters.length + 1, time: now, title: 'Warning from Fleet Command',
        body: [
          `${player.identity.name}, your torpedoes have now struck ${run.collateralHits} ships that are not hostile to the ${FACTIONS[eSide.Blue].name}. `
            + `Each strike has been fined ${t.collateralFine}.`,
          'Identify before you fire, and mind who is inside the fragment field of a burst. Fleet Command is watching your conduct.',
        ],
      });
    }
  }
  for (const ship of run.duel.encounter.ships) {
    if (ship === run.duel.player) continue;
    if (ship.weapons.destroyed && !run.wreckedAt.has(ship.id)) run.wreckedAt.set(ship.id, now);
    if (!ship.weapons.destroyed || run.counted.has(ship.id)) continue;
    run.counted.add(ship.id);
    if (ship.identity.side === eSide.Red) {
      run.kills++;
      run.score += SECTOR_TUNING.killScorePerRankValue * RANK_VALUE[ship.identity.rank ?? eRank.IV];
      bulletin(run, `${label(ship)} destroyed.`);
    } else if (ship.identity.side === eSide.Neutral) {
      run.civiliansLost++;
      run.score -= SECTOR_TUNING.civilianFine;
      bulletin(run, `A civilian ship was destroyed. The ${FACTIONS[eSide.Blue].name} fines ${run.duel.player.identity.name} ${SECTOR_TUNING.civilianFine}.`);
    }
  }
}

function judge(run: SectorRun): void {
  const ships = run.duel.encounter.ships;
  const byId = (id: number | undefined) => ships.find(ship => ship.id === id);
  const destroyed = (id: number) => byId(id)?.weapons.destroyed ?? true;
  const now = time(run);
  for (const mission of run.missions) {
    if (mission.status !== eMissionStatus.Open) continue;
    if (mission.kind === eMissionKind.Hunt || mission.kind === eMissionKind.Strike || mission.kind === eMissionKind.Convoy || mission.kind === eMissionKind.Destroy) {
      const ids = mission.targetIds ?? [];
      const main = MAIN_TASKS.includes(mission.kind);
      if (ids.every(destroyed)) {
        close(run, mission, eMissionStatus.Done, mission.kind === eMissionKind.Hunt ? 'The zone is clear.' : 'All destroyed.');
      } else if (mission.deadline_s !== undefined && now > mission.deadline_s) {
        close(run, mission, eMissionStatus.Failed, 'It got through.');
      }
      // The round is over when its last main task closes: the next comes after a pause.
      if (main && mission.status !== eMissionStatus.Open && !run.missions.some((m) => m.status === eMissionStatus.Open && MAIN_TASKS.includes(m.kind))) {
        run.tier++;
        run.nextMission_s = now + SECTOR_TUNING.missions.next_s;
      }
    } else if (mission.kind === eMissionKind.Identify) {
      const target = byId(mission.targetId);
      if (!target) continue;
      if (identified(run.duel.player, target.id)) {
        close(run, mission, eMissionStatus.Done, `The contact is ${target.identity.side === eSide.Red ? 'hostile' : 'civilian'} ${target.identity.pennant}.`);
      } else if (target.weapons.destroyed) {
        close(run, mission, eMissionStatus.Failed, 'The contact was destroyed before anyone knew what it was.');
      }
    }
  }
}

/**
 * A convoy goes dark together: once any of its ships has switched its transponder off (an escort
 * that sensed a threat), the colliers and the other escorts follow on the convoy net.
 */
function goDark(run: SectorRun): void {
  for (const convoy of run.convoys) {
    const ships = [...convoy.colliers, ...convoy.escorts].map((id) => run.duel.encounter.ships.find((s) => s.id === id)).filter((s) => s && live(s)) as SpaceShip[];
    if (ships.some((ship) => !ship.transponder.on)) for (const ship of ships) ship.transponder.on = false;
  }
}

/** Convoys that reach the end of their route leave the sector; so do ships far away, and old wrecks. */
function cull(run: SectorRun): void {
  const now = time(run);
  const here = playerPos(run);
  const gone = new Set<number>();
  for (const convoy of run.convoys) {
    for (const id of convoy.colliers) {
      const ship = run.duel.encounter.ships.find((s) => s.id === id);
      if (ship && live(ship) && distance(ship.helm.s.pos, convoy.end) < SECTOR_TUNING.zones.radius_km) gone.add(id);
    }
    const mission = run.missions.find((m) => m.id === convoy.mission);
    if (mission && mission.status !== eMissionStatus.Open) for (const id of convoy.escorts) gone.add(id);
  }
  const tasked = new Set(run.missions.filter((m) => m.status === eMissionStatus.Open).flatMap((m) => [...(m.targetIds ?? []), ...(m.targetId ? [m.targetId] : [])]));
  for (const ship of run.duel.encounter.ships) {
    if (ship === run.duel.player || ship.id === run.tugShipId) continue;
    const wreck = run.wreckedAt.get(ship.id);
    if (wreck !== undefined && now - wreck > SECTOR_TUNING.wreck_s) gone.add(ship.id);
    if (!tasked.has(ship.id) && distance(ship.helm.s.pos, here) > SECTOR_TUNING.cull_km) gone.add(ship.id);
  }
  if (gone.size === 0) return;
  run.duel.encounter.ships = run.duel.encounter.ships.filter((ship) => !gone.has(ship.id));
  for (const id of gone) run.command.forget(id);
}

/** The director's second: spawns, tasks, resupply and the verdict on every open task. */
function directorSecond(run: SectorRun): void {
  const now = time(run);
  const t = SECTOR_TUNING;
  account(run);
  run.command.step(run.duel.encounter.ships, now);
  // An SOS is an open call: Kestrel's radio hears it too.
  for (const sos of run.command.sosHeard.splice(0)) {
    const ship = run.duel.encounter.ships.find((s) => s.id === sos.from);
    if (!ship || run.sosLogged.has(ship.id)) continue;
    run.sosLogged.add(ship.id);
    bulletin(run, `Radio intercept: SOS from ${label(ship)} near ${where(sos.pos)} km. Royal ships will answer it.`, 'sos');
  }
  judge(run);
  if (now >= run.nextMission_s) {
    run.nextMission_s = Infinity;
    openRound(run);
  }
  if (now >= run.nextNeutral_s) {
    run.nextNeutral_s = now + t.neutralInterval_s * (0.7 + 0.6 * run.random());
    const neutrals = run.duel.encounter.ships.filter(ship => ship.identity.side === eSide.Neutral && live(ship));
    if (neutrals.length < t.neutralsMax) spawnNeutral(run);
  }
  escalate(run);
  goDark(run);
  cull(run);
  resupply(run);
  serve(run);
  stepSos(run);
  stepTug(run);
  moveTugShip(run);
}

const SERVICE_NAMES: Record<eServiceKind, string> = { [eServiceKind.Supply]: 'supply tender', [eServiceKind.Repair]: 'repair tender' };

/**
 * Ask Fleet Command for a tender (COMM). One of each kind at a time: returns false while one is
 * already on its way or waiting.
 */
export function requestService(run: SectorRun, kind: eServiceKind): boolean {
  if (run.over || run.services[kind]) return false;
  const t = SECTOR_TUNING;
  if (nearBase(run)) {
    bulletin(run, `Fleet Command: you are within ${t.service.meet_km.toLocaleString('en-US')} km of New Khiva. Come alongside the base.`);
    return false;
  }
  const now = time(run);
  const from = playerPos(run);
  const away = distance(from, t.anchorage);
  const point = add(from, { x: (t.anchorage.x - from.x) / away * t.service.meet_km, y: (t.anchorage.y - from.y) / away * t.service.meet_km });
  const due_s = now + t.service[kind].prep_s + distance(t.anchorage, point) / t.service.tenderSpeed_kms;
  run.services[kind] = { kind, point, requested_s: now, due_s, waiting: false };
  bulletin(run, `Fleet Command: a ${SERVICE_NAMES[kind]} will meet you near ${where(point)} km in ${Math.ceil((due_s - now) / 60)} min. `
    + 'Hold there, slow, when it arrives.');
  return true;
}

/** Near the base Fleet Command sends no tender: Kestrel comes alongside. */
export function nearBase(run: SectorRun): boolean {
  return distance(playerPos(run), SECTOR_TUNING.anchorage) <= SECTOR_TUNING.service.meet_km;
}

/**
 * Call for help (COMM): the SOS beacon switches the transponder on and gives Kestrel's position to
 * every ship, the Royal Fleet too, until the tug Fleet Command sends reaches her and refuels her.
 */
export function sendSos(run: SectorRun): void {
  if (run.over || run.sos) return;
  const t = SECTOR_TUNING;
  const { player } = run.duel;
  const now = time(run);
  const offset = { x: t.anchorage.x - playerPos(run).x, y: t.anchorage.y - playerPos(run).y };
  run.sos = {
    sent_s: now, lastCall_s: now, launched_s: now, due_s: now + Math.hypot(offset.x, offset.y) / t.service.tenderSpeed_kms,
    offset, transponder: player.transponder.on,
  };
  player.transponder.on = true;
  player.sosBeacon = true;
  launchTug(run);
  callSos(run);
  bulletin(run, `SOS beacon on: transponder answering, position on the open channel. A tug is on its way, `
    + `${Math.ceil((run.sos.due_s - now) / 60)} min. Royal hunters will hear it too.`);
}

/** The beacon's call: Kestrel's position to everyone listening, the Royal Fleet Command included. */
function callSos(run: SectorRun): void {
  const { player } = run.duel;
  run.command.intercepts.push({
    kind: 'contact', from: player.id, time: time(run), pos: { ...playerPos(run) }, uncertainty: 0, track: 0, rank: player.identity.rank ?? undefined,
  });
}

/** Share of a leg still to go, 0–1, from its start and end times. */
function legLeft(now: number, start: number, end: number): number {
  return Math.max(0, Math.min(1, (end - now) / Math.max(1, end - start)));
}

/** Where the tug is now: closing on Kestrel in her drifting frame, alongside her, or heading home. */
export function tugPosition(run: SectorRun): Vec2 | null {
  const now = time(run);
  const sos = run.sos;
  if (sos) {
    const left = legLeft(now, sos.launched_s, sos.due_s);
    return add(playerPos(run), { x: sos.offset.x * left, y: sos.offset.y * left });
  }
  const tug = run.tug;
  if (!tug) return null;
  if (tug.phase === 'alongside') return { ...playerPos(run) };
  const left = legLeft(now, tug.started_s, tug.until_s);
  const home = SECTOR_TUNING.anchorage;
  return { x: home.x + (tug.from.x - home.x) * left, y: home.y + (tug.from.y - home.y) * left };
}

/**
 * The tug puts out from New Khiva as a ship of ours: transponder on and its navigation radar
 * lit (a tug announces itself), so sensors track it, IFF names it, and it can be selected. It
 * flies its scheduled path (tugPosition); Royal ships may see it, and shoot it.
 */
function launchTug(run: SectorRun): void {
  // Hull 12: the next Imperial hull after Burevestnik's 11.
  const blueprint = fleetProject(eNavy.Imperial, eFleetClass.Auxiliary, 1);
  const ship = createSpaceShip(run.nextShipId++, { side: eSide.Blue, hullNumber: 12, name: 'Tug Bogatyr', blueprint }, { orders: () => [] });
  ship.helm.s.pos = { ...SECTOR_TUNING.anchorage };
  ship.sensors.radar.on = true;
  run.duel.encounter.ships.push(ship);
  run.tugShipId = ship.id;
}

/** The tug's velocity now, km/s: the rate of its scheduled path. */
function tugVelocity(run: SectorRun): Vec2 {
  const player = run.duel.player.helm.s.vel;
  if (run.sos) {
    const span = Math.max(1, run.sos.due_s - run.sos.launched_s);
    return { x: player.x - run.sos.offset.x / span, y: player.y - run.sos.offset.y / span };
  }
  const tug = run.tug;
  if (!tug || tug.phase === 'alongside') return { ...player };
  const span = Math.max(1, tug.until_s - tug.started_s);
  const home = SECTOR_TUNING.anchorage;
  return { x: (home.x - tug.from.x) / span, y: (home.y - tug.from.y) / span };
}

/** Each second the tug ship takes its place on the schedule; it leaves when the tug is home. */
function moveTugShip(run: SectorRun): void {
  if (run.tugShipId === null) return;
  const ship = run.duel.encounter.ships.find((s) => s.id === run.tugShipId);
  const pos = tugPosition(run);
  if (ship && ship.weapons.destroyed) {
    // Lost on the way: the call is void; Kestrel may call again.
    if (run.sos) {
      run.duel.player.transponder.on = run.sos.transponder;
      run.duel.player.sosBeacon = false;
    }
    run.sos = null;
    run.tug = null;
    run.tugShipId = null;
    bulletin(run, 'Fleet Command: the tug is lost. Call again if you still need help.', 'sos');
    return;
  }
  if (!ship || !pos) {
    run.duel.encounter.ships = run.duel.encounter.ships.filter((s) => s.id !== run.tugShipId);
    run.tugShipId = null;
    return;
  }
  ship.helm.s.pos = pos;
  ship.helm.s.vel = tugVelocity(run);
}

/** The tug as a ship on NAV: where it is and what it is doing. */
export function tugMark(run: SectorRun): { pos: Vec2; label: string } | null {
  const pos = tugPosition(run);
  if (!pos) return null;
  const minutes = (until: number) => Math.ceil((until - time(run)) / 60);
  if (run.sos) return { pos, label: `TUG · ${minutes(run.sos.due_s)} MIN` };
  if (run.tug?.phase === 'alongside') return { pos, label: `TUG · REPAIR ${minutes(run.tug.until_s)} MIN` };
  return { pos, label: 'TUG · RTB' };
}

/** The beacon repeats; the tug comes alongside, refuels Kestrel and the beacon goes off. */
function stepSos(run: SectorRun): void {
  const sos = run.sos;
  if (!sos) return;
  const { player } = run.duel;
  const now = time(run);
  player.transponder.on = true;
  if (now - sos.lastCall_s >= SECTOR_TUNING.service.beacon_s) {
    sos.lastCall_s = now;
    callSos(run);
  }
  if (now < sos.due_s) return;
  player.helm.s.propellant = Math.max(player.helm.s.propellant, run.propellantCapacity);
  player.transponder.on = sos.transponder;
  player.sosBeacon = false;
  run.sos = null;
  // With something to mend, the crew stays alongside to repair her; otherwise the tug heads home.
  if (needsRepair(player)) {
    run.tug = { phase: 'alongside', started_s: now, until_s: now + SECTOR_TUNING.service.tugRepair_s, from: { ...playerPos(run) } };
    bulletin(run, `Tug alongside: tanks full. SOS beacon off. Repairs under way, ${Math.ceil(SECTOR_TUNING.service.tugRepair_s / 60)} min.`);
  } else {
    tugHome(run, now);
    bulletin(run, 'Tug alongside: tanks full. SOS beacon off. The tug returns to New Khiva.');
  }
}

/** The tug leaves Kestrel for the anchorage at the tender speed. */
function tugHome(run: SectorRun, now: number): void {
  const from = { ...playerPos(run) };
  run.tug = { phase: 'returning', started_s: now, until_s: now + distance(from, SECTOR_TUNING.anchorage) / SECTOR_TUNING.service.tenderSpeed_kms, from };
}

/** Alongside, the tug's repairs finish on their timer; then it heads home and is gone on arrival. */
function stepTug(run: SectorRun): void {
  const tug = run.tug;
  const now = time(run);
  if (!tug || now < tug.until_s) return;
  if (tug.phase === 'returning') {
    run.tug = null;
    return;
  }
  repairShip(run.duel.player);
  tugHome(run, now);
  bulletin(run, 'Tug: repairs done, hull and every system restored. The tug returns to New Khiva.');
}

/** Tenders arrive at their rendezvous and serve Kestrel there. */
function serve(run: SectorRun): void {
  const t = SECTOR_TUNING;
  const now = time(run);
  const { player } = run.duel;
  const s = player.helm.s;
  for (const service of Object.values(run.services)) {
    if (!service) continue;
    if (!service.waiting) {
      if (now < service.due_s) continue;
      service.waiting = true;
      bulletin(run, `The ${SERVICE_NAMES[service.kind]} is at the rendezvous near ${where(service.point)} km.`);
    }
    const alongside = distance(s.pos, service.point) < t.dockRadius_km && Math.hypot(s.vel.x, s.vel.y) < t.dockSpeed_kms;
    if (!alongside) continue;
    if (service.kind === eServiceKind.Supply) restockFull(run);
    else repairShip(player);
    delete run.services[service.kind];
    bulletin(run, service.kind === eServiceKind.Supply ? 'Supply tender alongside: torpedoes, decoys, PDS rounds and propellant topped up.'
      : 'Repair tender alongside: hull and every system restored.');
  }
}

/** A supply tender's load: everything back to the loadout at once. */
function restockFull(run: SectorRun): void {
  const { player } = run.duel;
  const w = player.weapons;
  for (const type of TORPEDO_TYPES) {
    const aboard = w.stores[type] + w.tubes.filter((tube) => tube.loaded === type).length;
    w.stores[type] += Math.max(0, (player.blueprint.loadout[type] ?? 0) - aboard);
  }
  player.ew.chaff = Math.max(player.ew.chaff, player.blueprint.ew.decoyKits);
  const pds = player.blueprint.pds;
  stockPds(player, pds.mounts * pds.magazine_s + pds.reserve_s);
  player.helm.s.propellant = Math.max(player.helm.s.propellant, run.propellantCapacity);
}

/** Fixed places on the NAV plot: the anchorage, and each tender's rendezvous. */
export function servicePoints(run: SectorRun): { pos: Vec2; radius_km: number; label: string }[] {
  const t = SECTOR_TUNING;
  const now = time(run);
  const points: { pos: Vec2; radius_km: number; label: string }[] = [{ pos: t.anchorage, radius_km: t.dockRadius_km, label: 'NEW KHIVA' }];
  for (const service of Object.values(run.services)) {
    if (!service) continue;
    const name = SERVICE_NAMES[service.kind].toUpperCase();
    points.push({
      pos: service.point, radius_km: t.dockRadius_km,
      label: service.waiting ? `${name} · WAITING` : `${name} · ${Math.ceil((service.due_s - now) / 60)} MIN`,
    });
  }
  return points;
}

/** Main tasks: one at a time; escalation groups and identify tasks come on top. */
const MAIN_TASKS: readonly eMissionKind[] = [eMissionKind.Hunt, eMissionKind.Destroy, eMissionKind.Convoy];
type TaskKind = keyof typeof SECTOR_TUNING.missions.weights;

/**
 * A round: one task per ring, nearest first, as many as the round allows. Tasks may cluster: each
 * goes, by an even roulette, near the round's bearing (within `clusterSpread_rad`) or anywhere.
 */
export function openRound(run: SectorRun): void {
  const m = SECTOR_TUNING.missions;
  const count = Math.min(m.rings_km.length, run.tier + 1);
  const bearing = 2 * Math.PI * run.random();
  for (let i = 0; i < count; i++) {
    const clustered = roulette([{ value: true, weight: 1 }, { value: false, weight: 1 }], run.random);
    openMission(run, m.rings_km[i], undefined, clustered ? bearing + m.clusterSpread_rad * (2 * run.random() - 1) : undefined);
  }
  bulletin(run, `New orders: ${count === 1 ? 'a task' : `${count} tasks`} on COMM and on the plot.`);
}

/**
 * One main task `band` from where Kestrel is now (carried out by the round), its kind weighed by
 * roulette over the kinds the round allows (or the given kind).
 */
export function openMission(run: SectorRun, band: Band, kind?: TaskKind, bearing?: number): void {
  const m = SECTOR_TUNING.missions;
  const choice = kind ?? roulette([
    { value: 'hunt' as const, weight: m.weights.hunt },
    { value: 'searcher' as const, weight: run.tier >= m.searcherFrom ? m.weights.searcher : 0 },
    { value: 'convoy' as const, weight: run.tier >= m.convoyFrom ? m.weights.convoy : 0 },
  ], run.random) ?? 'hunt';
  if (choice === 'hunt') openZone(run, placed(run, playerPos(run), band, bearing));
  else if (choice === 'searcher') spawnSearcher(run, band, bearing);
  else spawnConvoy(run, band, bearing);
}

export function setSectorSimulationRate(run: SectorRun, rate: SimulationRate): void {
  if (run.simulationRate === rate) return;
  run.simulationRate = rate;
  for (const ship of run.duel.encounter.ships) setFlightStep(ship.helm, 1 / rate);
}

export function stepSectorRun(run: SectorRun): void {
  const encounter = run.duel.encounter;
  const before = encounter.timeTicks;
  stepEncounter(encounter, 1 / run.simulationRate);
  if (run.over) return;
  if (run.duel.player.weapons.destroyed) {
    run.over = true;
    run.duel.status = eDuelStatus.Defeat;
    run.survived_s = time(run);
    bulletin(run, `${run.duel.player.identity.name} was destroyed. The run is over.`);
    return;
  }
  if (crossedInterval(before, encounter.timeTicks, 1)) directorSecond(run);
  run.survived_s = time(run);
}

export function advanceSectorFrame(run: SectorRun, steps: number): void {
  for (let i = 0; i < steps; i++) stepSectorRun(run);
}

export function openMissions(run: SectorRun): Mission[] {
  return run.missions.filter(mission => mission.status === eMissionStatus.Open);
}
