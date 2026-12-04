// A fleet's commander: the macro level. It forms ships into groups (a lone ship is a group of
// one), gives each group one general order and recalls a group as a whole. Inside a group the
// leader carries the order and every other member ESCORTS the leader over the formation's
// datalink; captains act on the situation themselves (hunter.ts). No micro-control.
//
// Orders down (to a group's leader): PATROL an area, RECON a point, ATTACK a reported enemy,
// and RECALL (the whole group flies to the fleet's rally point). Escort stations are set once,
// when the group forms; a lost leader is replaced by the next member, which takes the group's order.
//
// Reports up (captains, hunter.ts): CONTACT, LOST, COMPLETE, DAMAGE, WINCHESTER; and SOS, an open
// radio call every ship hears. The commander's picture is those reports alone:
//
//   CONTACT     free hunter groups within range ATTACK the reported position, nearest first,
//               until their worth (registry.ts RANK_VALUE, summed over members) matches the
//               contact's rank; an unidentified contact is weighed as rank II, a warship's middle
//   LOST        free hunter groups RECON where it was last held
//   COMPLETE    the group searches the furthest-on circle around the point (ASW datum search):
//               the time since the last report times the fastest cruise any ship flies
//   DAMAGE      a roulette for the reporter's group: RECALL with weight the share of the group's
//               hull lost, carry on with weight the share left (one spin per report)
//   WINCHESTER  a group with no torpedoes left in any armed member is recalled
//   SOS         every ship hears it; captains of the side decide to answer (hunter.ts)
// A fleet's commander: the macro level. It forms ships into groups (a lone ship is a group of
// one), gives each group one general order and recalls a group as a whole. Inside a group the
// leader carries the order and every other member ESCORTS the leader over the formation's
// datalink; captains act on the situation themselves (hunter.ts). No micro-control.
//
// Orders down (to a group's leader): PATROL an area, RECON a point, ATTACK a reported enemy,
// and RECALL (the whole group flies to the fleet's rally point). Escort stations are set once,
// when the group forms; a lost leader is replaced by the next member, which takes the group's order.
//
// Reports up (captains, hunter.ts): CONTACT, LOST, COMPLETE, DAMAGE, WINCHESTER; and SOS, an open
// radio call every ship hears. The commander's picture is those reports alone:
//
//   CONTACT     free hunter groups within range ATTACK the reported position, nearest first,
//               until their worth (registry.ts RANK_VALUE, summed over members) matches the
//               contact's rank; an unidentified contact is weighed as rank II, a warship's middle
//   LOST        free hunter groups RECON where it was last held
//   COMPLETE    the group searches the furthest-on circle around the point (ASW datum search):
//               the time since the last report times the fastest cruise any ship flies
//   DAMAGE      a roulette for the reporter's group: RECALL with weight the share of the group's
//               hull lost, carry on with weight the share left (one spin per report)
//   WINCHESTER  a group with no torpedoes left in any armed member is recalled
//   SOS         every ship hears it; captains of the side decide to answer (hunter.ts)
import { RANK_VALUE } from '../ship/registry';
import type { SpaceShip } from '../ship/spaceShip';
import { add, fromAngle, type Vec2 } from '../vec';
import { CRUISE_TUNING } from './cruise';
import { AiCaptain, HUNTER_TUNING, type CaptainOrder, type Report } from './hunter';
import { roulette } from './stateMachine/roulette';
import { eRank, type eSide } from '../ship/enums';
import { eGroupRole } from './enums';

export const COMMAND_TUNING = {
  /** A hunter group is sent at a contact report this close to it, km: beyond that the report is stale before it arrives. */
  huntRange_km: 40_000,
  /** Waypoints in a datum search. */
  searchPoints: 4,
} as const;

export interface Group {
  id: number;
  role: eGroupRole;
  /** The ship whose order the group follows (a convoy's guarded collier is not a member). */
  leader: number;
  /** Ships the commander orders: the leader (unless guarded) and its escorts. */
  members: number[];
  /** The ship the group guards instead of leading itself (a convoy's collier), if any. */
  guarded: number | null;
  /** The group's current general order. */
  task: Exclude<CaptainOrder, { kind: 'escort' }>;
  offsets: Map<number, Vec2>;
  recalled: boolean;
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
  /** Every SOS heard, for whoever else listens to the radio. */
  readonly sosHeard: Extract<Report, { kind: 'sos' }>[] = [];
  private ships: readonly SpaceShip[] = [];
  private nextGroup = 1;

  /** `rally`: where recalled groups go. */
  constructor(private readonly side: eSide, private readonly rally: Vec2, private readonly random: () => number) {}

  /**
   * Form a group and give it its order. The first ship leads, unless the group guards `guarded`;
   * every other member escorts the leader (or the guarded ship) on its offset.
   */
  form(members: readonly SpaceShip[], role: eGroupRole, task: GeneralOrder, offsets: readonly Vec2[] = [], guarded?: SpaceShip): Group {
    const group: Group = {
      id: this.nextGroup++, role, leader: guarded?.id ?? members[0].id, members: members.map((ship) => ship.id),
      guarded: guarded?.id ?? null, task, offsets: new Map(members.map((ship, i) => [ship.id, offsets[i] ?? { x: 0, y: 0 }])), recalled: false,
    };
    this.groups.push(group);
    this.ships = [...this.ships, ...members, ...(guarded ? [guarded] : [])];
    this.assign(group);
    return group;
  }

