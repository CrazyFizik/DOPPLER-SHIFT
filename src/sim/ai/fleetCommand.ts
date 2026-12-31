// A fleet's commander: the macro level. It forms ships into groups (a lone ship is a group of
// one), gives each group one general order and recalls a group as a whole. Inside a group the
// leader carries the order and every other member ESCORTS the leader over the formation's
// datalink; captains act on the situation themselves (hunter.ts). No micro-control.
//
// Orders down (to a group's leader): PATROL an area, RECON a point, ATTACK a reported enemy,
// and RECALL (the whole group flies to the fleet's rally point). Sector squadrons set their
// stations per leg. A lost leader is replaced by the next member, which takes the group's order.
//
// Reports up (captains, hunter.ts): CONTACT, LOST, COMPLETE, DAMAGE, WINCHESTER; and SOS, an open
// radio call every ship hears. The commander's picture is those reports alone:
//
//   CONTACT     free hunter groups within range ATTACK the reported position, nearest first,
//               until their worth (registry.ts RANK_VALUE, summed over members) matches the
//               contact's rank; an unidentified contact is weighed as rank II, a warship's middle
//   LOST        free hunter groups RECON where it was last held
//   COMPLETE    a hunter group searches the furthest-on circle around the point (ASW datum
//               search): the time since the last report times the fastest cruise any ship
//               flies; a patrol group returns to the area it was formed to hold
//   DAMAGE      a roulette for the reporter's group: RECALL with weight the share of the group's
//               hull lost, carry on with weight the share left (one spin per report)
//   WINCHESTER  a group with no torpedoes left in any armed member is recalled
//   SOS         every ship hears it; captains of the side decide to answer (hunter.ts)
//   (post)      a PATROL group holds a post, the circle round its patrol route: its captains see
//               everything, and the post's pull weighs going out and breaking off (hunter.ts
//               `postPull`); a HUNTER group goes anywhere. A group's leader always searches.
//   READY       the group asks for an order: RECON where the enemy was last reported if that is
//               fresh, else a datum search around the caller; a recalled group asking at the
//               rally point is released first
//
// A captain who is not an AI (the player) talks on the same net: its reports go into `inbox`,
// and the orders for its group are read from the group's task.
//
// Reports travel by radio: each one is a burst from the captain's comms
// terminal, and the command station at the rally point hears it only within the link budget.
// Delivery only fills the inbox. The command update chooses how to react.
import { designAcceleration } from '../blueprints';
import { setAccelLimit } from '../ship/flightState';
import { RANK_VALUE } from '../ship/registry';
import type { SpaceShip } from '../ship/spaceShip';
import { add, fromAngle, length, sub, type Vec2 } from '../vec';
import { Formation } from './Formation';
import { CRUISE_TUNING } from './cruise';
import { AiCaptain, type CaptainOrder, type Post, type Report } from './hunter';
import { roulette } from './stateMachine/roulette';
import { eShipRank, eService, type eSide } from '../ship/enums';
import { eGroupRole, eGroupTemplate } from './enums';
import { BandPlan } from '../comms/BandPlan';
import { LinkBudget } from '../comms/LinkBudget';

export const COMMAND_TUNING = {
  /** A hunter group is sent at a contact report this close to it, km: beyond that the report is stale before it arrives. */
  huntRange_km: 40_000,
  /** READY: an enemy report younger than this is worth a recon, s. */
  readyFresh_s: 1_800,
  /** READY: a recalled group this close to the rally point is released for tasking, km. */
  rallyReached_km: 1_000,
  /** Waypoints in a datum search. */
  searchPoints: 4,
  /** A datum search's smallest radius, km: a box several legs across, not one leg. */
  searchMin_km: 2_500,
  /** A formation's guide burns at this share of its weakest member's acceleration ceiling, so the
   * escorts keep room to hold station, as a fleet steams below its slowest ship's top speed. */
  formationPace: 0.9,
} as const;

export interface Group {
  id: number;
  role: eGroupRole;
  /** Establishment at commissioning. Losses and new orders do not change it. */
  readonly template?: eGroupTemplate;
  /** The ship whose order the group follows (a convoy's guarded collier is not a member). */
  leader: number;
  /** Ships the commander orders: the leader (unless guarded) and its escorts. */
  members: number[];
  /** The ship the group guards instead of leading itself (a convoy's collier), if any. */
  guarded: number | null;
  /** The group's current general order. */
  task: Exclude<CaptainOrder, { kind: 'escort' }>;
  /** The order the group was formed with: a patrol group goes back to it when a recon is done. */
  home: Exclude<CaptainOrder, { kind: 'escort' }>;
  offsets: Map<number, Vec2>;
  formation?: Formation;
  recalled: boolean;
  /** Optional common transit profile on long sector legs. */
  transit?: number;
  /** Recipients of the current leg, which may change even within one assignment. */
  legRecipients?: Set<number>;
}

