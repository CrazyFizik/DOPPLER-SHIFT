// Hunter reads the same contacts and warnings as the player. Its patrol and escape legs are
// scenario waypoints. Unidentified contacts can prompt a search while patrol continues.
//
// The captain is three probabilistic state machines (stateMachine/machine.ts) stepped together on
// each decision:
//   HELM     patrol ⇄ contact. An alarm offers evasion against the current course of action.
//            Entering evasion offers one independent pack decision. A captain with a post
//            (a patrol group's route circle) feels its pull (`postPull`): it goes out to a target
//            at a rate that falls with the target's distance from the post, and breaks off at a
//            rate that grows with its own. Every helm choice stands for `dwell_s` before it is
//            weighed again; the moves and the EW suite. The helm never touches the LOCK.
//            The torpedoes left set the chance to fight at all (`fightWill`). The rest `withdraw`:
//            they pass the enemy outside a shot's reach on the way to their own goal.
//   WEAPONS  hold → aim → salvo → hold. A crew works up a fire solution after the alarm: hold →
//            aim with a constant chance per decision (mean `reaction_s`), so ships answer one by
//            one, not all at once. From aim a roulette over every torpedo it could fire now and
//            "wait", weighted by expected damage (weaponChoice.ts), so a good shot is near-certain
//            and a poor one is sometimes taken, sometimes held for a better track.
//   LOCK     a dependent semi-active shot owns the beam. Otherwise support, a new shot,
//            identification and silence compete by weight. The helm chooses independently.
// A crew weighs the observed affiliation once per contact. A new clue can change its choice.
import { CmsTuning } from '../sensors/units/CmsTuning';
import { DecisionClock, SIM_DT } from '../clock';
import { cloneRng, createRng, mix } from '../rng';
import type { Controller, Order, SpaceShip } from '../ship/spaceShip';
import { RadarControls } from '../sensors/units/RadarControls';
import { ContactAffiliation } from '../sensors/picture/ContactAffiliation';
import { commandView, type CommandView, type TrackView } from '../ship/view';
import { GuidanceFit } from '../weapons/catalog/GuidanceFit';
import { TORPEDO_TYPES, TorpedoCatalogue } from '../weapons/catalog/TorpedoCatalogue';
import type { TorpedoType } from '../weapons/catalog/TorpedoBlueprint';
import { Cruise, CRUISE_TUNING } from './cruise';
import { StateMachine, type Choice, type State } from './stateMachine/machine';
import { fireOptions, loaderPlan, readyTubes, seekerChance, type FireOption } from './weaponChoice';
import { eFireControlDecision } from './enums';
import { eGuidanceMode } from '../weapons/enums';
import { add, sub, wrapAngle, type Vec2 } from '../vec';
import { Formation } from './Formation';
import { DefenceSearch } from './DefenceSearch';
import { SensorTuning } from '../sensors/SensorTuning';
import { type eShipRank, eUnitStatus } from '../ship/enums';
import { eStandardIdentity, eCategory, eDefenceReason, eTrackMode, eTrackStatus, eBroadcastRole } from '../sensors/enums';
import type { IDefenceContact } from '../sensors/picture/DefencePicture';

