// The sector run: a roguelike hunt. Kestrel of the Imperial Fleet starts alone at Arrival
// Anchorage in an open sector and raids the Royal Fleet until it is lost. A director keeps the
// sector alive and answers the player:
//
//   Opening         one order at a time. The first zone's patrol is on station 16,000–18,000 km
//                   out, beyond the range at which its infrared finds a quiet Kestrel at the base;
//                   the first order is a navigation mark on the way, and the HUNT is held until
//                   Kestrel reaches it (or goes on without it). No Royal duty area lies within
//                   12,000 km of the base (sector-generation 7.1, P1).
//   Tasks           in rounds after the first zone. When every main task of a round is closed, the director offers the next round: several tasks
//                   on rings at different distances, each kind weighed by roulette (a hunting zone
//                   always; a search patrol from the first round). Later rounds carry more tasks
//                   farther out, using only the commissioned designs.
//   Searchers       a Raven-led patrol (later also a lone Resolute) roams far out. The Royal Fleet's
//                   commander (fleetCommand.ts) hears its captains' reports and SOS calls and sends
//                   them where the enemy was last reported.
//   Escalation      every few kills the fleet sends another Raven-led patrol to the last fight.
//                   Heavy convoys, destroyers, cruisers and capital groups are deferred.
//   Traders         neutral traffic crosses now and then. Weapons are free, but a civilian destroyed
//                   costs the run a fine.
//   Imperial net    our own Fleet Command is the same commander (fleetCommand.ts) on our side. It
//                   holds New Khiva's guard, a few corvettes patrolling the base, and Kestrel as a
//                   group of one. Kestrel's calls on COMM (REPORTS) go up the net as an AI
//                   captain's would; the commander's orders to her group become COMM tasks.
//
// Kestrel restocks slowly while it holds station at the anchorage. Everything here is seeded.
import { crossedInterval, DEFAULT_GAME_RATE, type SimulationRate } from '../sim/clock';
import { CRUISE_TUNING } from '../sim/ai/cruise';
import { AiCaptain, HUNTER_TUNING, type Report } from '../sim/ai/hunter';
import { LaneTraffic } from '../sim/ai/traffic';
import { TRADER_BLUEPRINT } from '../sim/blueprints';
import { fleetCombatProject, fleetProject } from '../sim/fleetBlueprints';
import { COMMAND_TUNING, FleetCommand, type Group } from '../sim/ai/fleetCommand';
import { roulette } from '../sim/ai/stateMachine/roulette';
import { NameRegistry, sizeTag } from '../sim/shipNames';
import { massBudget } from '../sim/blueprints';
import { createRng, mix } from '../sim/rng';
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
import { eCombatSlot, eNavy, eNameStyle, eRank, eSide, eRelation, eFleetClass, eCrewStatus } from '../sim/ship/enums';
import { eGroupRole, eGroupTemplate } from '../sim/ai/enums';
import { GROUP_TEMPLATES, rollGroup } from '../sim/ai/groupTemplates';
import { eDuelStatus, eServiceKind, eMissionKind, eMissionStatus, eRadioCall, eReport } from './enums';
import { bearingCall, reportLine, roundCall, type ReportLine } from './reports';
import { generateSectorMap, nearestBase, segmentDistance, type Base, type FormationSlot, type SectorMap } from './sectorMap';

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
   * anchorage does. Speed: the farthest task ring (9,000 km) lies 2.5 hours out, before loading.
   * Meeting point: two dock radii out, so Kestrel moves to meet it.
   */
  service: {
    [eServiceKind.Supply]: { prep_s: 900 },
    [eServiceKind.Repair]: { prep_s: 1_800 },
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
     * Fleet Command answers an SOS after `replyBase_s` plus `replyPer1000km_s` for every 1,000 km
     * between the caller and New Khiva (the relay chain is longer); the tug puts out then.
     */
    replyBase_s: 60,
    replyPer1000km_s: 20,
    /**
     * Alongside, the tug's crew patches Kestrel up for half an hour
     * (the tug brings no yard, only hands and spares). Then it heads home at the
     * tender speed.
     */
    tugRepair_s: 1_800,
  },
  /**
   * Hunting zones: how many at the start, how far out (km), their radius, the boats in each, and
   * how long after a zone is cleared the next one is reported (s).
   */
  /**
   * Zone radius; the opening zone's boats (Swifts serve in formation: never fewer than two; later
   * zones hold a squadron of Swifts, groupTemplates.json); a patrol ship leads from this round.
   */
  zones: { radius_km: 800, boats: 2, patrolShipFrom: 3 },
  /**
   * Rule P1 (sector-generation 7.1): no Royal duty area within this distance of New Khiva, km.
   * It is R_q(90 min), the range at which a patrol's infrared needs a median 90 min to confirm a
   * quiet Burevestnik: inside it a cold start at the base is found before the player has a plan.
   */
  baseSafe_km: 12_000,
  /**
   * Every zone after the opening one keeps its whole circle this far from New Khiva, km: beyond
   * the longest fire-control reach (30,000 km, fireControl.json), so the base and a zone do not
   * start a fight by merely existing.
   */
  zoneSafe_km: 34_000,
  /**
   * New Khiva's guard: Imperial corvettes (hulls from `firstHull`) on a slow patrol within
   * `radius_km` of the base, formed by our Fleet Command as a patrol group.
   */
  guard: { ships: 3, radius_km: 1_500, speed_kms: 0.2, firstHull: 13 },
  /**
   * The opening (sector-generation 9). The first encounter's centre lies `encounter_km` from New
   * Khiva, beyond the longest fire-control reach. Fleet Command's orders come one at a time:
   * a navigation mark `mark_km` out and `markOffset_rad` off the line to the encounter (a
   * waypoint: passing within `markRadius_km` counts), so the departure burn does not point at the
   * patrol; then a RECON point `recon_km` short of the encounter on the line from the mark, done
   * within `reconRadius_km`; then the HUNT. None has a time limit.
   */
  opening: {
    encounter_km: [30_000, 34_000], mark_km: [5_000, 7_000], markOffset_rad: [Math.PI / 6, Math.PI / 3],
    markRadius_km: 500, recon_km: 14_000, reconRadius_km: 1_000,
    /** The encounter lies on the bearing to the nearest Royal outpost, its patrol's home, within this spread, rad. */
    line_rad: Math.PI / 6,
  },
  /**
   * Base garrisons (sectorMap.ts): a group at home joins the encounter when Kestrel comes within
   * `wake_km` of its base (the search radar's reach: farther out she cannot see its traffic) and
   * patrols within `patrol_km` of it. An untasked group with every member whole goes back into
   * the garrison when she is farther than `sleep_km`, short of the cull distance.
   */
  garrison: { wake_km: 60_000, sleep_km: 75_000, patrol_km: 5_000 },
  /**
   * Lane traders start `lead_km` back along the trade lane nearest Kestrel, when one passes
   * within `reach_km`; otherwise local traffic crosses near her on a `neutralLane_km` chord.
   */
  trade: { reach_km: 60_000, lead_km: 15_000 },
  /**
   * Rounds: the next comes `next_s` after the last main task of a round closes. A round offers one
   * task per ring (nearest first), as many as the round number allows. Each round (the tier)
   * carries the rings out by `growth` of their base and adds a boat every two rounds. Roulette
   * weights per kind, and the round from which a kind is offered.
   */
  missions: {
    next_s: 900, retry_s: 60, growth: 0.15, rings_km: [[3_500, 5_500], [6_000, 9_000]],
    weights: { hunt: 2, searcher: 1 }, searcherFrom: 1,
    /** Clustered tasks lie within this angle of the round's bearing, rad: a sector a zone wide at the near ring. */
    clusterSpread_rad: 0.5,
  },
  /** Boats keep this far apart in a formation, km. */
  formationSpacing_km: 60,
  /** Searchers: how many to start with, how far out, how wide they roam (km). */
  searchers: { roam_km: 3_000, patrolSpeed_kms: 0.6,
    /** Resolute arrives from an earlier cruise leg; it cannot accelerate quickly from rest. */
    frigateArrival_km: [1_500, 2_500], frigateSpeed_kms: 0.1, frigateRoam_km: 1_000 },
  /** Neutral traffic. */
  neutralFirst_s: 1_800,
  neutralInterval_s: 5_400,
  neutralsMax: 2,
  neutralLane_km: 9_000,
  laneStep_km: 600,
  /**
   * Escalation by Royal Fleet kills: frigates join the search from `frigatesFrom`.
   * Every `reinforcementEvery` kills from `reinforcementFrom`, another patrol arrives.
   */
  escalation: {
    frigatesFrom: 3,
    reinforcementFrom: 4, reinforcementEvery: 4, escortBoats: 1,
    arrival_km: 6_000, arrivalSpeed_kms: 0.6, cooldown_s: 1_800,
  },
  /** Ships farther than this from Kestrel and in no open task leave the sector; wrecks after `wreck_s`. */
  cull_km: 90_000,
  wreck_s: 3_600,
  /** No more ships than this in the encounter (wrecks count): sensor cost grows with n². */
  shipsMax: 15,
  /** Bound combat pressure independently; normal spawns leave one slot for the SOS tug. */
  royalMax: 8,
  rescueSlots: 1,
  /** Score for each Royal Fleet kill by class, for tasks, and the fine for a civilian destroyed. */
  /** Score for a Royal Fleet kill, per rank value (registry.ts RANK_VALUE: IV 1, III 2, II 4, I 8). */
  killScorePerRankValue: 100,
  rewards: { navigate: 50, recon: 50, zone: 100, boat: 100, patrolShip: 150, frigate: 250, identify: 100, order: 25 },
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
  /** Every ship the task is about: a zone patrol or search group. */
  targetIds?: number[];
  /** Where the task is: a zone's centre, a convoy's crossing point. Marked on the plot. */
  point?: Vec2;
  radius_km?: number;
  /** A reported route (a convoy's), marked on the plot. */
  route?: Vec2[];
  /** Short label for the plot marker. */
  marker?: string;
  held_s?: number;
  /** A search order's waypoints already passed, by index into `route`. */
  visited?: number[];
  /** An order Fleet Command gave Kestrel's group on the net (fleetCommand.ts), not one of the director's. */
  net?: boolean;
}