type GeneralOrder = Exclude<CaptainOrder, { kind: 'escort' }>;

export class FleetCommand {
  /** Where the enemy was last reported (a contact, a loss, an SOS) and when. */
  lastReport: { pos: Vec2; time: number } | null = null;
  readonly groups: Group[] = [];
  /**
   * Enemy positions heard on the radio (an enemy's SOS): answered on the next step as a captain's
   * contact report is.
   */
  readonly intercepts: Extract<Report, { kind: 'contact' }>[] = [];
  /** Every SOS its captains called, heard here or not: the other side's station may hear it (sector.ts). */
  readonly sosCalls: Extract<Report, { kind: 'sos' }>[] = [];
  /** Reports on the net from captains who are not AIs (the player's radio calls), answered on the next step. */
  readonly inbox: Report[] = [];
  private ships: readonly SpaceShip[] = [];
  private nextGroup = 1;

  /** `rally`: where recalled groups go, and where the command station listens. */
  constructor(private readonly side: eSide, private readonly rally: Vec2, private readonly random: () => number) {}

  /**
   * Form a group and give it its order. The first ship leads, unless the group guards `guarded`;
   * every other member escorts the leader (or the guarded ship) on its offset.
   */
  form(members: readonly SpaceShip[], role: eGroupRole, task: GeneralOrder, offsets: readonly Vec2[] | Formation = [],
    guarded?: SpaceShip, template?: eGroupTemplate): Group {
    // A type in formation service (ships.json `service`) always deploys in company; an
    // independent type may sail alone.
    if (members.length + (guarded ? 1 : 0) < 2 && members.some((ship) => ship.blueprint.service === eService.Formation)) {
      throw new RangeError(`${members[0].blueprint.name} serves in formation: it cannot form a group alone`);
    }
    const stations = offsets instanceof Formation
      ? members.map((_, i) => offsets.Offset(i + (guarded ? 1 : 0)))
      : Formation.Fixed(members.map(ship => ship.blueprint), offsets, guarded?.blueprint);
    const group: Group = {
      id: this.nextGroup++, role, template, leader: guarded?.id ?? members[0].id, members: members.map((ship) => ship.id),
      guarded: guarded?.id ?? null, task, home: task, recalled: false,
      formation: offsets instanceof Formation ? offsets : undefined,
      offsets: new Map(members.map((ship, i) => [ship.id, stations[i]])),
    };
    this.groups.push(group);
    this.ships = [...this.ships, ...members, ...(guarded ? [guarded] : [])];
    this.assign(group);
    return group;
  }

  /** Whether the command station decodes `ship`'s report: its terminal works and the station lies within its reach. */
  hears(ship: SpaceShip): boolean {
    const terminal = ship.units.avionics.comms;
    if (!terminal.CanLink) return false;
    const distance = Math.hypot(ship.helm.s.pos.x - this.rally.x, ship.helm.s.pos.y - this.rally.y);
    return LinkBudget.Delivers(terminal.Transmitter, terminal.Band_GHz, distance, BandPlan.Station.gain_dBi, BandPlan.Station.noiseTemperature_K);
  }

  /** Whether the command station decodes `ship`'s SOS beacon. */
  hearsDistress(ship: SpaceShip): boolean {
    return ship.beacon.ReachesStation(Math.hypot(ship.helm.s.pos.x - this.rally.x, ship.helm.s.pos.y - this.rally.y));
  }

  /** A captain's reports go out as one burst on its terminal; the station gets them if it hears the ship. */
  private overNet(ship: SpaceShip | undefined, reports: Report[], time: number): Report[] {
    if (reports.length === 0 || !ship) return [];
    ship.units.avionics.comms.Burst(time);
    return this.hears(ship) ? reports : [];
  }

  /** The group a ship belongs to. */
  groupOf(id: number): Group | undefined {
    return this.groups.find((group) => group.members.includes(id));
  }

  /** A ship has left the sector. */
  forget(id: number): void {
    for (const group of this.groups) group.members = group.members.filter((member) => member !== id);
  }

  /** Reconcile the physical roster independently of the legacy contact responder. */
  reconcile(ships: readonly SpaceShip[]): void {
    this.ships = ships;
    for (const group of this.groups) this.reform(group);
  }