export const HUNTER_TUNING = {
  decide_s: 5,
  /** Odds for accepting a contact as a target, before helm, reaction time and channel availability. */
  engagement: {
    probableFriendly: 1 / 100_000,
    neutral: 1 / 10_000,
    unknown: 1 / 200,
    probableEnemy: 1,
    attack: 20,
    enemy: 1_000,
    formationFactor: 0.5,
  },
  /** Defensive deception is cheaper than a shot. Soften the odds and favour reacting to a probable enemy. */
  drfm: { oddsExponent: 0.5, oddsFactor: 2 },
  /** A datalink torpedo is fired only at a ranged track this close (it rides our track and LOCK). */
  fireRange_km: 12_000,
  /** Salvo of two, then wait. */
  salvo: 2,
  salvoInterval_s: 600,
  /**
   * The share of the full torpedo load at which a captain has clearly begun to avoid a fight. The will to
   * fight is 1 − exp(−(share / lowStock)²): 98% at half a load, 63% at a quarter, 22% at an eighth, none at zero.
   */
  lowStock: 0.25,
  /** A withdrawing ship plans its way this much wider than a shot's reach. A small move of the enemy then calls for no new burn. */
  berth: 1.1,
  /** The length of its leg in the same units, long enough to coast past the enemy without braking. */
  withdrawLeg: 5,
  /** Close to this range of the target, then hold. */
  standoff_km: 7_000,
  /**
   * Mean time a crew takes from the first hostile contact to a fire solution, s: five game
   * minutes, a long watch's pace (plot, classify, report, order). The chance per decision is
   * 1 − exp(−decide_s / reaction_s), so reaction times scatter widely from ship to ship.
   */
  reaction_s: 300,
  /** Chance of choosing an escape leg at an eligible helm decision under threat. */
  evade: 0.6,
  /** Chance of spending a pack on entry to evasion once the last cloud has dispersed. */
  packChance: 0.125,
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
  /** Mean seconds a captain bears another set on his carrier as loud as his receiver's own noise before he changes channel. */
  channel_s: 120,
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
   * Radar-detected inbound ordnance inside this range permits evasion and countermeasures even
   * without an active RWR warning (silent CMD or passive ARM rounds).
   */
  inboundAlert_km: 1_500,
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
    const identity = reading.Tactical;
    if (identity === eStandardIdentity.Friend) return attack ? scale.attack : 0;
    if (identity === eStandardIdentity.Hostile || attack) return scale.enemy;
    if (identity === eStandardIdentity.Neutral) return scale.neutral;
    if (identity === eStandardIdentity.AssumedFriend) return scale.probableFriendly;
    if (identity === eStandardIdentity.Suspect) return scale.probableEnemy;
    return scale.unknown;
}

/** Logistic response to the evidence. Formation discipline shifts the odds at every rung. */
export function engagementChance(track: TrackView, reading: ContactAffiliation, inFormation: boolean): number
{
    // An attributed attack justifies defensive measures even during friendly fire.
    // It never authorises a deliberate shot at an authenticated friend.
    if (reading.Tactical === eStandardIdentity.Friend || track.inert || track.broadcastRole === eBroadcastRole.Nav) return 0;
    let odds = threatOdds(reading, !!track.hostileAction);
    if (inFormation) odds *= HUNTER_TUNING.engagement.formationFactor;
    return odds / (1 + odds);
}

/** The will to fight with `aboard` torpedoes left of `full`, 0 to 1 (`HUNTER_TUNING.lowStock`). A ship that carries none never seeks a fight. */
export function fightWill(aboard: number, full: number): number
{
    return full > 0 ? 1 - Math.exp(-((aboard / full / HUNTER_TUNING.lowStock) ** 2)) : 0;
}

/** Hold while any flare from the last pack burns. Recover smoothly until the last cloud expires. */
export function packChance(unit: SpaceShip['Cmee']): number
{
    if (!unit.Ready) return 0;
    const { flareLife_s, chaffLife_s } = unit.spec.set;
    const age = unit.SinceRelease_s;
    if (age <= flareLife_s) return 0;
    if (age >= chaffLife_s) return HUNTER_TUNING.packChance;
    const x = (age - flareLife_s) / (chaffLife_s - flareLife_s);
    return HUNTER_TUNING.packChance * x * x * (3 - 2 * x);
}

/** The chance that a captain spends an anti-radiation round on a contact, by the `quality` of its bearing and the `ships` sailing together. */
export function antiRadiationChance(quality: number, ships: number): number
{
    return quality / ships ** 2;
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
 * `company`: how many ships sail together now, this one and a guarded ship included.
 * A stationary watch reports the same contacts but leaves the helm at rest.
 *
 * Radar discipline in a group: the leader of a group normally searches, which is
 * what a patrol is for; an escort keeps its radar dark until the leader is engaged or a radar or
 * seeker is on the escort itself. A ship on its own lights its radar on the situation.
 */
export type CaptainOrder =
  | { kind: 'patrol'; route: readonly Vec2[]; speed_kms?: number; post?: Post; leads?: () => boolean; company?: () => number }
  | { kind: 'recon' | 'attack'; point: Vec2; leads?: () => boolean; company?: () => number }
  | { kind: 'escort'; company?: () => number; leader: () => (Vec2 & { motion?: { leader: number; velocity: Vec2 } }) | null; offset: Vec2; transit?: number; berth?: Vec2; alert?: () => boolean; post?: () => Post | null };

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
  view: CommandView;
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
  /** A LOCK, a launch, a seeker or inbound ordnance on us: the post's pull no longer holds the captain back. */
  threat: boolean;
  /** Closest radar-detected inbound ordnance within alert reach, if any. */
  inbound: IDefenceContact | undefined;
  orders: Order[];
}

