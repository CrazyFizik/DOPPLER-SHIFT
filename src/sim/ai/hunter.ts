// Hunter reads the same contacts and warnings as the player. Its patrol and escape legs are
// scenario waypoints. Unidentified contacts can prompt a search while patrol continues.
//
// The captain is three probabilistic state machines (stateMachine/machine.ts) stepped together on
// each decision:
//   HELM     patrol ⇄ contact; a seeker on us sends a ship with no target to evade, while one in
//            contact chooses: evade (`evade`) or fight on. A captain with a post
//            (a patrol group's route circle) feels its pull (`postPull`): it goes out to a target
//            at a rate that falls with the target's distance from the post, and breaks off at a
//            rate that grows with its own. Every helm choice stands for `dwell_s` before it is
//            weighed again; the moves and the EW suite. The helm never touches the LOCK.
//   WEAPONS  hold → aim → salvo → hold. A crew works up a fire solution after the alarm: hold →
//            aim with a constant chance per decision (mean `reaction_s`), so ships answer one by
//            one, not all at once. From aim a roulette over every torpedo it could fire now and
//            "wait", weighted by expected damage (weaponChoice.ts), so a good shot is near-certain
//            and a poor one is sometimes taken, sometimes held for a better track.
//   LOCK     support, a new shot, identification and going dark compete by weight. Staying is a
//            weighted choice too, not a compulsory hold. The helm's target is independent.
// A contact is hostile once identified: by IFF, by a launch, or by ESM recognising its radar set.
import { DecisionClock, SIM_DT } from '../clock';
import { createRng, mix } from '../rng';
import type { Controller, Order, SpaceShip } from '../ship/spaceShip';
import { trackRelation } from '../ship/registry';
import { shipView, type ShipView, type TrackView } from '../ship/view';
import { launchRequiresIllumination, TORPEDO_TYPES, TORPEDOES, type TorpedoType } from '../weapons/torpedoBlueprints';
import { hasSeekerTarget, requiresIllumination } from '../weapons/torpedo';
import { Cruise, CRUISE_TUNING } from './cruise';
import { StateMachine, type Choice, type State } from './stateMachine/machine';
import { fireOptions, loaderPlan, readyTubes, seekerChance, type FireOption } from './weaponChoice';
import { eFireControlDecision } from './enums';
import { eGuidanceMode } from '../weapons/enums';
import type { Vec2 } from '../vec';
import { type eRank, eRelation, eUnitStatus } from '../ship/enums';
import { eTrackMode, eTrackStatus, eBroadcastRole } from '../sensors/enums';

export const HUNTER_TUNING = {
  decide_s: 5,
  /** A datalink torpedo is fired only at a ranged track this close (it rides our track and LOCK). */
  fireRange_km: 12_000,
  /** Salvo of two, then wait. */
  salvo: 2,
  salvoInterval_s: 600,
  /** Close to this range of the target, then hold. */
  standoff_km: 7_000,
  /**
   * Mean time a crew takes from the first hostile contact to a fire solution, s: five game
   * minutes, a long watch's pace (plot, classify, report, order). The chance per decision is
   * 1 − exp(−decide_s / reaction_s), so reaction times scatter widely from ship to ship.
   */
  reaction_s: 300,
  /**
   * A seeker on us while in contact: the chance the captain evades (EW suite, escape leg) rather
   * than fights on. Slightly more cautious than bold.
   */
  evade: 0.6,
  /** A helm choice stands this long before it is weighed again, s: long enough to act on it. */
  dwell_s: 120,
  /**
   * Mean time before a captain lights an unidentified ship in fire-control range with its LOCK,
   * s: the lock's looks identify it several times sooner than the search radar's (sensor-model
   * 7.6), at the price of a warning on the other ship's RWR. Two minutes, a search frame or two.
   */
  probe_s: 120,
  /** Dimensionless FC utilities. Every feasible alternative keeps a nonzero chance. */
  fireControl: {
    support: 4,
    attack: 1,
    dark: 0.05,
    threatenedDark: 2,
    escortDark: 4,
    /** Support is less valuable after an autonomous receiver has already acquired. */
    autonomousSupport: 0.25,
    /** Soft persistence: reconsider with probability 1 - exp(-decide_s / reconsider_s). */
    reconsider_s: 60,
  },
  /**
   * The longest leg of any move order. A goTo far away is flown bang-bang (full thrust to the
   * midpoint, then braking) and peaks at √(a·d): 5 km/s over 10,000 km. Legs of this length keep
   * patrols, approaches and escapes near 1–1.5 km/s; the next leg follows on arrival.
   */
  leg_km: 800,
  /** A patrol waypoint counts as reached within this distance. */
  reached_km: 20,
  /**
   * SOS only in distress: hull at or below this percent (one more full FAST burst on a corvette,
   * a fifth of its hull, would leave almost nothing), tanks dry, or no drive or flight computer.
   */
  distressHull: 30,
} as const;