  /** Translate an already delivered fleet order into formation and helm instructions. */
  sail(group: Group, route: readonly Vec2[], speed_kms: number, recipients?: ReadonlySet<number>, post?: Post): void {
    // A late receipt assigns the existing leg to that wing without rotating the rest of the group.
    if (!recipients || recipients.has(group.leader) || group.transit === undefined)
    {
      const leader = this.ship(group.leader);
      const point = post?.ambush ?? route[0];
      if (leader && point && group.formation)
      {
        group.formation.Align(sub(point, leader.helm.s.pos));
        this.Stations(group);
      }
      group.transit = speed_kms;
      group.task = { kind: 'patrol', route, speed_kms, post };
      group.home = group.task;
      if (group.formation) group.legRecipients = new Set(recipients ?? group.members);
    }
    else if (group.legRecipients)
    {
      for (const id of recipients) group.legRecipients.add(id);
    }
    this.assign(group, recipients);
  }

  /** One step of the net: collect reports, answer them, keep the groups formed. Returns the reports. */
  step(ships: readonly SpaceShip[], time: number): Report[] {
    this.ships = ships;
    const own = ships.filter((ship) => ship.identity.side === this.side && !ship.Destroyed && ship.controller instanceof AiCaptain);
    const captain = (ship: SpaceShip) => ship.controller as AiCaptain;
    for (const group of this.groups) this.reform(group);
    const isSos = (report: Report): report is Extract<Report, { kind: 'sos' }> => report.kind === 'sos';
    const fromCaptains = own.flatMap((ship) => {
      const sent = captain(ship).takeReports();
      // An SOS goes out on the ship's beacon, everything else on its terminal.
      const calls = sent.filter(isSos);
      this.sosCalls.push(...calls);
      return [...calls.filter(() => this.hearsDistress(ship)), ...this.overNet(ship, sent.filter((report) => !isSos(report)), time)];
    });
    const fromInbox = this.inbox.splice(0).filter((report) => {
      const ship = this.ship(report.from);
      return isSos(report) ? ship !== undefined && this.hearsDistress(ship) : this.overNet(ship, [report], time).length > 0;
    });
    const reports = [...fromCaptains, ...fromInbox, ...this.intercepts.splice(0)];
    const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
    const freeHunters = (near: Vec2) => this.groups.filter((group) => {
      if (group.template === eGroupTemplate.Garrison || group.role !== eGroupRole.Hunter || group.recalled || group.task.kind !== 'patrol') return false;
      const leader = this.ship(group.leader);
      return leader !== undefined && distance(leader.helm.s.pos, near) <= COMMAND_TUNING.huntRange_km;
    });
    for (const report of reports) {
      const group = this.groupOf(report.from);
      // Station watches can raise an alarm. Routine readiness and relief reports cannot send them away.
      if (group?.template === eGroupTemplate.Garrison && report.kind !== 'contact'
        && report.kind !== 'lost' && report.kind !== 'sos') continue;
      switch (report.kind) {
        case 'sos':
          this.lastReport = { pos: { ...report.pos }, time: report.time };
          for (const ship of own) captain(ship).hearSos(report);
          break;
        case 'contact': {
          this.lastReport = { pos: { ...report.pos }, time: report.time };
          const enemy = RANK_VALUE[report.rank ?? eShipRank.II];
          let sent = 0;
          const near = freeHunters(report.pos).sort((a, b) =>
            distance(this.ship(a.leader)!.helm.s.pos, report.pos) - distance(this.ship(b.leader)!.helm.s.pos, report.pos));
          for (const hunters of near) {
            if (sent >= enemy) break;
            this.order(hunters, { kind: 'attack', point: report.pos });
            sent += this.worth(hunters);
          }
          break;
        }
        case 'lost':
          this.lastReport = { pos: { ...report.pos }, time: report.time };
          for (const hunters of freeHunters(report.pos)) this.order(hunters, { kind: 'recon', point: report.pos });
          break;
        case 'complete':
          if (group && !group.recalled && group.leader === report.from) {
            this.order(group, group.role === eGroupRole.Patrol ? group.home
              : { kind: 'patrol', route: this.datumSearch(report.pos, time), speed_kms: CRUISE_TUNING.approach_kms });
          }
          break;
        case 'damage':
          if (group && !group.recalled) {
            const left = this.hullShare(group);
            if (roulette([{ value: true, weight: 1 - left }, { value: false, weight: left }], this.random)) this.recall(group);
          }
          break;
        case 'ready': {
          if (!group || group.leader !== report.from) break;
          if (group.recalled) {
            if (distance(report.pos, this.rally) > COMMAND_TUNING.rallyReached_km) break;
            group.recalled = false;
          }
          const fresh = this.lastReport && time - this.lastReport.time <= COMMAND_TUNING.readyFresh_s ? this.lastReport : null;
          this.order(group, fresh ? { kind: 'recon', point: { ...fresh.pos } }
            : { kind: 'patrol', route: this.datumSearch(report.pos, time), speed_kms: CRUISE_TUNING.approach_kms });
          break;
        }
        case 'winchester':
          if (group && !group.recalled && group.members.every((id) => {
            const ship = this.ship(id);
            return !ship || ship.blueprint.tubes === 0 || ship.Bay.Total === 0;
          })) this.recall(group);
          break;
      }
    }
    return reports;
  }