/** Closest radar-detected closing ordnance within evasion alert reach. */
function nearestInbound(ship: SpaceShip): IDefenceContact | undefined
{
    let best: IDefenceContact | undefined;
    for (const plot of ship.Cms.Defence)
    {
        if (plot.reason !== eDefenceReason.Inbound || plot.range === null || plot.range > HUNTER_TUNING.inboundAlert_km) continue;
        if (!best || plot.range < best.range!) best = plot;
    }
    return best;
}

const range = (d: Decision, t: TrackView): number => (t.pos ? Math.hypot(t.pos.x - d.own.x, t.pos.y - d.own.y) : Infinity);

export class AiCaptain implements Controller {
  private escape: Vec2 | null = null;
  private patrolIndex = 0;
  /** The patrol state was entered on this decision (the arrival test waits one decision). */
  private freshPatrol = true;
  /** Legs are flown burn, coast, burn: a coasting ship is dark to infrared (cruise.ts). */
  private readonly cruise = new Cruise();
  private readonly defenceSearch = new DefenceSearch();
  private readonly helm: StateMachine<Decision>;
  /** When the helm last chose (entered a state or chose to fight on), s: for `dwell_s`. */
  private helmSince = -Infinity;
  private readonly fireControl: StateMachine<Decision>;
  private fireControlTarget: number | null = null;
  private fireControlDecided = false;
  private readonly random: () => number;
  private readonly assessmentSeed: number;
  private readonly deceptionRandom: () => number;
  private readonly packRandom: () => number;
  private readonly mtiRandom: () => number;
  private readonly channelRandom: () => number;
  private readonly nerveRandom: () => number;
  /** The draw this encounter's will to fight is held against. */
  private nerve?: number;
  /** The straight leg a withdrawing ship holds, and whether it was planned within the enemy's reach. */
  private outbound: { point: Vec2; heading: number; inside: boolean } | null = null;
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
  /** How many ships sail together, or null when nobody has told the captain. */
  private company: (() => number) | null = null;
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

  private patrol: readonly Vec2[];

