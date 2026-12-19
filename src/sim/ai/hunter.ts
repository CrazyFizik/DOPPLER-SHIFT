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
// A crew weighs the observed affiliation once per contact. A new clue can change its choice.
import { DecisionClock, SIM_DT } from '../clock';
import { createRng, mix } from '../rng';
import type { Controller, Order, SpaceShip } from '../ship/spaceShip';
import { lockInterval } from '../sensors/radar';
import { SENSOR_TUNING } from '../sensors/tuning';
import { ContactAffiliation } from '../sensors/picture/ContactAffiliation';
import { shipView, type ShipView, type TrackView } from '../ship/view';
import { launchRequiresIllumination, TORPEDO_TYPES, type TorpedoType } from '../weapons/torpedoBlueprints';
import { TorpedoCatalogue } from '../weapons/TorpedoCatalogue';
import { hasSeekerTarget, requiresIllumination } from '../weapons/torpedo';
import { Cruise, CRUISE_TUNING } from './cruise';
import { StateMachine, type Choice, type State } from './stateMachine/machine';
import { fireOptions, loaderPlan, readyTubes, seekerChance, type FireOption } from './weaponChoice';
import { eFireControlDecision } from './enums';
import { eGuidanceMode } from '../weapons/enums';
import type { Vec2 } from '../vec';
import { type eShipRank, eUnitStatus } from '../ship/enums';
import { eAffiliation, eCategory, eTrackMode, eTrackStatus, eBroadcastRole } from '../sensors/enums';

export const HUNTER_TUNING = {
  decide_s: 5,
  /** Odds for accepting a contact as a target, before helm, reaction time and channel availability. */
  engagement: {
    assumedFriend: 1 / 100_000,
    neutral: 1 / 10_000,
    assumedNeutral: 1 / 1_000,
    unknown: 1 / 200,
    suspect: 1,
    attack: 20,
    enemy: 1_000,
    formationFactor: 0.5,
  },
  /** Defensive deception is cheaper than a shot. Soften the odds and favour reacting to a suspect. */
  drfm: { oddsExponent: 0.5, oddsFactor: 2 },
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
   * in seconds. The delay keeps the choice from happening on the first eligible tick by default.
   */
  probe_s: 300,
  fleetProbe_s: 90,
  /** Mean passive watch before a detached hunter starts searching an unknown contact. */
  search_s: 150,
  /** Mean seconds of unresolved evidence before one unfiltered check, per captain. */
  unfiltered_s: { detached: 240, formation: 2_400 },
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
   * SOS only in distress: hull at or below this percent (one more full SARH burst on a corvette,
   * a fifth of its hull, would leave almost nothing), tanks dry, or no drive or flight computer.
   */
  distressHull: 30,
} as const;

/** Weigh a present attack independently of the operator's identity. */
function threatOdds(reading: ContactAffiliation, attack: boolean): number
{
    const scale = HUNTER_TUNING.engagement;
    if (reading.Verdict === eAffiliation.Friend) return 0;
    if (reading.Verdict === eAffiliation.Enemy) return scale.enemy;
    if (attack) return scale.attack;
    if (reading.Verdict === eAffiliation.Neutral) return scale.neutral;
    if (reading.Side === eAffiliation.Friend) return scale.assumedFriend;
    if (reading.Side === eAffiliation.Neutral) return scale.assumedNeutral;
    if (reading.Side === eAffiliation.Enemy) return scale.suspect;
    return scale.unknown;
}

/** Logistic response to the evidence. Formation discipline shifts the odds at every rung. */
export function engagementChance(track: TrackView, reading: ContactAffiliation, inFormation: boolean): number
{
    if (track.inert || track.broadcastRole === eBroadcastRole.Nav) return 0;
    let odds = threatOdds(reading, !!track.hostileAction);
    if (inFormation) odds *= HUNTER_TUNING.engagement.formationFactor;
    return odds / (1 + odds);
}