/** The next leg toward a point: the point itself, or `leg_km` along the way to it. */
export function legToward(from: Vec2, to: Vec2, leg = HUNTER_TUNING.leg_km): Vec2 {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= leg) return { ...to };
  return { x: from.x + dx * leg / distance, y: from.y + dy * leg / distance };
}

/** The post a patrol group holds: the circle round its patrol route. */
export interface Post { center: Vec2; radius_km: number }

/**
 * The pull of a post on a point (owner, 06.12): w = exp(−(D/L)²), D the point's distance outside
 * the post's circle and L = `fireRange_km`, the reach of a datalink torpedo shot: an enemy within
 * it threatens the post. 1 inside the circle and for a captain without a post.
 */
export function postPull(post: Post | null, at: Vec2): number {
  if (!post) return 1;
  const outside = Math.max(0, Math.hypot(at.x - post.center.x, at.y - post.center.y) - post.radius_km);
  return Math.exp(-((outside / HUNTER_TUNING.fireRange_km) ** 2));
}

/**
 * What a commander orders a captain (fleetCommand.ts): general orders, not helm commands.
 * PATROL an area (its route; `post`: the post a patrol group holds); RECON a point; ATTACK a
 * reported enemy; ESCORT a ship, keeping station off it over the formation's datalink (`leader`
 * gives its position, null once it is lost; `alert`, whether the leader is engaged; `post`, the
 * group's post while it holds one). `leads`: the captain leads a group of more than one ship.
 * Whatever the order, the captain fights what its own sensors find and evades a seeker.
 *
 * Radar discipline in a group (owner, 06.12): the leader of a group always searches, which is
 * what a patrol is for; an escort keeps its radar dark until the leader is engaged or a radar or
 * seeker is on the escort itself. A ship on its own lights its radar on the situation.
 */
export type CaptainOrder =
  | { kind: 'patrol'; route: readonly Vec2[]; speed_kms?: number; post?: Post; leads?: () => boolean }
  | { kind: 'recon' | 'attack'; point: Vec2; leads?: () => boolean }
  | { kind: 'escort'; leader: () => Vec2 | null; offset: Vec2; alert?: () => boolean; post?: () => Post | null };

/**
 * What a captain reports up (fleetCommand.ts):
 *   CONTACT     a hostile track from its own sensors: the estimate, not the truth
 *   LOST        a reported contact no longer held: where it was last
 *   COMPLETE    a recon or attack order reached its point and found nothing
 *   DAMAGE      the hull took a hit: what is left of it, percent
 *   WINCHESTER  no torpedoes left aboard
 *   SOS         under fire or a seeker on the ship: an open radio call every ship hears
 *   READY       ready for tasking: the group asks its commander for an order (a human captain's
 *               call; the commander answers it as it answers any captain)
 */
export type Report =
  | { kind: 'contact'; from: number; time: number; pos: Vec2; uncertainty: number; track: number; rank?: eRank }
  | { kind: 'lost'; from: number; time: number; pos: Vec2; track: number }
  | { kind: 'complete'; from: number; time: number; pos: Vec2; order: 'recon' | 'attack' }
  | { kind: 'damage'; from: number; time: number; pos: Vec2; hull: number }
  | { kind: 'winchester'; from: number; time: number; pos: Vec2 }
  | { kind: 'sos'; from: number; time: number; pos: Vec2 }
  | { kind: 'ready'; from: number; time: number; pos: Vec2 };

/** What both machines read and write on one decision. */
interface Decision {
  ship: SpaceShip;
  view: ShipView;
  time: number;
  own: Vec2;
  tracks: TrackView[];
  hostile: TrackView[];
  /** The nearest hostile contact with a position: the one the helm closes on. */
  target: TrackView | undefined;
  /** The post held now, or null. */
  post: Post | null;
  /** A LOCK, a launch or a seeker on us: the post's pull no longer holds the captain back. */
  threat: boolean;
  orders: Order[];
}