  constructor(patrol: readonly Vec2[] | AiCaptain, tick = 0, seed = 1, options: { patrolSpeed_kms?: number; reaction_s?: number } = {}) {
    if (patrol instanceof AiCaptain) {
      const source = patrol;
      if (source.leads || source.post?.alert || source.order?.kind === 'escort') throw new Error('Provide a branch controller for fleet orders');
      this.patrol = structuredClone(source.patrol);
      this.decisions = source.decisions.Clone();
      this.random = cloneRng(source.random);
      this.assessmentSeed = source.assessmentSeed;
      this.deceptionRandom = cloneRng(source.deceptionRandom);
      this.packRandom = cloneRng(source.packRandom);
      this.mtiRandom = cloneRng(source.mtiRandom);
      this.channelRandom = cloneRng(source.channelRandom);
      this.nerveRandom = cloneRng(source.nerveRandom);
      this.nerve = source.nerve;
      this.outbound = structuredClone(source.outbound);
      this.helm = source.helm.Clone(this.helmStates(), this.random);
      this.weapons = source.weapons.Clone(this.weaponStates(), this.random);
      this.fireControl = source.fireControl.Clone(this.fireControlStates());
      this.cruise = source.cruise.Clone();
      this.defenceSearch = source.defenceSearch.Clone();
      this.reaction_s = source.reaction_s;
      this.patrolSpeed = source.patrolSpeed;
      this.escape = structuredClone(source.escape);
      this.patrolIndex = source.patrolIndex;
      this.freshPatrol = source.freshPatrol;
      this.helmSince = source.helmSince;
      this.fireControlTarget = source.fireControlTarget;
      this.fireControlDecided = source.fireControlDecided;
      this.searchSince = source.searchSince;
      this.unfilteredUntil = source.unfilteredUntil;
      this.deceptionDraw = source.deceptionDraw;
      this.order = structuredClone(source.order);
      this.post = structuredClone(source.post);
      this.opposition = source.opposition;
      this.outbox = structuredClone(source.outbox);
      this.lastHull = source.lastHull;
      for (const [id, pos] of source.reported) this.reported.set(id, { ...pos });
      this.emptyReported = source.emptyReported;
      this.shipId = source.shipId;
      return;
    }
    this.patrol = patrol;
    this.decisions = new DecisionClock(HUNTER_TUNING.decide_s, tick);
    this.patrolSpeed = options.patrolSpeed_kms ?? CRUISE_TUNING.patrol_kms;
    this.reaction_s = options.reaction_s ?? HUNTER_TUNING.reaction_s;
    this.random = createRng(seed);
    this.assessmentSeed = mix(seed, 0x4944);
    this.deceptionRandom = createRng(mix(seed, 0x4557));
    this.packRandom = createRng(mix(seed, 0x434d)); // CM, independent of helm and ejection directions.
    this.mtiRandom = createRng(mix(seed, 0x4d5449));
    this.channelRandom = createRng(mix(seed, 0x4348));
    this.nerveRandom = createRng(mix(seed, 0x4e56));
    this.helm = new StateMachine(this.helmStates(), 'patrol', this.random);
    this.weapons = new StateMachine(this.weaponStates(), 'hold', this.random);
    this.fireControl = new StateMachine(this.fireControlStates(), eFireControlDecision.Idle, createRng(mix(seed, 0x4643)));
  }

  /** A mission controller with fleet callbacks must be rebound by its scenario. */
  Clone(): AiCaptain {
    return new AiCaptain(this);
  }

  orders(ship: SpaceShip, dt = SIM_DT): Order[] {
    return this.defenceSearch.Review(ship, this.decide(ship, dt));
  }