  /** RECALL: the whole group flies to the rally point; the commander gives it no more orders. */
  recall(group: Group): void {
    group.recalled = true;
    group.task = { kind: 'patrol', route: [this.rally], speed_kms: CRUISE_TUNING.evade_kms };
    for (const id of group.members) this.captain(id)?.command({ ...group.task, company: () => FleetCommand.Company(group) });
  }

  private order(group: Group, task: GeneralOrder): void {
    group.task = task;
    if (group.guarded === null) this.captain(group.leader)?.command(this.held(group, task));
  }

  /**
   * The order as the leader gets it: it leads while the group has more than one ship, and a patrol
   * group's own patrol carries the post it holds.
   */
  private held(group: Group, task: GeneralOrder): CaptainOrder {
    const leads = () => group.members.length > 1;
    const company = () => FleetCommand.Company(group);
    if (task.kind !== 'patrol') return { ...task, leads, company };
    const post = task === group.home ? this.post(group) : null;
    return post ? { ...task, post, leads, company } : { ...task, leads, company };
  }

  /** The post a patrol group holds: the circle round its formed patrol route. Null for others. */
  private post(group: Group): Post | null {
    if (group.role !== eGroupRole.Patrol || group.home.kind !== 'patrol' || group.home.route.length === 0) return null;
    if (group.home.post) return group.home.post;
    const route = group.home.route;
    const center = { x: route.reduce((sum, p) => sum + p.x, 0) / route.length, y: route.reduce((sum, p) => sum + p.y, 0) / route.length };
    const reach = Math.max(...route.map((p) => Math.hypot(p.x - center.x, p.y - center.y)));
    return { center, radius_km: reach };
  }

  private Stations(group: Group): void
  {
    if (!group.formation) return;
    if (group.members.length === 2 && group.guarded === null)
    {
      const lead = this.ship(group.leader);
      const wing = this.ship(group.members[1]);
      if (lead && wing)
      {
        const relative = sub(wing.helm.s.pos, lead.helm.s.pos);
        if (wing.units.avionics.comms.Reaches(lead.units.avionics.comms, length(relative)))
          group.formation.NearestFlank(relative);
      }
    }
    group.offsets.clear();
    for (const [index, id] of group.members.entries()) group.offsets.set(id, group.formation.Offset(index + (group.guarded === null ? 0 : 1)));
  }

  /** Ships sailing together now: the members left and the ship they guard. */
  private static Company(group: Group): number {
    return group.members.length + (group.guarded === null ? 0 : 1);
  }

  /** Give the leader the group's order and every other member its escort station. */
  private assign(group: Group, recipients?: ReadonlySet<number>): void {
    const post = this.post(group);
    this.pace(group);
    for (const id of group.members) {
      if (recipients && !recipients.has(id)) continue;
      if (id === group.leader) {
        this.captain(id)?.command(this.held(group, group.task));
        continue;
      }
      const leader = group.leader;
      const task = group.task;
      this.captain(id)?.command({
        kind: 'escort', offset: group.offsets.get(id) ?? { x: 0, y: 0 }, company: () => FleetCommand.Company(group),
        transit: group.transit,
        berth: group.transit && group.task.kind === 'patrol' ? group.task.route[0] : undefined,
        leader: () => {
          const ship = this.ship(leader);
          if (!ship) return null;
          const { pos, vel } = ship.helm.s;
          if (!group.formation || !group.transit) return { ...pos };
          const wing = this.ship(id);
          if (task !== group.task || group.legRecipients?.has(leader) === false || !wing) return null;
          if (!ship.units.avionics.comms.Reaches(wing.units.avionics.comms, length(sub(pos, wing.helm.s.pos)))) return null;
          return { ...pos, motion: { leader, velocity: { ...vel } } };
        },
        // An ambush can be opened by any member. It conveys readiness only, never a contact.
        alert: () => post?.alert?.(id) ?? this.captain(leader)?.engaged ?? false,
        post: () => (group.task === group.home ? post : null),
      });
    }
  }