const range = (d: Decision, t: TrackView): number => (t.pos ? Math.hypot(t.pos.x - d.own.x, t.pos.y - d.own.y) : Infinity);

export class AiCaptain implements Controller {
  private lastSalvo = -Infinity;
  private escape: Vec2 | null = null;
  private patrolIndex = 0;
  /** The patrol state was entered on this decision (the arrival test waits one decision). */
  private freshPatrol = true;
  /** Legs are flown burn, coast, burn: a coasting ship is dark to infrared (cruise.ts). */
  private readonly cruise = new Cruise();
  private readonly helm: StateMachine<Decision>;
  /** When the helm last chose (entered a state or chose to fight on), s: for `dwell_s`. */
  private helmSince = -Infinity;
  private readonly fireControl: StateMachine<Decision>;
  private fireControlTarget: number | null = null;
  private fireControlDecided = false;
  private readonly random: () => number;
  private readonly weapons: StateMachine<Decision>;
  /** The commander's order beyond the standing patrol, or null. */
  private order: Exclude<CaptainOrder, { kind: 'patrol' }> | null = null;
  /** The post the standing patrol holds, or null: a free patrol fights wherever it finds the enemy. */
  private post: Post | null = null;
  /** Whether the captain leads a group now (its radar always searches), or null on its own. */
  private leads: (() => boolean) | null = null;
  /** Reports for the commander since the last `takeReports`. */
  private outbox: Report[] = [];
  /** Hull at the last decision: a drop means the ship is under fire. */
  private lastHull: number | null = null;
  /** Where each hostile track was last reported, by track number. */
  private readonly reported = new Map<number, Vec2>();
  /** WINCHESTER has been reported (once per empty magazine). */
  private emptyReported = false;
  private shipId = -1;
  /** Patrol speed, km/s: a zone patrol idles, a searcher sweeps, an escort keeps the convoy's pace. */
  private patrolSpeed: number;

  /** Mean time to a fire solution, s (`HUNTER_TUNING.reaction_s`; 0: at once, for trials). */
  private readonly reaction_s: number;
  private readonly decisions: DecisionClock;

  constructor(private patrol: readonly Vec2[], tick = 0, seed = 1, options: { patrolSpeed_kms?: number; reaction_s?: number } = {}) {
    this.decisions = new DecisionClock(HUNTER_TUNING.decide_s, tick);
    this.patrolSpeed = options.patrolSpeed_kms ?? CRUISE_TUNING.patrol_kms;
    this.reaction_s = options.reaction_s ?? HUNTER_TUNING.reaction_s;
    this.random = createRng(seed);
    this.helm = new StateMachine(this.helmStates(), 'patrol', this.random);
    this.weapons = new StateMachine(this.weaponStates(), 'hold', this.random);
    this.fireControl = new StateMachine(this.fireControlStates(), eFireControlDecision.Idle, createRng(mix(seed, 0x4643)));
  }

  orders(ship: SpaceShip, dt = SIM_DT): Order[] {
    const time = this.decisions.advance(dt);
    if (time === undefined) return [];
    // The value of supporting our own rounds comes from their telemetry, not enemy truth.
    const view = shipView(ship, null, time, undefined, ship.weapons.rounds);
    // The captain sees every held contact; a post weighs its choices (`pull`), it hides nothing.
    const threat = view.rwr.lock || view.rwr.launch || view.rwr.seeker;
    const tracks = view.tracks.filter(t => t.status === eTrackStatus.Confirmed || t.status === eTrackStatus.Coasting);
    const hostile = tracks.filter(t => t.broadcastRole !== eBroadcastRole.Nav && trackRelation(view.identity.side, t) === eRelation.Hostile);
    const d: Decision = { ship, view, time, own: view.own.pos, tracks, hostile, target: undefined, post: this.holding(), threat, orders: [] };
    d.target = hostile.filter(t => t.pos).reduce<TrackView | undefined>((near, t) => (!near || range(d, t) < range(d, near) ? t : near), undefined);
    this.report(d);
    this.helm.step(d);
    this.fireControl.step(d);
    this.fireControlDecided = true;
    this.weapons.step(d);
    return d.orders;
  }

  // ── HELM ────────────────────────────────────────────────────────────────────────────────────