/** A radio or sector line on COMM and in the bridge log; an SOS shows in the distress colour. */
export type Bulletin = ReportLine & { time: number; kind?: 'sos' };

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
  /** Kills at which another commissioned patrol joins the search. */
  nextReinforcementAt: number;
  /** Earliest next dispatch; an open reinforcement mission also blocks another group. */
  nextReinforcement_s: number;
  /** When each ship was destroyed. */
  wreckedAt: Map<number, number>;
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
  /** When our ship was lost (the run ends a little later, lossOver), or null. */
  lostAt: number | null;
  survived_s: number;
  /** Things the director said, for COMM: newest last. */
  bulletins: Bulletin[];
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
  /**
   * Orders Fleet Command holds back until the open one is done: one task at a time. The opening
   * zone's patrol is already on station when its HUNT waits here behind the first NAVIGATE.
   */
  orders: Omit<Mission, 'id' | 'status' | 'posted_s'>[];
  /** Our Fleet Command: New Khiva's guard and Kestrel's own group, on the Imperial net. */
  imperial: FleetCommand;
  /** Kestrel's group of one on the Imperial net: its task is Fleet Command's order to her. */
  playerGroup: Group;
  /** Each Imperial group's order last heard on the net, to call out a new one. */
  issued: Map<number, Group['task']>;
  /** Contacts our captains have already called, `ship:track`, so a refined fix is not called again. */
  heard: Set<string>;
  /** Kestrel's calls on the net since the director's last second. */
  calls: number;
  /** The sector chart: bases, garrisons and trade lanes. */
  map: SectorMap;
  /** Garrison groups in the encounter, with the base they came from and their slots. */
  garrisons: { group: Group; base: Base; slots: FormationSlot[] }[];
  /** The garrisons' own stream, so a waking garrison shuffles nothing else in the run. */
  garrisonRandom: () => number;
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
  /** When Fleet Command answers the call and the tug puts out (sooner nearer the base). */
  reply_s: number;
  launched: boolean;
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

function time(run: SectorRun): number {
  return encounterTime(run.duel.encounter);
}

function between(random: () => number, [low, high]: readonly [number, number]): number {
  return low + (high - low) * random();
}

const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
/** A sector position for a report: `(-2,141, 1,875)` km. */
const at = (p: Vec2) => `(${where(p)})`;
/** A position in whole km; `|| 0` keeps a rounded -0 from printing as "-0". */
const where = (p: Vec2) => `${(Math.round(p.x) || 0).toLocaleString('en-US')}, ${(Math.round(p.y) || 0).toLocaleString('en-US')}`;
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

function bulletin(run: SectorRun, line: ReportLine, kind?: 'sos'): void {
  run.bulletins.push({ time: time(run), ...line, ...(kind ? { kind } : {}) });
  if (run.bulletins.length > 40) run.bulletins.shift();
}

function room(run: SectorRun, ships: number): boolean {
  return run.duel.encounter.ships.length + ships <= SECTOR_TUNING.shipsMax - (run.tugShipId === null ? SECTOR_TUNING.rescueSlots : 0);
}

function royalRoom(run: SectorRun, ships: number): boolean {
  return room(run, ships) && run.duel.encounter.ships.filter(ship => ship.identity.side === eSide.Red && live(ship)).length + ships <= SECTOR_TUNING.royalMax;
}

/** Task bounty follows the actual deployed roles; rank-based kill score remains separate. */
function groupReward(ships: readonly SpaceShip[]): number {
  const r = SECTOR_TUNING.rewards;
  return ships.reduce((total, ship) => total + (ship.blueprint.fleetClass === eFleetClass.PatrolShip ? r.patrolShip
    : ship.blueprint.fleetClass === eFleetClass.Frigate ? r.frigate : r.boat), 0);
}

/** NPC arrivals continue an earlier cruise leg; the player's cold start is unchanged. */
function inbound(ships: readonly SpaceShip[], point: Vec2, speed: number): void {
  for (const ship of ships) {
    const heading = Math.atan2(point.y - ship.helm.s.pos.y, point.x - ship.helm.s.pos.x);
    ship.helm.s.vel = fromAngle(heading, speed);
    ship.helm.s.heading = heading;
  }
}