  /** The group a ship belongs to. */
  groupOf(id: number): Group | undefined {
    return this.groups.find((group) => group.members.includes(id));
  }

  /** A ship has left the sector. */
  forget(id: number): void {
    for (const group of this.groups) group.members = group.members.filter((member) => member !== id);
  }

  /** One step of the net: collect reports, answer them, keep the groups formed. Returns the reports. */
  step(ships: readonly SpaceShip[], time: number): Report[] {
    this.ships = ships;
    const own = ships.filter((ship) => ship.identity.side === this.side && !ship.weapons.destroyed && ship.controller instanceof AiCaptain);
    const captain = (ship: SpaceShip) => ship.controller as AiCaptain;
    for (const group of this.groups) this.reform(group);
    const reports = [...own.flatMap((ship) => captain(ship).takeReports()), ...this.intercepts.splice(0)];
    const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
    const freeHunters = (near: Vec2) => this.groups.filter((group) => {
      if (group.role !== eGroupRole.Hunter || group.recalled || group.task.kind !== 'patrol') return false;
      const leader = this.ship(group.leader);
      return leader !== undefined && distance(leader.helm.s.pos, near) <= COMMAND_TUNING.huntRange_km;
    });
    for (const report of reports) {
      const group = this.groupOf(report.from);
      switch (report.kind) {
        case 'sos':
          this.sosHeard.push(report);
          this.lastReport = { pos: { ...report.pos }, time: report.time };
          for (const ship of own) captain(ship).hearSos(report);
          break;
        case 'contact': {
          this.lastReport = { pos: { ...report.pos }, time: report.time };
          const enemy = RANK_VALUE[report.rank ?? eRank.II];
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
            this.order(group, { kind: 'patrol', route: this.datumSearch(report.pos, time), speed_kms: CRUISE_TUNING.approach_kms });
          }
          break;
        case 'damage':
          if (group && !group.recalled) {
            const left = this.hullShare(group);
            if (roulette([{ value: true, weight: 1 - left }, { value: false, weight: left }], this.random)) this.recall(group);
          }
          break;
        case 'winchester':
          if (group && !group.recalled && group.members.every((id) => {
            const ship = this.ship(id);
            return !ship || ship.blueprint.tubes === 0 || ship.weapons.magazine === 0;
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
    for (const id of group.members) this.captain(id)?.command(group.task);
  }

  private order(group: Group, task: GeneralOrder): void {
    group.task = task;
    if (group.guarded === null) this.captain(group.leader)?.command(task);
  }

  /** Give the leader the group's order and every other member its escort station. */
  private assign(group: Group): void {
    for (const id of group.members) {
      if (id === group.leader) {
        this.captain(id)?.command(group.task);
        continue;
      }
      const leader = group.leader;
      this.captain(id)?.command({
        kind: 'escort', offset: group.offsets.get(id) ?? { x: 0, y: 0 },
        leader: () => {
          const ship = this.ship(leader);
          return ship ? { ...ship.helm.s.pos } : null;
        },
      });
    }
  }

  /** Drop lost members; a lost leader (or guarded ship) is replaced by the next member. */
  private reform(group: Group): void {
    group.members = group.members.filter((id) => this.ship(id) !== undefined);
    if (group.members.length === 0 || this.ship(group.leader)) return;
    // The guarded ship is gone: the escorts become hunters after whoever was last reported.
    if (group.guarded !== null) {
      group.guarded = null;
      group.role = eGroupRole.Hunter;
      if (!group.recalled && this.lastReport) group.task = { kind: 'attack', point: this.lastReport.pos };
    }
    group.leader = group.members[0];
    group.offsets.set(group.leader, { x: 0, y: 0 });
    this.assign(group);
  }

  /** A group's worth: the rank values of its members still in the sector. */
  private worth(group: Group): number {
    return group.members.reduce((sum, id) => sum + RANK_VALUE[this.ship(id)?.identity.rank ?? eRank.IV], 0);
  }

  /** The share of the group's hull points left, 0–1, over the members still in the sector. */
  private hullShare(group: Group): number {
    let left = 0;
    let full = 0;
    for (const id of group.members) {
      const ship = this.ship(id);
      if (!ship) continue;
      full += ship.units.hull.structure.spec.maxPoints;
      left += ship.units.hull.structure.spec.maxPoints * ship.units.hull.structure.health;
    }
    return full > 0 ? left / full : 0;
  }

  private ship(id: number): SpaceShip | undefined {
    return this.ships.find((ship) => ship.id === id && !ship.weapons.destroyed);
  }

  private captain(id: number): AiCaptain | undefined {
    const controller = this.ship(id)?.controller;
    return controller instanceof AiCaptain ? controller : undefined;
  }

  /**
   * A datum search around `point`: waypoints on the furthest-on circle, the distance the enemy can
   * have covered since the last report at the fastest cruise any ship flies (at least a leg).
   */
  private datumSearch(point: Vec2, time: number): Vec2[] {
    const since = this.lastReport ? Math.max(0, time - this.lastReport.time) : 0;
    const radius = Math.max(HUNTER_TUNING.leg_km, since * CRUISE_TUNING.evade_kms);
    const start = 2 * Math.PI * this.random();
    return Array.from({ length: COMMAND_TUNING.searchPoints }, (_, i) =>
      add(point, fromAngle(start + 2 * Math.PI * i / COMMAND_TUNING.searchPoints, radius)));
  }
}