  private helmStates(): Record<string, State<Decision>> {
    // A seeker of its own or an illuminating radar: a round is homing either way.
    const seeker = (d: Decision) => d.view.rwr.seeker || d.view.rwr.launch;
    // Out of patrol or an order: a seeker sends the ship to evade; a target draws it into contact
    // at the post's rate (`engage`), and otherwise it follows its order, if it has one. Staying
    // put with nothing to weigh is no choice at all (no spin).
    const out = (from: 'patrol' | 'order') => (d: Decision): Choice[] => {
      if (seeker(d)) return [{ to: 'evade', weight: 1 }];
      const away = this.order ? 'order' : 'patrol';
      if (!d.target) return away === from ? [] : [{ to: away, weight: 1 }];
      const go = this.engage(d, d.target.pos!);
      return [{ to: 'contact', weight: go }, { to: away, weight: 1 - go }];
    };
    return {
      patrol: {
        next: out('patrol'),
        enter: (d) => {
          this.helmSince = d.time;
          this.cruise.reset();
          this.freshPatrol = true;
        },
        act: (d) => {
          this.quiet(d);
          if (this.patrol.length > 0) {
            const waypoint = this.patrol[this.patrolIndex];
            // The waypoint is reached when the ship has braked onto it.
            const arrived = !this.freshPatrol && d.ship.helm.orderKind === 'goTo' && d.ship.helm.flight.pilot.arrived;
            const atWaypoint = Math.hypot(d.own.x - waypoint.x, d.own.y - waypoint.y) <= HUNTER_TUNING.reached_km;
            const startsHere = this.freshPatrol && d.own.x === waypoint.x && d.own.y === waypoint.y;
            if ((arrived && atWaypoint) || startsHere) this.patrolIndex = (this.patrolIndex + 1) % this.patrol.length;
            d.orders.push(...this.cruise.to(d.ship, this.patrol[this.patrolIndex], this.patrolSpeed));
          } else if (d.ship.helm.orderKind !== 'coast') {
            d.orders.push({ kind: 'coast' });
          }
          this.freshPatrol = false;
        },
      },
      // The commander's order: recon and attack fly to the point and end there (the radar takes
      // over); escort keeps station on a point that moves with the escorted ship.
      order: {
        next: out('order'),
        enter: (d) => {
          this.helmSince = d.time;
          this.cruise.reset();
        },
        act: (d) => {
          this.quiet(d);
          const order = this.order!;
          if (order.kind === 'escort') {
            const leader = order.leader();
            // The charge is lost: the order is void; the commander re-forms the group.
            if (!leader) {
              this.order = null;
              return;
            }
            const station = { x: leader.x + order.offset.x, y: leader.y + order.offset.y };
            if (Math.hypot(station.x - d.own.x, station.y - d.own.y) > HUNTER_TUNING.reached_km) {
              d.orders.push(...this.cruise.to(d.ship, station, CRUISE_TUNING.approach_kms));
            }
            return;
          }
          const away = Math.hypot(order.point.x - d.own.x, order.point.y - d.own.y);
          // A report locates the enemy to within a leg: there the ship's own sensors take over.
          if (away <= HUNTER_TUNING.leg_km) {
            this.outbox.push({ kind: 'complete', from: d.ship.id, time: d.time, pos: { ...d.own }, order: order.kind });
            this.order = null;
            return;
          }
          d.orders.push(...this.cruise.to(d.ship, order.point, CRUISE_TUNING.approach_kms));
        },
      },
      contact: {
        next: (d) => {
          // The target is gone (lost, or no longer held as a position): a seeker still on us is
          // escaped, otherwise the patrol resumes.
          if (!d.target) return [{ to: seeker(d) ? 'evade' : 'patrol', weight: 1 }];
          // Every choice is weighed again only after the last one has stood `dwell_s`.
          if (d.time - this.helmSince < HUNTER_TUNING.dwell_s) return [];
          // Fight or flight. Fighting on re-enters contact (a choice with data), so it too stands
          // that long.
          if (seeker(d)) return [{ to: 'evade', weight: HUNTER_TUNING.evade }, { to: 'contact', weight: 1 - HUNTER_TUNING.evade, data: 'fight' }];
          // Away from its post the captain breaks off at the rate (1 − w(own)) / `dwell_s`: never
          // inside the post, about once a dwell well beyond a torpedo shot's reach.
          const back = 1 - Math.exp(-HUNTER_TUNING.decide_s * (1 - this.pull(d, d.own)) / HUNTER_TUNING.dwell_s);
          return back > 0 ? [{ to: 'patrol', weight: back }, { to: 'contact', weight: 1 - back }] : [];
        },
        enter: (d) => {
          this.helmSince = d.time;
          this.cruise.reset();
        },
        act: (d) => {
          this.quiet(d);
          const target = d.target!;
          const r = range(d, target);
          const p = target.pos!;
          const h = HUNTER_TUNING;
          if (r > h.standoff_km + 1_000) {
            const k = (r - h.standoff_km) / r;
            d.orders.push(...this.cruise.to(d.ship, { x: d.own.x + (p.x - d.own.x) * k, y: d.own.y + (p.y - d.own.y) * k }, CRUISE_TUNING.approach_kms));
          } else if (d.ship.helm.orderKind === 'goTo' || (r < h.standoff_km - 2_000 && d.ship.helm.orderKind !== 'stop')) {
            this.cruise.reset();
            d.orders.push({ kind: 'stop' });
          }
        },
      },
      evade: {
        // A seeker on us: the whole EW suite. One decoy kit per alarm, the jammer to blind the
        // shooter's track, the DRFM to give its radar false targets, and an escape leg.
        next: (d) => {
          // The escape runs at least `dwell_s`, and on while a seeker is on us.
          if (seeker(d) || d.time - this.helmSince < HUNTER_TUNING.dwell_s) return [];
          return [{ to: 'contact', weight: d.target ? 1 : 0 }, { to: 'patrol', weight: d.target ? 0 : 1 }];
        },
        enter: (d) => {
          this.helmSince = d.time;
          if (d.ship.ew.chaff > 0) d.orders.push({ kind: 'chaff' });
          if (this.patrol.length > 0) this.escape = this.patrol[(this.patrolIndex + 1) % this.patrol.length];
        },
        act: (d) => {
          if (!d.ship.ew.jammer) d.orders.push({ kind: 'jammer', on: true });
          d.orders.push({ kind: 'drfm' });
          if (this.escape) d.orders.push(...this.cruise.to(d.ship, this.escape, CRUISE_TUNING.evade_kms));
        },
      },
    };
  }