/** Fill the requested place in the formation. The selected design supplies the ship's exact type. */
function royalShip(run: SectorRun, slot: FormationSlot, pos: Vec2, controller: (id: number) => Controller): SpaceShip {
  const id = run.nextShipId++;
  const hullNumber = run.nextRedHull++;
  const serial = 1 + mix(run.seed, hullNumber);
  const blueprint = slot === eFleetClass.PatrolShip
    ? fleetProject(eNavy.Royal, slot, serial)
    : fleetCombatProject(eNavy.Royal, slot, serial);
  // The Royal Fleet sails under the English names of the ship's size group.
  const name = `HMS ${run.names.draw(eNameStyle.English, sizeTag(massBudget(blueprint).wet, FLEET_CLASSES[blueprint.fleetClass].hull), id)}`;
  const ship = createSpaceShip(id, { side: eSide.Red, hullNumber, name, blueprint }, controller(id));
  ship.helm.s.pos = { ...pos };
  // EMCON: the Royal Fleet sails with open transponders off. Its secure IFF answers its own ships
  // only, so Kestrel must identify each one piece by piece (sensor-model 7.6).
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
  task: Parameters<FleetCommand['form']>[2], speed?: number, guarded?: SpaceShip, start: Vec2 = route[0]): SpaceShip[] {
  const offsets = stations(slots.length, !!guarded);
  const ships = slots.map((kind, slot) => royalShip(run, kind, add(start, offsets[slot]), captain(run, route, speed)));
  run.command.form(ships, role, task, offsets, guarded);
  return ships;
}

/** Formation stations around the leader (or the guarded ship, which takes the centre). */
function stations(count: number, guarded: boolean): Vec2[] {
  const spacing = SECTOR_TUNING.formationSpacing_km;
  const total = count + (guarded ? 1 : 0);
  return Array.from({ length: count }, (_, slot) => {
    const index = slot + (guarded ? 1 : 0);
    return index === 0 ? { x: 0, y: 0 } : fromAngle(2 * Math.PI * index / total, spacing * Math.ceil(index / 2));
  });
}

/**
 * New Khiva's guard: a few Imperial corvettes on a slow patrol round the base, one patrol group of
 * our Fleet Command. They draw from their own seed, so the Royal side of a run is unchanged.
 */
function stationGuard(run: SectorRun): void {
  const t = SECTOR_TUNING;
  const g = t.guard;
  if (g.ships < 1) return;
  const random = createRng(mix(run.seed, 101));
  const route = areaRoute(random, t.anchorage, g.radius_km, 4);
  const offsets = stations(g.ships, false);
  const player = run.duel.player.identity.name;
  const ships = offsets.map((offset, i) => {
    const id = run.nextShipId++;
    const blueprint = fleetProject(eNavy.Imperial, eFleetClass.Corvette, 1 + i);
    const tag = sizeTag(massBudget(blueprint).wet, FLEET_CLASSES[blueprint.fleetClass].hull);
    let name = run.names.draw(eNameStyle.Transliterated, tag, id);
    while (name.startsWith(player)) name = run.names.draw(eNameStyle.Transliterated, tag, id);
    const ship = createSpaceShip(id, { side: eSide.Blue, hullNumber: g.firstHull + i, name, blueprint },
      new AiCaptain(route, 0, mix(run.seed, id), { patrolSpeed_kms: g.speed_kms }));
    ship.helm.s.pos = add(route[0], offset);
    // EMCON at home too: the guard answers IFF, not the open transponder query.
    ship.transponder.on = false;
    run.duel.encounter.ships.push(ship);
    return ship;
  });
  run.imperial.form(ships, eGroupRole.Patrol, { kind: 'patrol', route, speed_kms: g.speed_kms }, offsets);
}

// ── Hunting zones ─────────────────────────────────────────────────────────────────────────────

function openZone(run: SectorRun, center: Vec2): void {
  // A squadron of Swifts, as many as the fleet has room for (two at least, or none).
  const rolled = rollGroup(GROUP_TEMPLATES[eGroupTemplate.Squadron], run.random, (fleetClass) => fleetClass === eFleetClass.Boat)?.length ?? 0;
  const lead = run.tier >= SECTOR_TUNING.zones.patrolShipFrom ? 1 : 0;
  let boats = rolled;
  while (boats > 2 && !royalRoom(run, boats + lead)) boats--;
  const order = deployZone(run, center, SECTOR_TUNING.zoneSafe_km, boats);
  if (order) post(run, order);
}

/** A hunting zone's patrol on station and the HUNT order for it, or null if the fleet has no room. */
function deployZone(run: SectorRun, near: Vec2, safe: number, boats: number): Omit<Mission, 'id' | 'status' | 'posted_s'> | null {
  const t = SECTOR_TUNING;
  const center = clearOfBase(near, t.zones.radius_km, safe);
  const slots: FormationSlot[] = [...(run.tier >= t.zones.patrolShipFrom ? [eFleetClass.PatrolShip] as const : []), ...Array.from({ length: boats }, () => eCombatSlot.SmallCraft)];
  if (!royalRoom(run, slots.length)) return null;
  const name = ZONE_NAMES[run.zonesOpened++ % ZONE_NAMES.length];
  const route = areaRoute(run.random, center, t.zones.radius_km, 4);
  const group = formation(run, slots, route, eGroupRole.Patrol, { kind: 'patrol', route, speed_kms: CRUISE_TUNING.patrol_kms });
  return {
    kind: eMissionKind.Hunt, title: `Hunting zone ${name}`, marker: `ZONE ${name.toUpperCase()}`,
    detail: `Royal patrols operate within a ${t.zones.radius_km.toLocaleString('en-US')} km radius of (${where(center)}) km. `
      + `Destroy ${group.map(label).join(', ')}.`,
    reward: t.rewards.zone + groupReward(group), targetIds: group.map((ship) => ship.id), point: { ...center }, radius_km: t.zones.radius_km,
  };
}

/**
 * Rule P1: a duty area's whole circle stays `safe` clear of New Khiva (`baseSafe_km` for the
 * opening zone, `zoneSafe_km` for every later one); nearer centres move straight out.
 */
function clearOfBase(center: Vec2, radius: number, safe: number): Vec2 {
  const { anchorage } = SECTOR_TUNING;
  const off = { x: center.x - anchorage.x, y: center.y - anchorage.y };
  const out = Math.hypot(off.x, off.y);
  if (out >= safe + radius) return center;
  return add(anchorage, fromAngle(out > 0 ? Math.atan2(off.y, off.x) : 0, safe + radius));
}

/**
 * The opening: the first zone's patrol on station far out, and Fleet Command's first order, a
 * navigation mark on the way there. The HUNT waits behind it.
 */
function openOpening(run: SectorRun): void {
  const t = SECTOR_TUNING;
  const o = t.opening;
  // The patrol came out from the nearest Royal outpost: the encounter lies on its bearing.
  const picket = nearestBase(run.map, t.anchorage, eSide.Red);
  const toPicket = picket ? Math.atan2(picket.pos.y - t.anchorage.y, picket.pos.x - t.anchorage.x) : run.map.axis;
  const line = toPicket + (run.random() - 0.5) * o.line_rad;
  const hunt = deployZone(run, add(t.anchorage, fromAngle(line, between(run.random, o.encounter_km))), t.baseSafe_km, t.zones.boats);
  const side = run.random() < 0.5 ? -1 : 1;
  const mark = add(t.anchorage, fromAngle(line + side * between(run.random, o.markOffset_rad), between(run.random, o.mark_km)));
  const range = distance(mark, t.anchorage);
  post(run, {
    kind: eMissionKind.Navigate, title: 'Navigate to mark 1', marker: 'MARK 1',
    detail: `Proceed to mark 1, (${where(mark)}) km: ${Math.round(range).toLocaleString('en-US')} km, bearing ${bearingCall(Math.atan2(mark.y - t.anchorage.y, mark.x - t.anchorage.x))}. `
      + `Pass within ${o.markRadius_km} km. No time limit.`,
    reward: t.rewards.navigate, point: mark, radius_km: o.markRadius_km,
  });
  if (!hunt) return;
  // RECON: close on the encounter from the mark, stopping `recon_km` short of its centre.
  const zone = hunt.point!;
  const toZone = Math.atan2(zone.y - mark.y, zone.x - mark.x);
  const look = add(zone, fromAngle(toZone + Math.PI, o.recon_km));
  run.orders.push({
    kind: eMissionKind.Recon, title: 'Recon the encounter area', marker: 'RECON',
    detail: `Royal patrol reported near (${where(zone)}) km. Proceed to (${where(look)}) km and observe. No time limit.`,
    reward: t.rewards.recon, point: look, radius_km: o.reconRadius_km,
  }, hunt);
}