  /** A formation's guide keeps below its weakest member's ceiling; every other member keeps its own. */
  private pace(group: Group): void {
    const ships = group.members.map((id) => this.ship(id)).filter((ship): ship is SpaceShip => ship !== undefined);
    if (ships.length === 0) return;
    const weakest = Math.min(...ships.map((ship) => designAcceleration(ship.blueprint)));
    const share = group.formation?.GuideShare(COMMAND_TUNING.formationPace);
    for (const ship of ships) {
      const guide = share !== undefined && ship.id === group.leader && ships.length > 1;
      setAccelLimit(ship.helm, guide ? weakest * share : designAcceleration(ship.blueprint));
    }
  }

  /** Drop lost members; a lost leader (or guarded ship) is replaced by the next member. */
  private reform(group: Group): void {
    group.members = group.members.filter((id) => this.ship(id) !== undefined);
    if (group.offsets.size !== group.members.length)
    {
      for (const id of group.offsets.keys())
      {
        if (group.members.includes(id)) continue;
        group.offsets.delete(id);
        group.legRecipients?.delete(id);
      }
    }
    if (group.members.length === 0 || this.ship(group.leader)) return;
    // The guarded ship is gone: the escorts become hunters after whoever was last reported.
    if (group.guarded !== null) {
      group.guarded = null;
      group.role = eGroupRole.Hunter;
      if (!group.recalled && this.lastReport) group.task = { kind: 'attack', point: this.lastReport.pos };
    }
    // Promotion cannot deliver an order. Prefer a survivor who already has this leg.
    const briefed = group.legRecipients;
    const next = briefed ? group.members.findIndex(id => briefed.has(id)) : 0;
    if (next > 0) group.members.unshift(...group.members.splice(next, 1));
    group.leader = group.members[0];
    if (group.formation) {
      // The first survivor may already occupy the opposite wing. Keep the flank that
      // fits the last assigned berths without consulting unreported ship positions.
      if (group.members.length > 2) {
        const previous = group.offsets.get(group.members[1])!;
        group.formation.NearestFlank(sub(previous, group.offsets.get(group.leader)!));
      }
      this.Stations(group);
    }
    else {
      // Keep the other fixed stations relative to the promoted hull, including on a carrier loss.
      const anchor = group.offsets.get(group.leader)!;
      for (const [id, offset] of group.offsets) group.offsets.set(id, sub(offset, anchor));
    }
    this.assign(group, briefed);
  }

  /** A group's worth: the rank values of its members still in the sector. */
  private worth(group: Group): number {
    return group.members.reduce((sum, id) => sum + RANK_VALUE[this.ship(id)?.identity.rank ?? eShipRank.IV], 0);
  }

  /** The share of the group's hull points left, 0–1, over the members still in the sector. */
  private hullShare(group: Group): number {
    let left = 0;
    let full = 0;
    for (const id of group.members) {
      const ship = this.ship(id);
      if (!ship) continue;
      full += ship.units.hull.structure.spec.maxIntegrity;
      left += ship.units.hull.structure.integrity;
    }
    return full > 0 ? left / full : 0;
  }

  private ship(id: number): SpaceShip | undefined {
    return this.ships.find((ship) => ship.id === id && !ship.Destroyed);
  }

  private captain(id: number): AiCaptain | undefined {
    const controller = this.ship(id)?.controller;
    return controller instanceof AiCaptain ? controller : undefined;
  }

  /**
   * A datum search around `point`: waypoints on the furthest-on circle, the distance the enemy can
   * have covered since the last report at the fastest cruise any ship flies (at least `searchMin_km`).
   */
  private datumSearch(point: Vec2, time: number): Vec2[] {
    const since = this.lastReport ? Math.max(0, time - this.lastReport.time) : 0;
    const radius = Math.max(COMMAND_TUNING.searchMin_km, since * CRUISE_TUNING.evade_kms);
    const start = 2 * Math.PI * this.random();
    return Array.from({ length: COMMAND_TUNING.searchPoints }, (_, i) =>
      add(point, fromAngle(start + 2 * Math.PI * i / COMMAND_TUNING.searchPoints, radius)));
  }
}