  /** An order from the commander. */
  command(order: CaptainOrder): void {
    if (order.kind === 'patrol') {
      this.patrol = order.route.map((point) => ({ ...point }));
      this.patrolIndex = 0;
      if (order.speed_kms !== undefined) this.patrolSpeed = order.speed_kms;
      this.post = order.post ?? null;
      this.leads = order.leads ?? null;
      this.order = null;
    } else if (order.kind === 'escort') {
      this.order = { ...order, offset: { ...order.offset } };
      this.leads = null;
    } else {
      this.order = { kind: order.kind, point: { ...order.point } };
      this.leads = order.leads ?? null;
    }
  }

  /** The order the captain is following now. */
  get currentOrder(): CaptainOrder['kind'] {
    return this.order?.kind ?? 'patrol';
  }

  /** Fighting or escaping: an escort's cue to light its own radar. */
  get engaged(): boolean {
    return this.helm.state === 'contact' || this.helm.state === 'evade';
  }

  /** The post held now: the standing patrol's, or the group's while escorting; none on a recon or attack. */
  private holding(): Post | null {
    if (this.order === null) return this.post;
    return this.order.kind === 'escort' ? this.order.post?.() ?? null : null;
  }

  /** The post's pull on a point (`postPull`); 1 under a LOCK, a launch or a seeker (owner, 06.12). */
  private pull(d: Decision, at: Vec2): number {
    return d.threat ? 1 : postPull(d.post, at);
  }

  /**
   * The chance per decision of going out to a target: rate w(target) / `reaction_s`, the crew's
   * time to a decision scaled by the post's pull. A trial captain (`reaction_s` 0) goes at once.
   */
  private engage(d: Decision, target: Vec2): number {
    const w = this.pull(d, target);
    if (this.reaction_s <= 0) return w > 0 ? 1 : 0;
    return 1 - Math.exp(-HUNTER_TUNING.decide_s * w / this.reaction_s);
  }

  /** An escort's radar stays dark until the leader is engaged or a radar or seeker is on it. */
  private dark(d: Decision): boolean {
    if (this.order?.kind !== 'escort') return false;
    const rwr = d.view.rwr;
    return !(rwr.lock || rwr.launch || rwr.seeker || this.order.alert?.());
  }