  private decide(ship: SpaceShip, dt: number): Order[] {
    const time = this.decisions.advance(dt);
    if (time === undefined) return [];
    // The value of supporting our own rounds comes from their telemetry, not enemy truth.
    const view = commandView(ship, ship.PublishPicture(time));
    // The captain sees every held contact; a post weighs its choices (`pull`), it hides nothing.
    const inbound = nearestInbound(ship);
    const threat = view.rwr.lock || view.rwr.launch || view.rwr.seeker || inbound !== undefined || ship.Pds.Firing;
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
      else if ((reading.Tactical === eStandardIdentity.Unknown || reading.Tactical === eStandardIdentity.Suspect)
        && track.broadcastRole !== eBroadcastRole.Nav && !track.inert
        && (!track.categorySure || track.category === eCategory.Vessel)) investigate.push(track);
    }
    const d: Decision = { ship, view, time, own: ship.helm.s.pos, tracks, hostile, investigate, leading, target: undefined, post: this.holding(), threat, inbound, orders: [] };
    d.target = hostile.filter(t => t.pos).reduce<TrackView | undefined>((near, t) => (!near || range(d, t) < range(d, near) ? t : near), undefined);
    this.opposition = !!d.post?.ambush && hostile.length > 0;
    // Draw once per encounter. A fresh draw every few seconds would stop and start the ship until its tank is dry.
    this.nerve = hostile.length > 0 ? this.nerve ?? this.nerveRandom() : undefined;
    this.report(d);
    if (this.useDrfm(view)) d.orders.push({ kind: 'drfm' });
    if (d.post?.stationary) {
      this.quiet(d);
      if (ship.helm.orderKind !== 'coast') d.orders.push({ kind: 'coast' });
    } else this.helm.step(d);
    if (!view.cmsAvailable) {
      this.fireControlTarget = null;
      this.fireControlDecided = false;
      return d.orders.filter(order => order.kind !== 'radar' && order.kind !== 'fireControl');
    }
    // An automatic transfer is the current choice until the captain decides to change it.
    if (this.fireControlTarget !== null && view.lock !== null) this.fireControlTarget = view.lock;
    this.fireControl.step(d);
    this.fireControlDecided = true;
    this.reviewMti(d, inFormation);
    this.reviewChannel(d);
    this.weapons.step(d);
    return d.orders;
  }

  /** Leave a carrier that another radar drowns. A random delay and a random channel keep two ships from moving together. */
  private reviewChannel(d: Decision): void
  {
      const { on, channel, background = 0 } = d.view.radar;
      if (!on || background < 1) return;
      if (this.channelRandom() >= 1 - Math.exp(-HUNTER_TUNING.decide_s / HUNTER_TUNING.channel_s)) return;
      const step = 1 + Math.floor(this.channelRandom() * (SensorTuning.radar.channels - 1));
      d.orders.push({ kind: 'channel', channel: (channel + step) % SensorTuning.radar.channels });
  }

  /** One decision clock covers both receivers and every potential threat on this ship. */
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

      const visits = CmsTuning.Run;
      const lockWindow = visits * RadarControls.LockInterval_s(d.ship.sensors.radar);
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
  private useDrfm(view: CommandView): boolean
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
    // A seeker, an illuminating radar, or radar-detected inbound ordnance / PDS fire: a round is homing either way.
    const seeker = (d: Decision) => d.view.rwr.seeker || d.view.rwr.launch || d.inbound !== undefined || d.ship.Pds.Firing;
    // A declined escape must still lead to a valid state if the previous order or target is gone.
    const evadeOr = (to: string): Choice[] => [
        { to: 'evade', weight: HUNTER_TUNING.evade },
        { to, weight: 1 - HUNTER_TUNING.evade, data: to === 'contact' ? 'fight' : undefined },
    ];
    const out = (from: 'patrol' | 'order') => (d: Decision): Choice[] => {
      const away = this.order ? 'order' : 'patrol';
      if (seeker(d)) return evadeOr(away);
      if (!d.target) return away === from ? [] : [{ to: away, weight: 1 }];
      const go = this.engage(d, d.target.pos!);
      if (this.fights(d)) return [{ to: 'contact', weight: go }, { to: away, weight: 1 - go }];
      const flee = this.led() || !this.passage(d, d.target.pos!).threatened ? 0 : go;
      return flee > 0 || away !== from ? [{ to: 'withdraw', weight: flee }, { to: away, weight: 1 - flee }] : [];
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
            const offset = leader?.motion && order.transit
              ? Formation.Approach(order.offset, sub(d.own, reference)) : order.offset;
            const station = add(reference, offset);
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
          if (!d.target) return seeker(d) ? evadeOr('patrol') : [{ to: 'patrol', weight: 1 }];
          // Every choice is weighed again only after the last one has stood `dwell_s`.
          if (d.time - this.helmSince < HUNTER_TUNING.dwell_s) return [];
          // Fight or flight. Fighting on re-enters contact (a choice with data), so it too stands
          // that long.
          if (!this.fights(d))
          {
              const away = this.led() ? 'order' : 'withdraw';
              return seeker(d) ? evadeOr(away) : [{ to: away, weight: 1 }];
          }
          if (seeker(d)) return evadeOr('contact');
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
        // A sustained alarm cannot reroll the pack decision. DRFM follows the current warning.
        next: (d) => {
          // The escape runs at least `dwell_s`, and on while a seeker is on us.
          if (seeker(d) || d.time - this.helmSince < HUNTER_TUNING.dwell_s) return [];
          if (!d.target) return [{ to: 'patrol', weight: 1 }];
          return [{ to: this.fights(d) ? 'contact' : this.led() ? 'order' : 'withdraw', weight: 1 }];
        },
        enter: (d) => {
          this.helmSince = d.time;
          const chance = packChance(d.ship.Cmee);
          if (chance > 0 && this.packRandom() < chance) d.orders.push({ kind: 'chaff' });
          if (this.patrol.length > 0) this.escape = this.patrol[(this.patrolIndex + 1) % this.patrol.length];
          else
          {
            // Ships without a patrol loop jink perpendicular to the threat axis instead of sitting stationary.
            const axis = d.inbound?.bearing ?? d.view.rwr.launchBearings[0] ?? d.view.rwr.lockBearings[0]
              ?? (d.target?.pos ? Math.atan2(d.target.pos.y - d.own.y, d.target.pos.x - d.own.x) : d.ship.helm.s.heading);
            const heading = axis + (this.random() < 0.5 ? Math.PI / 2 : -Math.PI / 2);
            this.escape = {
              x: d.own.x + HUNTER_TUNING.leg_km * Math.cos(heading),
              y: d.own.y + HUNTER_TUNING.leg_km * Math.sin(heading),
            };
          }
        },
        act: (d) => {
          if (!d.ship.ew.jammer) d.orders.push({ kind: 'jammer', on: true });
          if (this.escape) d.orders.push(...this.cruise.to(d.ship, this.escape, CRUISE_TUNING.evade_kms));
        },
      },
      // No will to fight this enemy: pass it at a distance and go on.
      withdraw: {
        next: (d) => {
          const away = this.order ? 'order' : 'patrol';
          if (seeker(d)) return evadeOr(d.target ? 'withdraw' : away);
          if (!d.target) return [{ to: away, weight: 1 }];
          if (d.time - this.helmSince < HUNTER_TUNING.dwell_s) return [];
          if (this.fights(d)) return [{ to: 'contact', weight: 1 }];
          return this.passage(d, d.target.pos!, HUNTER_TUNING.berth).clear ? [{ to: away, weight: 1 }] : [];
        },
        enter: (d) => {
          this.helmSince = d.time;
          this.cruise.reset();
          this.outbound = null;
        },
        act: (d) => {
          this.quiet(d);
          d.orders.push(...this.cruise.to(d.ship, this.breakaway(d, d.target!.pos!), Math.max(CRUISE_TUNING.evade_kms, this.patrolSpeed)));
        },
      },
    };
  }

  private fights(d: Decision): boolean {
    const { Bay, blueprint } = d.ship;
    const full = Object.values(blueprint.loadout).reduce((sum, count) => sum + count, 0);
    return this.nerve !== undefined && this.nerve < fightWill(Bay.Total, full);
  }

  /** A wing in touch with its leader stays with it. The leader takes the group in or out. */
  private led(): boolean {
    return this.order?.kind === 'escort' && this.order.leader() !== null;
  }

  /** Where the ship was going before the enemy appeared, if anywhere. */
  private goal(): Vec2 | null {
    if (this.order?.kind === 'escort') return this.order.berth ?? null;
    return this.order?.point ?? this.patrol[this.patrolIndex] ?? null;
  }

  /**
   * The end of the leg the ship withdraws on. It stays where it is while the leg is safe: following the
   * circle, or a point carried ahead of the ship, would make the pilot start its turn again on every decision.
   */
  private breakaway(d: Decision, enemy: Vec2): Vec2 {
    const reach = HUNTER_TUNING.fireRange_km;
    const plan = this.passage(d, enemy, HUNTER_TUNING.berth);
    const held = this.outbound;
    const slack = CRUISE_TUNING.driftLimit_deg * Math.PI / 180;
    if (held && held.inside === plan.inside && Math.hypot(held.point.x - d.own.x, held.point.y - d.own.y) > reach
      && Math.abs(wrapAngle(held.heading - plan.out)) <= plan.limit + slack) return held.point;
    const leg = HUNTER_TUNING.withdrawLeg * reach;
    const point = { x: d.own.x + leg * Math.cos(plan.heading), y: d.own.y + leg * Math.sin(plan.heading) };
    this.outbound = { point, heading: plan.heading, inside: plan.inside };
    return point;
  }

  /**
   * The course nearest to the ship's own that keeps out of a circle round the enemy, `scale` times a
   * shot's reach. `out` points straight away from the enemy and `limit` is how far the course may turn
   * off it: to the tangent from outside, by 90° · r/R from within. `clear`: the ship's own course already
   * keeps out. `threatened`: the enemy is within the circle now or the ship's own course leads there. A goal inside
   * the circle has to wait: until the enemy leaves, the ship just opens the range.
   */
  private passage(d: Decision, enemy: Vec2, scale = 1): { heading: number; out: number; limit: number; inside: boolean; clear: boolean; threatened: boolean } {
    const reach = scale * HUNTER_TUNING.fireRange_km;
    const goal = this.goal();
    const out = Math.atan2(d.own.y - enemy.y, d.own.x - enemy.x);
    const r = Math.hypot(d.own.x - enemy.x, d.own.y - enemy.y);
    const inside = r < reach;
    const limit = inside ? Math.PI / 2 * r / reach : Math.PI - Math.asin(reach / r);
    if (!goal || Math.hypot(goal.x - enemy.x, goal.y - enemy.y) < reach) return { heading: out, out, limit, inside, clear: false, threatened: inside };
    const turn = wrapAngle(Math.atan2(goal.y - d.own.y, goal.x - d.own.x) - out);
    const clear = Math.abs(turn) <= limit;
    return { heading: out + Math.max(-limit, Math.min(limit, turn)), out, limit, inside, clear, threatened: !clear };
  }

  /** An order from the commander. */
  command(order: CaptainOrder): void {
    this.opposition = false;
    this.company = order.company ?? null;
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
    return this.engaged || this.helm.state === 'withdraw' || this.opposition;
  }

  /** The ship is fighting or under attack. A ship that is breaking off no longer is. */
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

  /** An escort's radar stays dark until the leader is engaged or a threat is on it. */
  private dark(d: Decision): boolean {
    if (this.order?.kind !== 'escort') return false;
    return !(d.threat || this.order.alert?.());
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
    const hull = d.ship.Hull;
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
    const empty = d.ship.Bay.Total === 0 && d.ship.blueprint.tubes > 0;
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
    // enemy or an unidentified contact about, or a radar's LOCK, illumination, seeker or inbound round on us.
    const threat = d.hostile.length > 0 || d.investigate.length > 0 || d.threat;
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

  /** A live dependency has priority over any queued release. Never transfer it to a reused number. */
  private beamCommitment(ship: SpaceShip): { track: number; reference: number } | null
  {
      for (const round of ship.OwnRounds)
      {
          if (round.needsIllumination && round.trackReference !== undefined
              && GuidanceFit.DependsOnIllumination(TorpedoCatalogue.ForRound(round)))
              return { track: round.trackNumber, reference: round.trackReference };
      }
      const { Launches, Salvo } = ship.Wcs;
      if (!Launches.length && !Salvo) return null;
      const tubes = ship.Bay.Tubes;
      const dependent = (index: number) =>
      {
          const type = tubes[index]?.loaded;
          return !!type && GuidanceFit.DependsOnIllumination(TorpedoCatalogue.Get(type, ship.blueprint.tubeSize));
      };
      for (const shot of Launches)
          if (shot.tube === null ? tubes.some((_, i) => dependent(i)) : dependent(shot.tube)) return shot;
      return Salvo?.pending.some(dependent) ? Salvo : null;
  }

  private fireControlChoices(d: Decision): Choice[] {
    const required = this.beamCommitment(d.ship);
    if (required)
    {
        const held = d.tracks.find(t => t.number === required.track && t.reference === required.reference);
        return held?.fireControlEligible && d.view.radar.fireControlAvailable
            ? [{ to: eFireControlDecision.Track, weight: 1, data: held.number }]
            : [{ to: eFireControlDecision.Idle, weight: 1 }];
    }
    if (this.concealed(d) || !d.view.radar.fireControlAvailable) return [{ to: eFireControlDecision.Idle, weight: 1 }];
    const tuning = HUNTER_TUNING.fireControl;
    const weights = new Map<number, number>();
    const reachable = d.tracks.filter(t => t.pos && range(d, t) <= d.view.radar.fireControlRange_km);
    for (const round of d.ship.OwnRounds) {
      if (!round.needsIllumination) continue;
      const track = reachable.find(t => t.number === round.trackNumber && t.reference === round.trackReference);
      if (!track) continue;
      const autonomous = round.seekerOn && round.mode !== eGuidanceMode.SemiActive
        && (round.tracking || round.mode === eGuidanceMode.Command);
      const value = tuning.support * seekerChance(round.type, track, d.ship) * (autonomous ? tuning.autonomousSupport : 1);
      weights.set(track.number, (weights.get(track.number) ?? 0) + value);
    }
    if (d.time - d.ship.Wcs.LastLaunch > HUNTER_TUNING.salvoInterval_s) {
      const attacks = new Map<number, number>();
      for (const option of this.shots(d)) {
        const spec = TorpedoCatalogue.Get(option.type, d.ship.blueprint.tubeSize);
        if (!GuidanceFit.RequiresIllumination(spec)) continue;
        const value = tuning.attack * option.value / spec.warhead.damage;
        attacks.set(option.track, Math.max(attacks.get(option.track) ?? 0, value));
      }
      for (const [number, value] of attacks) weights.set(number, (weights.get(number) ?? 0) + value);
    }
    const rwrThreat = d.view.rwr.lock || d.view.rwr.launch || d.view.rwr.seeker;
    const dark = tuning.dark + (rwrThreat ? tuning.threatenedDark : 0) + (this.dark(d) ? tuning.escortDark : 0);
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
    if (d.view.lock !== target.number) d.orders.push({ kind: 'lock', track: target.number, reference: target.reference });
  }

  /**
   * What the crew would fire now. An anti-radiation round needs no range and gives no warning, but its head
   * takes any other signal once it loses its own, and in company that is often a friend. The crew settles it
   * once per contact with the chance q / n²: q, the share of the bearing error within the head's field of
   * view (`FireOption.value` over the full warhead), and n, the ships sailing together. A better bearing or a smaller
   * company can still win the same draw later.
   */
  private shots(d: Decision): FireOption[] {
    // An escort sails with its charge at the least.
    const ships = Math.max(1, this.company?.() ?? (d.leading || this.order?.kind === 'escort' ? 2 : 1));
    return fireOptions(d.ship, d.time, d.own, d.hostile, HUNTER_TUNING.fireRange_km).filter(option =>
      !TorpedoCatalogue.Get(option.type, d.ship.blueprint.tubeSize).seeker.antiRadiation
      || createRng(mix(mix(this.assessmentSeed, 0x41524d), option.reference ?? option.track))()
        < antiRadiationChance(option.value / (option.value + option.shortfall), ships));
  }

  // ── WEAPONS ─────────────────────────────────────────────────────────────────────────────────

  private weaponStates(): Record<string, State<Decision>> {
    return {
      hold: {
        act: (d) => this.setLoaders(d),
        next: (d): Choice[] => {
          if (d.time - d.ship.Wcs.LastLaunch <= HUNTER_TUNING.salvoInterval_s) return [];
          if (this.shots(d).length === 0) return [];
          // A shot is possible: the crew works up its solution, a constant chance per decision.
          const ready = 1 - Math.exp(-HUNTER_TUNING.decide_s / this.reaction_s);
          return [{ to: 'aim', weight: ready }, { to: 'hold', weight: 1 - ready }];
        },
      },
      aim: {
        act: (d) => this.setLoaders(d),
        next: (d): Choice[] => {
          const options = this.shots(d);
          // The shot is gone (the track lost, out of range, tubes empty): the solution with it.
          if (options.length === 0) return [{ to: 'hold', weight: 1 }];
          // Do not queue a semi-active launch on the LOCK this decision is releasing or moving.
          const ready = options.filter((option) => !GuidanceFit.RequiresIllumination(TorpedoCatalogue.Get(option.type, d.ship.blueprint.tubeSize))
            || (d.view.radar.fireControlReady && d.view.lock === option.track && this.fireControlTarget === option.track));
          if (ready.length === 0) return [{ to: 'aim', weight: 1 }];
          // Value waiting against the best shot we can actually fire on this decision.
          const best = ready.reduce((a, b) => (b.value > a.value ? b : a));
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
            d.orders.push({ kind: 'launch', track: option.track, reference: option.reference, tube });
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
    const wcs = d.ship.Wcs;
    if (wcs.Salvo || wcs.Launches.length) return;
    const bay = d.ship.Bay;
    const aboard = Object.fromEntries(TORPEDO_TYPES.map((type) => [type, bay.Aboard(type)])) as Record<TorpedoType, number>;
    const plan = loaderPlan(bay.Tubes.length, aboard);
    for (const [index, tube] of bay.Tubes.entries()) {
      const type = plan[index];
      if (!type || tube.load === type) continue;
      if (d.hostile.length === 0 || tube.loaded === null || tube.loaded === type) d.orders.push({ kind: 'tubeLoad', tube: index, type });
    }
  }
}