/** The next held order, once no task of Fleet Command's is open. */
function nextOrder(run: SectorRun): void {
  const order = run.orders.shift();
  if (!order) return;
  post(run, order);
  bulletin(run, reportLine(eReport.NewOrders, { count: '1 TASK' }));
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

// ── Searchers and patrol reinforcements ──────────────────────────────────────────────────────

function searcherSlot(run: SectorRun): FormationSlot {
  const e = SECTOR_TUNING.escalation;
  const pool: FormationSlot[] = [eFleetClass.PatrolShip];
  if (run.kills >= e.frigatesFrom) pool.push(eCombatSlot.Frigate);
  return pool[Math.floor(run.random() * pool.length)];
}

function spawnSearcher(run: SectorRun, band: Band, bearing?: number): void {
  const t = SECTOR_TUNING;
  const slot = searcherSlot(run);
  // The formation-service Raven brings a Swift; the independent Resolute searches alone.
  const slots: FormationSlot[] = slot === eFleetClass.PatrolShip ? [slot, eCombatSlot.SmallCraft] : [slot];
  if (!royalRoom(run, slots.length)) return;
  const frigate = slot === eCombatSlot.Frigate;
  const goal = { ...playerPos(run) };
  const start = frigate ? add(goal, fromAngle(bearing ?? 2 * Math.PI * run.random(), between(run.random, t.searchers.frigateArrival_km)))
    : placed(run, goal, band, bearing);
  const speed = frigate ? t.searchers.frigateSpeed_kms : t.searchers.patrolSpeed_kms;
  const roam = frigate ? t.searchers.frigateRoam_km : t.searchers.roam_km;
  const route = [goal, ...areaRoute(run.random, goal, roam, 4)];
  const group = formation(run, slots, route, eGroupRole.Hunter, { kind: 'patrol', route, speed_kms: speed }, speed, undefined, start);
  inbound(group, route[0], speed);
  const ship = group[0];
  post(run, {
    kind: eMissionKind.Destroy, title: `Hunt ${label(ship)}`,
    detail: `Signals intelligence: ${group.map(label).join(' and ')} searching for you, last placed near ${where(start)} km. Find them first.`,
    reward: groupReward(group), targetIds: group.map(member => member.id),
  });
}

/** A group sent at the last fight from far out: it flies there, then searches around it. */
function sendGroup(run: SectorRun, slots: FormationSlot[], what: string): boolean {
  const e = SECTOR_TUNING.escalation;
  if (!royalRoom(run, slots.length)) return false;
  const goal = run.command.lastReport?.pos ?? playerPos(run);
  const start = add(goal, fromAngle(2 * Math.PI * run.random(), e.arrival_km));
  const route = [start, ...areaRoute(run.random, goal, SECTOR_TUNING.zones.radius_km * 2, 4)];
  const group = formation(run, slots, route, eGroupRole.Hunter, { kind: 'attack', point: goal }, CRUISE_TUNING.approach_kms);
  inbound(group, goal, e.arrivalSpeed_kms);
  post(run, {
    kind: eMissionKind.Strike, title: what, marker: what.toUpperCase(),
    detail: `${group.map(label).join(', ')}. Sent toward ${where(goal)} km, where the fleet last heard of you. Destroy them all, or stay out of their way.`,
    reward: groupReward(group), targetIds: group.map((ship) => ship.id), point: { ...goal }, radius_km: SECTOR_TUNING.zones.radius_km * 2,
  });
  bulletin(run, reportLine(eReport.EnemyInbound, { group: what.toUpperCase(), pos: at(goal) }));
  return true;
}

function escalate(run: SectorRun): void {
  const e = SECTOR_TUNING.escalation;
  if (run.kills >= run.nextReinforcementAt && time(run) >= run.nextReinforcement_s
    && !openMissions(run).some(mission => mission.kind === eMissionKind.Strike)) {
    if (sendGroup(run, [eFleetClass.PatrolShip, ...Array.from({ length: e.escortBoats }, () => eCombatSlot.SmallCraft)], 'Patrol reinforcements')) {
      run.nextReinforcementAt += e.reinforcementEvery;
      run.nextReinforcement_s = time(run) + e.cooldown_s;
    }
  }
}

/**
 * A trader's leg on the trade lane nearest Kestrel: from `lead_km` back along the lane from the
 * point nearest her to the lane's far end, in a seeded direction. Null if no lane comes within
 * `reach_km`.
 */
function laneLeg(run: SectorRun): { from: Vec2; to: Vec2 } | null {
  const t = SECTOR_TUNING.trade;
  const here = playerPos(run);
  let best: { a: Vec2; b: Vec2; d: number } | null = null;
  for (const lane of run.map.lanes) {
    const a = run.map.bases[lane.from].pos;
    const b = run.map.bases[lane.to].pos;
    const d = segmentDistance(here, a, b);
    if (d <= t.reach_km && (!best || d < best.d)) best = { a, b, d };
  }
  if (!best) return null;
  const [a, b] = run.garrisonRandom() < 0.5 ? [best.a, best.b] : [best.b, best.a];
  const span = distance(a, b);
  const along = Math.max(0, Math.min(span, ((here.x - a.x) * (b.x - a.x) + (here.y - a.y) * (b.y - a.y)) / span) - t.lead_km);
  return { from: add(a, fromAngle(Math.atan2(b.y - a.y, b.x - a.x), along)), to: { ...b } };
}

function spawnNeutral(run: SectorRun): void {
  const t = SECTOR_TUNING;
  if (!room(run, 1)) return;
  const angle = 2 * Math.PI * run.random();
  const lane = laneLeg(run);
  const from = lane?.from ?? add(playerPos(run), fromAngle(angle, t.neutralLane_km));
  const to = lane?.to ?? add(playerPos(run), fromAngle(angle + Math.PI + (run.random() - 0.5), t.neutralLane_km));
  const id = run.nextShipId++;
  const ship = createSpaceShip(id, { side: eSide.Neutral, hullNumber: run.nextNeutralHull++, name: 'Lane Trader', blueprint: TRADER_BLUEPRINT },
    new LaneTraffic([from, to], t.laneStep_km / 10, createRng(mix(run.seed, id))));
  ship.helm.s.pos = { ...from };
  stockPds(ship, 0);
  run.duel.encounter.ships.push(ship);
  // Half the traders arrive unidentified on purpose: someone has to look at them. While the
  // opening's orders are still held, Fleet Command keeps to one task at a time.
  if (run.random() < 0.5 && run.orders.length === 0) {
    post(run, { kind: eMissionKind.Identify, title: 'Identify the contact entering the sector',
      detail: `An unannounced hull is crossing the sector. Get an IFF reply or a declaration from it before anyone fires: ${FACTIONS[eSide.Neutral].name} pay no fines.`,
      reward: t.rewards.identify, targetId: ship.id });
  }
}

// ── The Imperial net ──────────────────────────────────────────────────────────────────────────

/** A ship's call sign on the net: its name. */
const callSign = (ship: SpaceShip): string => ship.identity.name.toUpperCase();

/**
 * Kestrel's call on the fleet net (COMM REPORTS), built as an AI captain builds its report
 * (hunter.ts), or null when there is nothing to call: CONTACT and LOST need a selected track
 * with a position that is not one of ours.
 */
export function netReport(run: SectorRun, call: eRadioCall, trackNumber?: number | null): Report | null {
  if (run.over || run.duel.player.weapons.destroyed) return null;
  const player = run.duel.player;
  const base = { from: player.id, time: time(run) };
  const pos = { ...playerPos(run) };
  switch (call) {
    case eRadioCall.Contact:
    case eRadioCall.Lost: {
      const track = player.sensors.tracker.tracks.find((t) => t.number === trackNumber);
      if (!track?.pos || trackRelation(player.identity.side, track) === eRelation.Friendly) return null;
      if (call === eRadioCall.Lost) return { kind: 'lost', ...base, pos: { ...track.pos }, track: track.number };
      const rank = (track.iff ?? track.hull ?? track.lastIff)?.rank ?? (track.rankSure ? track.rankGuess : undefined);
      return { kind: 'contact', ...base, pos: { ...track.pos }, uncertainty: Math.max(track.errAlong, track.errCross), track: track.number, ...(rank ? { rank } : {}) };
    }
    case eRadioCall.Complete:
      return { kind: 'complete', ...base, pos, order: run.playerGroup.task.kind === 'attack' ? 'attack' : 'recon' };
    case eRadioCall.Damage:
      return { kind: 'damage', ...base, pos, hull: player.weapons.hull };
    case eRadioCall.Winchester:
      return { kind: 'winchester', ...base, pos };
    case eRadioCall.Ready:
      return { kind: 'ready', ...base, pos };
  }
}

/** Send Kestrel's call up the net; Fleet Command answers on the director's next second. */
export function radioCall(run: SectorRun, call: eRadioCall, trackNumber?: number | null): boolean {
  const report = netReport(run, call, trackNumber);
  if (!report) return false;
  run.imperial.inbox.push(report);
  run.calls++;
  return true;
}

/**
 * Our captains' calls on the net, Kestrel's among them, as radio lines. A contact is called once
 * per track; the AI's refined fixes of it are not repeated.
 */
function netTraffic(run: SectorRun, reports: readonly Report[]): void {
  const ships = run.duel.encounter.ships;
  for (const report of reports) {
    const ship = ships.find((s) => s.id === report.from);
    // Intercepted enemy calls are not traffic on our net.
    if (!ship || ship.identity.side !== run.duel.player.identity.side) continue;
    const who = callSign(ship);
    const key = `${report.from}:${'track' in report ? report.track : ''}`;
    switch (report.kind) {
      case 'contact':
        if (run.heard.has(key) && ship !== run.duel.player) break;
        run.heard.add(key);
        bulletin(run, reportLine(eReport.NetContact, { who, pos: at(report.pos) }));
        break;
      case 'lost':
        run.heard.delete(key);
        bulletin(run, reportLine(eReport.NetLost, { who, pos: at(report.pos) }));
        break;
      case 'complete':
        bulletin(run, reportLine(eReport.NetComplete, { who, pos: at(report.pos) }));
        break;
      case 'damage':
        bulletin(run, reportLine(eReport.NetDamage, { who, hull: Math.round(100 * ship.units.hull.structure.health) }));
        break;
      case 'winchester':
        bulletin(run, reportLine(eReport.NetWinchester, { who }));
        break;
      case 'ready':
        bulletin(run, reportLine(eReport.NetReady, { who, pos: at(report.pos) }));
        break;
      case 'sos':
        break;
    }
  }
}

/** An order as Fleet Command calls it on the net: `ATTACK (x, y)`, `RTB`. */
function orderCall(group: Group): string {
  const task = group.task;
  if (group.recalled) return 'RTB';
  if (task.kind === 'patrol') return `PATROL ${at(centroid(task.route))}`;
  return `${task.kind.toUpperCase()} ${at(task.point)}`;
}

function centroid(points: readonly Vec2[]): Vec2 {
  const sum = points.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

/**
 * Each new order Fleet Command gives a group goes out on the net; one for Kestrel's group becomes
 * her task. A call of hers that changed no order is acknowledged.
 */
function fleetOrders(run: SectorRun, called: boolean): void {
  const ships = run.duel.encounter.ships;
  let ordered = false;
  for (const group of run.imperial.groups) {
    if (run.issued.get(group.id) === group.task) continue;
    run.issued.set(group.id, group.task);
    const leader = ships.find((ship) => ship.id === group.leader);
    if (!leader || group.members.length === 0) continue;
    ordered = true;
    bulletin(run, reportLine(eReport.FleetOrder, { to: callSign(leader), order: orderCall(group) }));
    if (group === run.playerGroup) netTask(run, group);
  }
  if (called && !ordered) bulletin(run, reportLine(eReport.FleetRoger, { to: callSign(run.duel.player) }));
}

/** Fleet Command's order to Kestrel as a COMM task; the order it replaces lapses quietly. */
function netTask(run: SectorRun, group: Group): void {
  run.missions = run.missions.filter((m) => m.status !== eMissionStatus.Open || !m.net);
  const t = SECTOR_TUNING;
  const reward = t.rewards.order;
  const task = group.task;
  if (group.recalled) {
    post(run, {
      kind: eMissionKind.Rtb, title: 'Return to New Khiva', marker: 'RTB', net: true,
      detail: 'Fleet Command recalls you to New Khiva. Report ready there for new orders.',
      reward, point: { ...t.anchorage }, radius_km: COMMAND_TUNING.rallyReached_km,
    });
  } else if (task.kind === 'patrol') {
    const route = task.route.map((p) => ({ ...p }));
    post(run, {
      kind: eMissionKind.Patrol, title: 'Search the area', marker: 'SEARCH', net: true,
      detail: `Fleet Command: search round (${where(centroid(route))}) km, ${route.length} waypoints. Pass within ${HUNTER_TUNING.leg_km} km of each.`,
      reward, route: [...route, { ...route[0] }], visited: [],
    });
  } else {
    const attack = task.kind === 'attack';
    post(run, {
      kind: attack ? eMissionKind.Attack : eMissionKind.Recon, net: true,
      title: attack ? 'Attack the reported contact' : 'Recon the reported position', marker: attack ? 'ATTACK' : 'RECON',
      detail: attack ? `Fleet Command: enemy reported at (${where(task.point)}) km. Close and engage.`
        : `Fleet Command: go to (${where(task.point)}) km and look.`,
      reward, point: { ...task.point }, radius_km: HUNTER_TUNING.leg_km,
    });
  }
}

/** Whether Kestrel has carried out a net order: reached its point, or passed every search waypoint. */
function netTaskDone(run: SectorRun, mission: Mission): boolean {
  const here = playerPos(run);
  if (mission.kind !== eMissionKind.Patrol) return distance(here, mission.point!) < mission.radius_km!;
  const route = mission.route!.slice(0, -1);
  for (const [i, point] of route.entries()) {
    if (!mission.visited!.includes(i) && distance(here, point) < HUNTER_TUNING.leg_km) mission.visited!.push(i);
  }
  return mission.visited!.length === route.length;
}

// ── The run ───────────────────────────────────────────────────────────────────────────────────

export function createSectorRun(flight: FlightState = createDefaultFlight(), seed = 1, simulationRate: SimulationRate = DEFAULT_GAME_RATE): SectorRun {
  const t = SECTOR_TUNING;
  const duel = createOpenDuel(flight, sectorEnvironment(mix(seed, 7) % 1_000_000));
  const map = generateSectorMap(seed);
  // Recalled Royal groups rally at the Royal base nearest New Khiva.
  const rally = nearestBase(map, t.anchorage, eSide.Red)?.pos ?? fromAngle(map.axis, 70_000);
  const run: SectorRun = {
    duel, simulationRate, seed, random: createRng(seed ^ 0x5eed), missions: [], nextMissionId: 1, nextShipId: 2, nextRedHull: 20, nextNeutralHull: 40,
    names: new NameRegistry(createRng(mix(seed, 77))), command: new FleetCommand(eSide.Red, { ...rally }, createRng(mix(seed, 99))),
    sosLogged: new Set(), zonesOpened: 0, tier: 0, nextMission_s: Infinity,
    nextNeutral_s: t.neutralFirst_s, nextReinforcementAt: t.escalation.reinforcementFrom, nextReinforcement_s: 0,
    wreckedAt: new Map(),
    torpedoClock_s: 0, chaffClock_s: 0, propellantCapacity: duel.player.units.flight.tank.spec.capacity_t,
    docked: false, score: 0, kills: 0, civiliansLost: 0, counted: new Set(), over: false, lostAt: null, survived_s: 0, bulletins: [],
    collateralHits: 0, lastReportId: 0, letters: [], services: {}, sos: null, tug: null, tugShipId: null, orders: [],
    imperial: new FleetCommand(eSide.Blue, { ...t.anchorage }, createRng(mix(seed, 103))),
    playerGroup: undefined as unknown as Group, issued: new Map(), heard: new Set(), calls: 0,
    map, garrisons: [], garrisonRandom: createRng(mix(seed, 301)),
  };
  openOpening(run);
  stationGuard(run);
  // Kestrel starts on the director's tasks: a recon of home, so the commander does not count her a
  // free hunter for contact reports until she calls READY (or COMPLETE).
  run.playerGroup = run.imperial.form([duel.player], eGroupRole.Hunter, { kind: 'recon', point: { ...t.anchorage } });
  for (const group of run.imperial.groups) run.issued.set(group.id, group.task);
  for (const ship of duel.encounter.ships) setFlightStep(ship.helm, 1 / simulationRate);
  bulletin(run, reportLine(eReport.OnStation, { ship: run.duel.player.identity.name.toUpperCase() }));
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
  if (docked && !run.docked) bulletin(run, reportLine(eReport.AlongsideBase));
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

function close(run: SectorRun, mission: Mission, status: eMissionStatus): void {
  mission.status = status;
  mission.closed_s = time(run);
  if (status === eMissionStatus.Done) run.score += mission.reward;
  bulletin(run, reportLine(status === eMissionStatus.Done ? eReport.TaskComplete : eReport.TaskFailed, { task: mission.title.toUpperCase() }));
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
    bulletin(run, reportLine(eReport.Fined, { fine: t.collateralFine, w: roundCall(report.weapon) }));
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
    } else if (ship.identity.side === eSide.Neutral) {
      run.civiliansLost++;
      run.score -= SECTOR_TUNING.civilianFine;
      bulletin(run, reportLine(eReport.CivilianLost, { fine: SECTOR_TUNING.civilianFine }));
    }
  }
}

/**
 * Whether events have passed a navigation order by: the held task's target is already hit, or
 * Kestrel has gone more than half the way from the mark toward its area.
 */
function overtaken(run: SectorRun, mark: Vec2): boolean {
  const ships = run.duel.encounter.ships;
  return run.orders.some(next => (next.targetIds ?? []).some(id => ships.find(ship => ship.id === id)?.weapons.destroyed ?? true)
    || (next.point !== undefined && distance(playerPos(run), next.point) < distance(mark, next.point) / 2));
}

function judge(run: SectorRun): void {
  const ships = run.duel.encounter.ships;
  const byId = (id: number | undefined) => ships.find(ship => ship.id === id);
  const destroyed = (id: number) => byId(id)?.weapons.destroyed ?? true;
  const now = time(run);
  const lapsed = new Set<Mission>();
  for (const mission of run.missions) {
    if (mission.status !== eMissionStatus.Open || lapsed.has(mission)) continue;
    if (mission.kind === eMissionKind.Hunt || mission.kind === eMissionKind.Strike || mission.kind === eMissionKind.Destroy) {
      const ids = mission.targetIds ?? [];
      const main = MAIN_TASKS.includes(mission.kind);
      if (ids.every(destroyed)) {
        close(run, mission, eMissionStatus.Done);
      } else if (mission.deadline_s !== undefined && now > mission.deadline_s) {
        close(run, mission, eMissionStatus.Failed);
      }
      // The round is over when its last main task closes: the next comes after a pause.
      if (main && mission.status !== eMissionStatus.Open && !run.missions.some((m) => m.status === eMissionStatus.Open && MAIN_TASKS.includes(m.kind))) {
        run.tier++;
        run.nextMission_s = now + SECTOR_TUNING.missions.next_s;
      }
    } else if (mission.net) {
      if (netTaskDone(run, mission)) close(run, mission, eMissionStatus.Done);
    } else if (mission.kind === eMissionKind.Navigate || mission.kind === eMissionKind.Recon) {
      // A waypoint of the director's chain: passing through it counts, at any speed.
      const point = mission.point!;
      if (distance(playerPos(run), point) < mission.radius_km!) {
        close(run, mission, eMissionStatus.Done);
        nextOrder(run);
      } else if (overtaken(run, point)) {
        // Kestrel went ahead without the waypoint: the order lapses quietly and the next one stands.
        lapsed.add(mission);
        nextOrder(run);
      }
    } else if (mission.kind === eMissionKind.Identify) {
      const target = byId(mission.targetId);
      if (!target) continue;
      if (identified(run.duel.player, target.id)) {
        bulletin(run, reportLine(eReport.Identified, { who: `${target.identity.side === eSide.Red ? 'HOSTILE' : 'CIVILIAN'} ${target.identity.pennant}` }));
        close(run, mission, eMissionStatus.Done);
      } else if (target.weapons.destroyed) {
        close(run, mission, eMissionStatus.Failed);
      }
    }
  }
  if (lapsed.size > 0) run.missions = run.missions.filter(mission => !lapsed.has(mission));
}

/**
 * Garrisons wake and sleep with Kestrel's distance from their base. A woken group patrols round
 * its base as a patrol group of the Royal commander; a group that is still on that patrol, with
 * every member whole, goes back into the garrison once she is far away. Losses stay lost.
 */
function garrisons(run: SectorRun): void {
  const g = SECTOR_TUNING.garrison;
  const here = playerPos(run);
  const ships = new Map(run.duel.encounter.ships.map((ship) => [ship.id, ship]));
  run.garrisons = run.garrisons.filter(({ group, base, slots }) => {
    if (group.members.length === 0) return false;
    const members = group.members.map((id) => ships.get(id));
    const whole = members.length === slots.length && members.every((ship) => ship && live(ship) && !needsRepair(ship));
    if (!whole || group.task !== group.home || base.side !== eSide.Red || distance(base.pos, here) <= g.sleep_km) return true;
    const gone = new Set(group.members);
    run.duel.encounter.ships = run.duel.encounter.ships.filter((ship) => !gone.has(ship.id));
    for (const id of gone) run.command.forget(id);
    base.garrison.push(slots);
    return false;
  });
  for (const base of run.map.bases) {
    if (base.side !== eSide.Red || base.garrison.length === 0 || distance(base.pos, here) > g.wake_km) continue;
    while (base.garrison.length > 0 && royalRoom(run, base.garrison[0].length)) {
      const slots = base.garrison.shift()!;
      const route = areaRoute(run.garrisonRandom, base.pos, g.patrol_km, 4);
      formation(run, slots, route, eGroupRole.Patrol, { kind: 'patrol', route, speed_kms: CRUISE_TUNING.patrol_kms }, undefined, undefined, base.pos);
      run.garrisons.push({ group: run.command.groups[run.command.groups.length - 1], base, slots });
    }
  }
}

/** Untasked distant ships and old wrecks leave the sector. */
function cull(run: SectorRun): void {
  const now = time(run);
  const here = playerPos(run);
  const gone = new Set<number>();
  const pendingBlasts = new Set(run.duel.encounter.countdowns.map(entry => entry.shipId));
  const tasked = new Set(run.missions.filter((m) => m.status === eMissionStatus.Open).flatMap((m) => [...(m.targetIds ?? []), ...(m.targetId ? [m.targetId] : [])]));
  for (const ship of run.duel.encounter.ships) {
    if (ship === run.duel.player || ship.id === run.tugShipId) continue;
    // Keep pending crew outcomes and physical aftermath alive even beyond the distance boundary.
    if (ship.crew.status === eCrewStatus.Evacuating || pendingBlasts.has(ship.id)) continue;
    const wreck = run.wreckedAt.get(ship.id);
    if (wreck !== undefined && now - wreck > SECTOR_TUNING.wreck_s) gone.add(ship.id);
    if (!tasked.has(ship.id) && distance(ship.helm.s.pos, here) > SECTOR_TUNING.cull_km) gone.add(ship.id);
  }
  if (gone.size === 0) return;
  run.duel.encounter.ships = run.duel.encounter.ships.filter((ship) => !gone.has(ship.id));
  for (const id of gone) {
    run.command.forget(id);
    run.imperial.forget(id);
  }
}

/** The director's second: spawns, tasks, resupply and the verdict on every open task. */
function directorSecond(run: SectorRun): void {
  const now = time(run);
  const t = SECTOR_TUNING;
  account(run);
  const ships = run.duel.encounter.ships;
  run.command.step(ships, now);
  const called = run.calls > 0;
  run.calls = 0;
  netTraffic(run, run.imperial.step(ships, now));
  fleetOrders(run, called);
  // An SOS is an open call: the other side's commander hears where the caller is, and Kestrel's
  // radio logs it (her own call is logged as she sends it, and the Royal Fleet hears her beacon).
  for (const [own, other] of [[run.command, run.imperial], [run.imperial, run.command]] as const) {
    for (const sos of own.sosHeard.splice(0)) {
      const ship = ships.find((s) => s.id === sos.from);
      if (!ship || ship === run.duel.player) continue;
      other.intercepts.push({ kind: 'contact', from: ship.id, time: sos.time, pos: { ...sos.pos }, uncertainty: 0, track: 0, rank: ship.identity.rank ?? undefined });
      if (run.sosLogged.has(ship.id)) continue;
      run.sosLogged.add(ship.id);
      bulletin(run, reportLine(eReport.Sos, { ship: label(ship).toUpperCase(), pos: at(sos.pos) }), 'sos');
    }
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
  garrisons(run);
  cull(run);
  resupply(run);
  serve(run);
  stepSos(run);
  stepTug(run);
  moveTugShip(run);
}

const SERVICE_NAMES: Record<eServiceKind, string> = { [eServiceKind.Supply]: 'SUPPLY TENDER', [eServiceKind.Repair]: 'REPAIR TENDER' };

/**
 * Ask Fleet Command for a tender (COMM). One of each kind at a time: returns false while one is
 * already on its way or waiting.
 */
export function requestService(run: SectorRun, kind: eServiceKind): boolean {
  if (run.over || run.duel.player.weapons.destroyed || run.services[kind]) return false;
  const t = SECTOR_TUNING;
  if (nearBase(run)) {
    bulletin(run, reportLine(eReport.ComeAlongside));
    return false;
  }
  const now = time(run);
  const from = playerPos(run);
  const away = distance(from, t.anchorage);
  const point = add(from, { x: (t.anchorage.x - from.x) / away * t.service.meet_km, y: (t.anchorage.y - from.y) / away * t.service.meet_km });
  const due_s = now + t.service[kind].prep_s + distance(t.anchorage, point) / t.service.tenderSpeed_kms;
  run.services[kind] = { kind, point, requested_s: now, due_s, waiting: false };
  bulletin(run, reportLine(eReport.TenderSent, { service: SERVICE_NAMES[kind], min: Math.ceil((due_s - now) / 60), pos: at(point) }));
  return true;
}

/** A Fleet Command service under way, as the radio lists it: who, what it does, and until when (ship time). */
export interface RadioTimer {
  readonly label: string;
  /** ETA, AT RV or REPAIRS. */
  readonly state: string;
  readonly until_s: number | null;
}

/**
 * The services under way that the radio lists above its traffic, each with its countdown: a
 * tender coming or waiting at its rendezvous, the tug coming or repairing alongside. An idle
 * service, or the tug heading home, is not listed. Fleet Command can send (the two tenders
 * and the tug), so the board keeps its shape; an idle service's row is blank.
 */
export function radioTimers(run: SectorRun): readonly RadioTimer[] {
  const rows: RadioTimer[] = [];
  for (const kind of [eServiceKind.Supply, eServiceKind.Repair]) {
    const service = run.services[kind];
    if (service) rows.push(service.waiting ? { label: SERVICE_NAMES[kind], state: 'AT RV', until_s: null } : { label: SERVICE_NAMES[kind], state: 'ETA', until_s: service.due_s });
  }
  if (run.sos?.launched) rows.push({ label: 'TUG', state: 'ETA', until_s: run.sos.due_s });
  else if (run.tug?.phase === 'alongside') rows.push({ label: 'TUG', state: 'REPAIRS', until_s: run.tug.until_s });
  return rows;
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
  if (run.over || run.duel.player.weapons.destroyed || run.sos) return;
  const t = SECTOR_TUNING;
  if (run.tug || run.tugShipId !== null) {
    bulletin(run, reportLine(eReport.TugBusy));
    return;
  }
  if (run.duel.encounter.ships.length >= t.shipsMax) {
    bulletin(run, reportLine(eReport.TugUnavailable));
    return;
  }
  const { player } = run.duel;
  const now = time(run);
  const out = distance(playerPos(run), t.anchorage);
  run.sos = {
    sent_s: now, lastCall_s: now, reply_s: now + t.service.replyBase_s + t.service.replyPer1000km_s * out / 1_000,
    launched: false, launched_s: Infinity, due_s: Infinity, offset: { x: 0, y: 0 }, transponder: player.transponder.on,
  };
  player.transponder.on = true;
  player.sosBeacon = true;
  callSos(run);
  bulletin(run, reportLine(eReport.Sos, { ship: label(player).toUpperCase(), pos: at(playerPos(run)) }), 'sos');
}

/** Fleet Command's answer: the tug puts out now and closes on the caller in her drifting frame. */
function answerSos(run: SectorRun, sos: Sos, now: number): void {
  const t = SECTOR_TUNING;
  sos.offset = { x: t.anchorage.x - playerPos(run).x, y: t.anchorage.y - playerPos(run).y };
  sos.launched = true;
  sos.launched_s = now;
  sos.due_s = now + Math.hypot(sos.offset.x, sos.offset.y) / t.service.tenderSpeed_kms;
  launchTug(run);
  bulletin(run, reportLine(eReport.TugSent, { min: Math.ceil((sos.due_s - now) / 60) }));
}

/** The beacon's call: Kestrel's position to everyone listening, the Royal Fleet Command included. */
function callSos(run: SectorRun): void {
  const { player } = run.duel;
  // Our captains hear it on the net and answer it as they answer any SOS (hunter.ts).
  run.imperial.inbox.push({ kind: 'sos', from: player.id, time: time(run), pos: { ...playerPos(run) } });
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
  if (sos && !sos.launched) return null;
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
  if (run.sos?.launched) {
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
    bulletin(run, reportLine(eReport.TugLost), 'sos');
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
  if (run.sos) return { pos, label: `TUG ${minutes(run.sos.due_s)} MIN` };
  if (run.tug?.phase === 'alongside') return { pos, label: `TUG REPAIR ${minutes(run.tug.until_s)} MIN` };
  return { pos, label: 'TUG RTB' };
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
  if (!sos.launched && now >= sos.reply_s) answerSos(run, sos, now);
  if (now < sos.due_s) return;
  player.helm.s.propellant = Math.max(player.helm.s.propellant, run.propellantCapacity);
  player.transponder.on = sos.transponder;
  player.sosBeacon = false;
  run.sos = null;
  // With something to mend, the crew stays alongside to repair her; otherwise the tug heads home.
  if (needsRepair(player)) {
    run.tug = { phase: 'alongside', started_s: now, until_s: now + SECTOR_TUNING.service.tugRepair_s, from: { ...playerPos(run) } };
    bulletin(run, reportLine(eReport.TugAlongsideRepair, { min: Math.ceil(SECTOR_TUNING.service.tugRepair_s / 60) }));
  } else {
    tugHome(run, now);
    bulletin(run, reportLine(eReport.TugAlongside));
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
  bulletin(run, reportLine(eReport.TugRepairComplete));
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
      bulletin(run, reportLine(eReport.TenderAtRv, { service: SERVICE_NAMES[service.kind], pos: at(service.point) }));
    }
    const alongside = distance(s.pos, service.point) < t.dockRadius_km && Math.hypot(s.vel.x, s.vel.y) < t.dockSpeed_kms;
    if (!alongside) continue;
    if (service.kind === eServiceKind.Supply) restockFull(run);
    else repairShip(player);
    delete run.services[service.kind];
    bulletin(run, reportLine(service.kind === eServiceKind.Supply ? eReport.SupplyComplete : eReport.RepairComplete));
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

/** Each tender's rendezvous on the NAV plot. New Khiva is on the sector chart (sectorMap.ts). */
export function servicePoints(run: SectorRun): { pos: Vec2; radius_km: number; label: string }[] {
  const t = SECTOR_TUNING;
  const now = time(run);
  const points: { pos: Vec2; radius_km: number; label: string }[] = [];
  for (const service of Object.values(run.services)) {
    if (!service) continue;
    const name = SERVICE_NAMES[service.kind].toUpperCase();
    points.push({
      pos: service.point, radius_km: t.dockRadius_km,
      label: service.waiting ? `${name} WAITING` : `${name} ${Math.ceil((service.due_s - now) / 60)} MIN`,
    });
  }
  return points;
}

/** Main tasks: one at a time; escalation groups and identify tasks come on top. */
const MAIN_TASKS: readonly eMissionKind[] = [eMissionKind.Hunt, eMissionKind.Destroy];
type TaskKind = keyof typeof SECTOR_TUNING.missions.weights;

/**
 * A round: one task per ring, nearest first, as many as the round allows. Tasks may cluster: each
 * goes, by an even roulette, near the round's bearing (within `clusterSpread_rad`) or anywhere.
 */
export function openRound(run: SectorRun): void {
  const m = SECTOR_TUNING.missions;
  const before = run.nextMissionId;
  const count = Math.min(m.rings_km.length, run.tier + 1);
  const bearing = 2 * Math.PI * run.random();
  for (let i = 0; i < count; i++) {
    const clustered = roulette([{ value: true, weight: 1 }, { value: false, weight: 1 }], run.random);
    openMission(run, m.rings_km[i], undefined, clustered ? bearing + m.clusterSpread_rad * (2 * run.random() - 1) : undefined);
  }
  const posted = run.nextMissionId - before;
  if (posted === 0) {
    run.nextMission_s = time(run) + m.retry_s;
    return;
  }
  bulletin(run, reportLine(eReport.NewOrders, { count: `${posted} ${posted === 1 ? 'TASK' : 'TASKS'}` }));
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
  ], run.random) ?? 'hunt';
  if (choice === 'hunt') openZone(run, placed(run, playerPos(run), band, bearing));
  else spawnSearcher(run, band, bearing);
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
    run.lostAt ??= run.duel.player.lossAt ?? time(run);
    run.survived_s = run.lostAt;
    if (!lossOver(run)) return;
    run.over = true;
    run.duel.status = eDuelStatus.Defeat;
    bulletin(run, reportLine(eReport.ShipLost, { ship: run.duel.player.identity.name.toUpperCase() }));
    return;
  }
  if (crossedInterval(before, encounter.timeTicks, 1)) directorSecond(run);
  run.survived_s = time(run);
}

/**
 * A lost ship's run ends with its crew outcome: immediate death, or completed evacuation.
 * Reactor aftermath continues independently. Until evacuation the director is silent.
 */
function lossOver(run: SectorRun): boolean {
  const player = run.duel.player;
  return player.loss === null || player.crew.status === eCrewStatus.Dead || player.crew.status === eCrewStatus.Evacuated;
}

/** Game seconds until the surviving crew finish evacuating, or null outside evacuation. */
export function evacuationCountdown(run: SectorRun): number | null {
  const crew = run.duel.player.crew;
  return crew.status === eCrewStatus.Evacuating && crew.evacuationAt !== null
    ? Math.max(0, crew.evacuationAt - time(run)) : null;
}

/** Game seconds until our lost ship's reactor goes up, or null when no countdown runs. */
export function blastCountdown(run: SectorRun): number | null {
  const countdown = run.duel.encounter.countdowns.find((entry) => entry.shipId === run.duel.player.id);
  return countdown ? Math.max(0, countdown.at - time(run)) : null;
}

export function advanceSectorFrame(run: SectorRun, steps: number): void {
  for (let i = 0; i < steps; i++) stepSectorRun(run);
}

export function openMissions(run: SectorRun): Mission[] {
  return run.missions.filter(mission => mission.status === eMissionStatus.Open);
}