  /**
   * An SOS heard on the radio. The captain answers it unless it is escorting (its charge comes
   * first) or already attacking: it goes to look where the call came from.
   */
  hearSos(sos: Extract<Report, { kind: 'sos' }>): void {
    if (sos.from === this.shipId || this.order?.kind === 'escort' || this.order?.kind === 'attack') return;
    this.order = { kind: 'recon', point: { ...sos.pos } };
  }

  /** Reports since the last call, for the commander. */
  takeReports(): Report[] {
    const reports = this.outbox;
    this.outbox = [];
    return reports;
  }

  /**
   * Report up, on the closed fleet channel: DAMAGE when the hull drops; CONTACT
   * for each hostile track on first sight and again whenever its estimate has moved by more than
   * its own uncertainty; LOST when a reported track is no longer held as a position (gone, DR or
   * DATUM: the datum is all that is left); WINCHESTER once the magazine is empty.
   */
  private report(d: Decision): void {
    const base = { from: d.ship.id, time: d.time };
    this.shipId = d.ship.id;
    const hull = d.ship.weapons.hull;
    const hit = this.lastHull !== null && hull < this.lastHull;
    this.lastHull = hull;
    if (hit) this.outbox.push({ kind: 'damage', ...base, pos: { ...d.own }, hull });
    // SOS is a call for help on the open channel, heard by everyone: only in distress (critical
    // damage, dry tanks, no drive or flight computer), never just because a fight has begun.
    const units = d.ship.units.flight;
    const crippled = (unit: { status: eUnitStatus; effectiveness(): number }) => unit.status !== eUnitStatus.Online && unit.effectiveness() === 0;
    const distress = hull <= HUNTER_TUNING.distressHull || d.ship.helm.s.propellant <= 0
      || crippled(units.mainEngine) || crippled(units.computer);
    if (distress && !d.ship.sosBeacon) {
      this.outbox.push({ kind: 'sos', ...base, pos: { ...d.own } });
      // The beacon stays on from the first call until the ship is lost.
      d.orders.push({ kind: 'sos' });
    }
    const held = new Set<number>();
    for (const track of d.hostile) {
      if (!track.pos || track.mode === eTrackMode.DeadReckoning || track.mode === eTrackMode.Datum) continue;
      held.add(track.number);
      const last = this.reported.get(track.number);
      if (last && Math.hypot(last.x - track.pos.x, last.y - track.pos.y) <= track.uncertainty) continue;
      this.reported.set(track.number, { ...track.pos });
      const rank = (track.iff ?? track.hull ?? track.lastIff)?.rank ?? (track.rankSure ? track.rankGuess : undefined);
      this.outbox.push({ kind: 'contact', ...base, pos: { ...track.pos }, uncertainty: track.uncertainty, track: track.number, ...(rank ? { rank } : {}) });
    }
    for (const [number, pos] of this.reported) {
      if (held.has(number)) continue;
      this.reported.delete(number);
      this.outbox.push({ kind: 'lost', ...base, pos: { ...pos }, track: number });
    }
    const empty = d.ship.weapons.magazine === 0 && d.ship.blueprint.tubes > 0;
    if (empty && !this.emptyReported) this.outbox.push({ kind: 'winchester', ...base, pos: { ...d.own } });
    this.emptyReported = empty;
  }

  /**
   * Out of a seeker's reach: jammer off, false targets for a LOCK, search radar while an enemy or
   * anything unidentified is about (a bearing heard or seen, or an echo not yet classified): the
   * radar ranges it and its looks identify it (sensor-model 7.6).
   */
  private quiet(d: Decision): void {
    // A ship sailing with its transponder on (a convoy) switches it off at the first threat: an
    // enemy or an unidentified contact about, or a radar's LOCK, illumination or seeker on us.
    const rwr = d.view.rwr;
    const threat = d.hostile.length > 0 || this.unidentified(d).length > 0 || rwr.lock || rwr.launch || rwr.seeker;
    if (d.ship.transponder.on && threat && !d.ship.sosBeacon) d.orders.push({ kind: 'transponder', on: false });
    if (d.ship.ew.jammer) d.orders.push({ kind: 'jammer', on: false });
    if (d.ship.rwr.lock) d.orders.push({ kind: 'drfm' });
    // A group's leader always searches; any other ship while an enemy or an unknown is about.
    const search = (this.leads?.() ?? false) || (!this.dark(d) && (d.hostile.length > 0 || this.unidentified(d).length > 0));
    if (d.view.radar.on !== search) d.orders.push({ kind: 'radar', on: search });
  }