/** The next leg toward a point: the point itself, or `leg_km` along the way to it. */
export function legToward(from: Vec2, to: Vec2, leg = HUNTER_TUNING.leg_km): Vec2 {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= leg) return { ...to };
  return { x: from.x + dx * leg / distance, y: from.y + dy * leg / distance };
}

/** The post a patrol group holds: the circle round its patrol route. */
export interface Post
{
    center: Vec2;
    radius_km: number;
    /** A station watch has no pursuit, relief or escort legs. */
    stationary?: boolean;
    /** A waiting support group observes quietly until an alert. */
    concealed?: boolean;
    /** A fixed position on the assigned trade road. No opponent coordinates are shared. */
    ambush?: Vec2;
    alert?: (recipient: number) => boolean;
}

/**
 * The pull of a post on a point is w = exp(−(D/L)²), D the point's distance outside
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
 * A stationary watch reports the same contacts but leaves the helm at rest.
 *
 * Radar discipline in a group: the leader of a group normally searches, which is
 * what a patrol is for; an escort keeps its radar dark until the leader is engaged or a radar or
 * seeker is on the escort itself. A ship on its own lights its radar on the situation.
 */
export type CaptainOrder =
  | { kind: 'patrol'; route: readonly Vec2[]; speed_kms?: number; post?: Post; leads?: () => boolean }
  | { kind: 'recon' | 'attack'; point: Vec2; leads?: () => boolean }
  | { kind: 'escort'; leader: () => (Vec2 & { motion?: { leader: number; velocity: Vec2 } }) | null; offset: Vec2; transit?: number; berth?: Vec2; alert?: () => boolean; post?: () => Post | null };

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
  | { kind: 'contact'; from: number; time: number; pos: Vec2; uncertainty: number; track: number; rank?: eShipRank; shipClass?: string }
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
  investigate: TrackView[];
  leading: boolean;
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
  private readonly assessmentSeed: number;
  private readonly deceptionRandom: () => number;
  private readonly mtiRandom: () => number;
  private searchSince?: number;
  private unfilteredUntil = -Infinity;
  private deceptionDraw?: number;
  private readonly weapons: StateMachine<Decision>;
  /** The commander's order beyond the standing patrol, or null. */
  private order: Exclude<CaptainOrder, { kind: 'patrol' }> | null = null;
  /** The post the standing patrol holds, or null: a free patrol fights wherever it finds the enemy. */
  private post: Post | null = null;
  /** Whether the captain leads a group now, or null on its own. */
  private leads: (() => boolean) | null = null;
  private opposition = false;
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
    this.assessmentSeed = mix(seed, 0x4944);
    this.deceptionRandom = createRng(mix(seed, 0x4557));
    this.mtiRandom = createRng(mix(seed, 0x4d5449));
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
    // Sample a crew's willingness by local lifetime, independent of order, frame rate and
    // other state machines. Re-reading a weak clue every five seconds must not compound it.
    const leading = this.leads?.() ?? false;
    const inFormation = leading || this.order?.kind === 'escort';
    const hostile: TrackView[] = [];
    const investigate: TrackView[] = [];
    for (const track of tracks) {
      const reading = new ContactAffiliation(track, view.identity.side);
      const draw = createRng(mix(this.assessmentSeed, track.reference ?? track.number))();
      if (draw < engagementChance(track, reading, inFormation)) hostile.push(track);
      // Investigate unknown or suspicious operators even on a recognised public design.
      else if ((!reading.Side || reading.Side === eAffiliation.Enemy) && !reading.Verdict
        && track.broadcastRole !== eBroadcastRole.Nav && !track.inert
        && (!track.categorySure || track.category === eCategory.Vessel)) investigate.push(track);
    }
    const d: Decision = { ship, view, time, own: view.own.pos, tracks, hostile, investigate, leading, target: undefined, post: this.holding(), threat, orders: [] };
    d.target = hostile.filter(t => t.pos).reduce<TrackView | undefined>((near, t) => (!near || range(d, t) < range(d, near) ? t : near), undefined);
    this.opposition = !!d.post?.ambush && hostile.length > 0;
    this.report(d);
    if (this.useDrfm(view)) d.orders.push({ kind: 'drfm' });
    if (d.post?.stationary) {
      this.quiet(d);
      if (ship.helm.orderKind !== 'coast') d.orders.push({ kind: 'coast' });
    } else this.helm.step(d);
    // An automatic transfer is the current choice until the captain decides to change it.
    if (this.fireControlTarget !== null && view.lock !== null) this.fireControlTarget = view.lock;
    this.fireControl.step(d);
    this.fireControlDecided = true;
    this.reviewMti(d, inFormation);
    this.weapons.step(d);
    return d.orders;
  }

  /** One decision clock covers both receivers and every suspect on this ship. */
  private reviewMti(d: Decision, inFormation: boolean): void
  {
      if (!d.ship.units.avionics.radar.SupportsMti) return;
      const radar = d.view.radar;
      if (!radar.on || !radar.mti) this.searchSince = undefined;
      if (!radar.mti)
      {
          if (d.time >= this.unfilteredUntil || (!radar.on && d.view.lock === null))
          {
              this.unfilteredUntil = d.time;
              d.orders.push({ kind: 'mti', on: true });
          }
          return;
      }

      const visits = SENSOR_TUNING.tracker.radarVisits;
      const lockWindow = visits * lockInterval(d.ship.sensors.radar);
      let duration = 0;
      // A coasting estimate, or a hit during our own check, cannot justify another one.
      const fresh = (track: TrackView) => d.time - track.age > this.unfilteredUntil;
      if (radar.on && d.time - (this.searchSince ??= d.time) >= radar.frame_s)
      {
          // A live passive-radar fix already supplies range, even with the R lamp dark.
          const missing = (track: TrackView) => fresh(track) && (!track.pos || range(d, track) <= radar.range_km)
              && (!track.pos || track.status === eTrackStatus.Coasting || track.mode === eTrackMode.Passive);
          if (d.hostile.some(missing) || d.investigate.some(missing)) duration = visits * radar.frame_s;
      }
      if (d.view.lock !== null && this.fireControlTarget === d.view.lock
          && d.ship.units.avionics.fireControl.AcquisitionFailed && d.time - this.unfilteredUntil >= lockWindow
          && d.tracks.some(track => track.number === d.view.lock && fresh(track)))
          duration = Math.max(duration, lockWindow);

      if (duration === 0) return;
      const intervals = HUNTER_TUNING.unfiltered_s;
      const mean = inFormation ? intervals.formation : intervals.detached;
      if (this.mtiRandom() < 1 - Math.exp(-HUNTER_TUNING.decide_s / mean))
      {
          this.unfilteredUntil = d.time + duration;
          d.orders.push({ kind: 'mti', on: false });
      }
  }

  /** Hold one decision threshold for a continuous warning. New evidence can change the response. */
  private useDrfm(view: ShipView): boolean
  {
      const { rwr, ew } = view;
      if (!rwr.lock && !rwr.launch) this.deceptionDraw = undefined;
      if (!ew.available || ew.drfmReadyIn > 0) return false;
      if (rwr.seeker) return true;
      if (!rwr.lock && !rwr.launch) return false;
      this.deceptionDraw ??= this.deceptionRandom();
      const strongest = (references: readonly number[], count: number, attack: boolean) =>
      {
          const unresolved = attack ? HUNTER_TUNING.engagement.attack : HUNTER_TUNING.engagement.unknown;
          let risk = references.length < count ? unresolved : 0;
          for (const ref of references)
          {
              const track = view.tracks.find(t => t.reference === ref);
              const odds = track ? threatOdds(new ContactAffiliation(track, view.identity.side), attack) : unresolved;
              risk = Math.max(risk, odds);
          }
          return risk;
      };
      const risk = Math.max(strongest(rwr.lockReferences, rwr.lockBearings.length, false),
          strongest(rwr.launchReferences, rwr.launchBearings.length, true));
      const tuning = HUNTER_TUNING.drfm;
      const odds = tuning.oddsFactor * risk ** tuning.oddsExponent;
      return this.deceptionDraw < odds / (1 + odds);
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
            // A known opponent without a position can prompt a move onto our own road.
            // Only a local position can take the helm into contact.
            if (d.post?.ambush && (this.alerted || d.post.alert?.(d.ship.id)))
            {
              d.orders.push(...this.cruise.to(d.ship, d.post.ambush, this.patrolSpeed));
              return;
            }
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
            // A wing without a motion sample still has its last delivered rendezvous.
            const reference = leader ?? order.berth;
            if (!reference) {
              this.order = null;
              return;
            }
            const station = { x: reference.x + order.offset.x, y: reference.y + order.offset.y };
            if (leader?.motion && order.transit)
            {
              d.orders.push({ kind: 'station', ...leader.motion, point: station, speed: order.transit, interval: HUNTER_TUNING.decide_s });
            }
            else if (order.berth || Math.hypot(station.x - d.own.x, station.y - d.own.y) > HUNTER_TUNING.reached_km) {
              d.orders.push(...this.cruise.to(d.ship, station, order.transit ?? CRUISE_TUNING.approach_kms));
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
          } else if (d.ship.helm.orderKind === 'goTo' || d.ship.helm.orderKind === 'station' || (r < h.standoff_km - 2_000 && d.ship.helm.orderKind !== 'stop')) {
            this.cruise.reset();
            d.orders.push({ kind: 'stop' });
          }
        },
      },
      evade: {
        // One decoy kit per alarm, a jammer and an escape leg. DRFM follows the current warning.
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
          if (this.escape) d.orders.push(...this.cruise.to(d.ship, this.escape, CRUISE_TUNING.evade_kms));
        },
      },
    };
  }

  /** An order from the commander. */
  command(order: CaptainOrder): void {
    this.opposition = false;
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

  /** A group cue can precede a position. It does not assert an engagement. */
  get alerted(): boolean
  {
    return this.engaged || this.opposition;
  }

  /** A local encounter is in progress. */
  get engaged(): boolean {
    return this.helm.state === 'contact' || this.helm.state === 'evade';
  }

  /** The post held now: the standing patrol's, or the group's while escorting; none on a recon or attack. */
  private holding(): Post | null {
    if (this.order === null) return this.post;
    return this.order.kind === 'escort' ? this.order.post?.() ?? null : null;
  }

  /** The post's pull on a point (`postPull`) rises to 1 under a LOCK, a launch or a seeker. */
  private pull(d: Decision, at: Vec2): number {
    return d.threat ? 1 : postPull(d.post, at);
  }

  /**
   * The chance per decision of going out to a target: rate w(target) / `reaction_s`, the crew's
   * time to a decision scaled by the post's pull. A trial captain (`reaction_s` 0) goes at once.
   */
  private engage(d: Decision, target: Vec2): number {
    // An ambush already authorizes the captain to respond to an identified opponent.
    if (d.post?.ambush) return 1;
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
    const post = this.holding();
    if (post?.stationary || post?.concealed || sos.from === this.shipId || this.order?.kind === 'escort' || this.order?.kind === 'attack') return;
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
    const crippled = (unit: { status: eUnitStatus; effectiveness(): number }) => unit.status !== eUnitStatus.Normal && unit.effectiveness() === 0;
    const distress = hull <= HUNTER_TUNING.distressHull || d.ship.helm.s.propellant <= 0
      || crippled(units.mainEngine) || crippled(units.computer);
    if (distress && !d.ship.beacon.On) {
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
      const shipClass = (track.iff ?? track.hull ?? track.lastIff)?.shipClass ?? (track.designSure ? track.designGuess : undefined);
      this.outbox.push({ kind: 'contact', ...base, pos: { ...track.pos }, uncertainty: track.uncertainty, track: track.number,
        ...(rank ? { rank } : {}), ...(shipClass ? { shipClass } : {}) });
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

  /** A detached captain can listen before revealing the ship. One decision covers the whole picture. */
  private search(d: Decision): boolean {
    if (this.concealed(d)) return false;
    if (d.leading) return true;
    if (this.dark(d)) return false;
    if (d.hostile.length > 0) return true;
    if (!d.investigate.length) return false;
    return d.view.radar.on || d.threat || this.order?.kind === 'escort'
      || this.random() < 1 - Math.exp(-HUNTER_TUNING.decide_s / HUNTER_TUNING.search_s);
  }

  private quiet(d: Decision): void {
    // A ship sailing with its transponder on (a convoy) switches it off at the first threat: an
    // enemy or an unidentified contact about, or a radar's LOCK, illumination or seeker on us.
    const rwr = d.view.rwr;
    const threat = d.hostile.length > 0 || d.investigate.length > 0 || rwr.lock || rwr.launch || rwr.seeker;
    if (d.ship.transponder.On && threat && !d.ship.beacon.On) d.orders.push({ kind: 'transponder', on: false });
    if (d.ship.ew.jammer) d.orders.push({ kind: 'jammer', on: false });
    const search = this.search(d);
    if (d.view.radar.on !== search) d.orders.push({ kind: 'radar', on: search });
  }

  private concealed(d: Decision): boolean {
    return !!d.post?.concealed && !d.threat && !this.alerted && !d.post.alert?.(d.ship.id);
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
    if (this.concealed(d) || !d.view.radar.fireControlAvailable) return [{ to: eFireControlDecision.Idle, weight: 1 }];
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
    if (d.time - d.ship.weapons.lastLaunch_s > HUNTER_TUNING.salvoInterval_s) {
      const attacks = new Map<number, number>();
      for (const option of fireOptions(d.ship, d.time, d.own, d.hostile, HUNTER_TUNING.fireRange_km)) {
        const spec = TorpedoCatalogue.Get(option.type, d.ship.blueprint.tubeSize);
        if (!launchRequiresIllumination(spec)) continue;
        const value = tuning.attack * option.value / spec.warhead.damage;
        attacks.set(option.track, Math.max(attacks.get(option.track) ?? 0, value));
      }
      for (const [number, value] of attacks) weights.set(number, (weights.get(number) ?? 0) + value);
    }
    const dark = tuning.dark + (d.threat ? tuning.threatenedDark : 0) + (this.dark(d) ? tuning.escortDark : 0);
    const combat = [...weights.values()].some(weight => weight > 0);
    // A return seen only with the filter open cannot keep an identification probe
    // alive on extrapolation alone. Attack and support have their own weights.
    const probes = d.investigate.filter(t => reachable.includes(t)
      && (t.status === eTrackStatus.Confirmed || !d.view.radar.mti || d.time - t.age > this.unfilteredUntil));
    const probeTime = d.leading ? HUNTER_TUNING.fleetProbe_s : HUNTER_TUNING.probe_s;
    const probeChance = 1 - Math.exp(-HUNTER_TUNING.decide_s / probeTime);
    // A failed probe competes like a fresh request at the next reconsideration.
    // Finish an unfiltered check first. A passive fix alone cannot keep STT busy forever.
    const persist = !d.ship.units.avionics.fireControl.AcquisitionFailed || d.time < this.unfilteredUntil;
    for (const track of probes) {
      const value = persist && this.fireControlTarget === track.number ? 1 : tuning.dark * probeChance / (1 - probeChance) / probes.length;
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

  /** Fire control on and the LOCK on the target: it refines the track and guides SARH. */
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
          if (d.time - d.ship.weapons.lastLaunch_s <= HUNTER_TUNING.salvoInterval_s) return [];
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
          const ready = options.filter((option) => !launchRequiresIllumination(TorpedoCatalogue.Get(option.type, d.ship.blueprint.tubeSize))
            || (d.view.radar.fireControlReady && d.view.lock === option.track && this.fireControlTarget === option.track));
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