  /**
   * Contacts not yet known friend, foe or neutral, whose class the CMS is not yet sure of: the
   * captain reads the same posterior the player's card shows (§5.6).
   */
  private unidentified(d: Decision): TrackView[] {
    return d.tracks.filter(t => t.broadcastRole !== eBroadcastRole.Nav && !t.classSure && trackRelation(d.view.identity.side, t) === eRelation.Unknown);
  }

  private fireControlStates(): Record<eFireControlDecision, State<Decision>> {
    const release = (d: Decision) => {
      if (d.view.radar.fireControlOn) d.orders.push({ kind: 'fireControl', on: false });
    };
    const next = (d: Decision) => this.fireControlChoices(d);
    return {
      [eFireControlDecision.Idle]: { next, enter: () => { this.fireControlTarget = null; }, act: release },
      [eFireControlDecision.Dark]: {
        next, enter: () => { this.fireControlTarget = null; },
        act: d => {
          release(d);
          // Override any emission orders the helm proposed earlier in this decision.
          d.orders.push({ kind: 'radar', on: false }, { kind: 'jammer', on: false });
        },
      },
      [eFireControlDecision.Track]: {
        next,
        enter: (_d, number) => {
          if (typeof number !== 'number') throw new Error('Fire-control choice requires a track number');
          this.fireControlTarget = number;
        },
        act: d => {
          const track = d.tracks.find(t => t.number === this.fireControlTarget);
          if (!track) throw new Error('Fire-control choice lost its track during a decision');
          this.holdLock(d, track);
        },
      },
    };
  }

  private fireControlChoices(d: Decision): Choice[] {
    if (!d.view.radar.fireControlAvailable) return [{ to: eFireControlDecision.Idle, weight: 1 }];
    const tuning = HUNTER_TUNING.fireControl;
    const weights = new Map<number, number>();
    const reachable = d.tracks.filter(t => t.pos && range(d, t) <= d.view.radar.fireControlRange_km);
    for (const round of d.ship.weapons.rounds) {
      if (!requiresIllumination(round)) continue;
      const track = reachable.find(t => t.number === round.trackNumber);
      if (!track) continue;
      const autonomous = round.seekerOn && round.mode !== eGuidanceMode.SemiActive
        && (hasSeekerTarget(round) || round.mode === eGuidanceMode.Command);
      const value = tuning.support * seekerChance(round.type, track, d.ship) * (autonomous ? tuning.autonomousSupport : 1);
      weights.set(track.number, (weights.get(track.number) ?? 0) + value);
    }
    if (d.time - this.lastSalvo > HUNTER_TUNING.salvoInterval_s) {
      const attacks = new Map<number, number>();
      for (const option of fireOptions(d.ship, d.time, d.own, d.hostile, HUNTER_TUNING.fireRange_km)) {
        if (!launchRequiresIllumination(TORPEDOES[option.type])) continue;
        const value = tuning.attack * option.value / TORPEDOES[option.type].warhead.damage;
        attacks.set(option.track, Math.max(attacks.get(option.track) ?? 0, value));
      }
      for (const [number, value] of attacks) weights.set(number, (weights.get(number) ?? 0) + value);
    }
    const dark = tuning.dark + (d.threat ? tuning.threatenedDark : 0) + (this.dark(d) ? tuning.escortDark : 0);
    const combat = [...weights.values()].some(weight => weight > 0);
    const probes = this.unidentified(d).filter(t => reachable.includes(t));
    const probeChance = 1 - Math.exp(-HUNTER_TUNING.decide_s / HUNTER_TUNING.probe_s);
    for (const track of probes) {
      const value = this.fireControlTarget === track.number ? 1 : dark * probeChance / (1 - probeChance) / probes.length;
      weights.set(track.number, (weights.get(track.number) ?? 0) + value);
    }
    const choices: Choice[] = [...weights].filter(([, weight]) => weight > 0)
      .map(([number, weight]) => ({ to: eFireControlDecision.Track, weight, data: number }));
    if (choices.length === 0) return [{ to: eFireControlDecision.Idle, weight: 1 }];
    choices.push({ to: combat ? eFireControlDecision.Dark : eFireControlDecision.Idle, weight: dark });
    const total = choices.reduce((sum, choice) => sum + choice.weight, 0);
    const current = this.fireControlDecided ? choices.find(choice => choice.to === this.fireControl.state
      && (choice.to !== eFireControlDecision.Track || choice.data === this.fireControlTarget)) : undefined;
    // The idle-to-probe weight already contains its per-decision rate; do not slow it twice.
    const reconsider = current && current.to !== eFireControlDecision.Idle
      ? 1 - Math.exp(-HUNTER_TUNING.decide_s / tuning.reconsider_s) : 1;
    for (const choice of choices) choice.weight = reconsider * choice.weight / total + (choice === current ? 1 - reconsider : 0);
    return choices;
  }

  /** Fire control on and the LOCK on the target: it refines the track (§7.2.1) and guides FAST. */
  private holdLock(d: Decision, target: TrackView): void {
    if (!d.view.radar.fireControlOn) d.orders.push({ kind: 'fireControl', on: true });
    if (d.view.lock !== target.number) d.orders.push({ kind: 'lock', track: target.number });
  }

  // ── WEAPONS ─────────────────────────────────────────────────────────────────────────────────

  private weaponStates(): Record<string, State<Decision>> {
    return {
      hold: {
        act: (d) => this.setLoaders(d),
        next: (d): Choice[] => {
          if (d.time - this.lastSalvo <= HUNTER_TUNING.salvoInterval_s) return [];
          if (fireOptions(d.ship, d.time, d.own, d.hostile, HUNTER_TUNING.fireRange_km).length === 0) return [];
          // A shot is possible: the crew works up its solution, a constant chance per decision.
          const ready = 1 - Math.exp(-HUNTER_TUNING.decide_s / this.reaction_s);
          return [{ to: 'aim', weight: ready }, { to: 'hold', weight: 1 - ready }];
        },
      },
      aim: {
        act: (d) => this.setLoaders(d),
        next: (d): Choice[] => {
          const options = fireOptions(d.ship, d.time, d.own, d.hostile, HUNTER_TUNING.fireRange_km);
          // The shot is gone (the track lost, out of range, tubes empty): the solution with it.
          if (options.length === 0) return [{ to: 'hold', weight: 1 }];
          // Do not queue a semi-active launch on the LOCK this decision is releasing or moving.
          const ready = options.filter((option) => !launchRequiresIllumination(TORPEDOES[option.type])
            || (d.view.lock === option.track && this.fireControlTarget === option.track));
          if (ready.length === 0) return [{ to: 'aim', weight: 1 }];
          // Waiting can at best turn the best shot now into a perfect one: that is what it is worth.
          const best = options.reduce((a, b) => (b.value > a.value ? b : a));
          return [
            ...ready.map((option) => ({ to: 'salvo', weight: option.value, data: option })),
            { to: 'aim', weight: best.shortfall },
          ];
        },
      },
      salvo: {
        enter: (d, data) => {
          const option = data as FireOption;
          for (const tube of readyTubes(d.ship, d.time, option.type).slice(0, HUNTER_TUNING.salvo)) {
            d.orders.push({ kind: 'launch', track: option.track, tube });
          }
          this.lastSalvo = d.time;
        },
        next: () => [{ to: 'hold', weight: 1 }],
      },
    };
  }

  /**
   * Each tube's loader feeds the type the plan gives it: the tubes shared by the mix aboard
   * (weaponChoice.loaderPlan). Changing a loader sends a torpedo of another type back to the
   * magazine and reloads the tube, so with a hostile contact about only tubes that are empty or
   * already hold the planned type are changed; out of contact the captain pays the reload.
   */
  private setLoaders(d: Decision): void {
    const w = d.ship.weapons;
    const aboard = Object.fromEntries(TORPEDO_TYPES.map((type) => [type, w.stores[type] + w.tubes.filter((tube) => tube.loaded === type).length])) as Record<TorpedoType, number>;
    const plan = loaderPlan(w.tubes.length, aboard);
    for (const [index, tube] of w.tubes.entries()) {
      const type = plan[index];
      if (!type || tube.load === type) continue;
      if (d.hostile.length === 0 || tube.loaded === null || tube.loaded === type) d.orders.push({ kind: 'tubeLoad', tube: index, type });
    }
  }
}
