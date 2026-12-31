// Torpedo sensing, steering and termination reasons.
// Keep serialized values stable across saved scenarios and replay fixtures.

/** Meaning of radar family keys in detached flight and magazine records. */
export enum eRoundFormat
{
    /** The sarh key included the backup transmitter. */
    Combined = 1,
    /** The sarh and dual keys denote distinct fits. */
    Split = 2,
}

/** Guidance modes; fitted terminal receivers are tried in catalogue order. */
export enum eGuidanceMode {
  /** Follow reflected energy from the launching ship's fire-control radar. */
  SemiActive = 'semiActive',
  /** Search with the torpedo's own transmitting radar. */
  Active = 'active',
  /** Home passively on a radar or jammer transmitter. */
  AntiRadiation = 'antiRadiation',
  /** Follow an infrared source such as an engine plume. */
  Infrared = 'infrared',
  /** Follow command updates received from the launching ship over datalink. */
  Command = 'command',
}

/** Steering laws. The fitted model keeps its law across receiver changes. */
export enum eGuidanceLaw {
  /** Add the target's observed transverse acceleration to proportional navigation. */
  Augmented = 'augmented',
  /** Turn toward the target's current bearing. */
  Pursuit = 'pursuit',
  /** Damp transverse motion relative to a predicted intercept direction. */
  LeadPursuit = 'leadPursuit',
  /** Turn normal to the velocity gained since launch. */
  PureProportional = 'pureProportional',
  /** Turn normal to the LOS using positive instantaneous closure. */
  TrueProportional = 'trueProportional',
}

/** A description of the current guidance task. Each component retains its own transitions. */
export enum eNavigationPhase {
  /** Clearance from the launcher has yet to be confirmed. */
  Initial = 'initial',
  /** In transit, searching, or proceeding on an estimated track. */
  Midcourse = 'midcourse',
  /** Irreversible motor commitment. It outlasts lost support and tank exhaustion. */
  Terminal = 'terminal',
}

/** Forward thrust requested at one decision. Steering may still spend impulse during Coast. */
export enum eThrustPhase {
  /** Build or recover the fitted cruise reference. */
  Boost = 'boost',
  /** Withhold optional forward thrust. */
  Coast = 'coast',
  /** Spend all available thrust, giving steering first use of the common budget. */
  Sprint = 'sprint',
}

/** Steering policy after a supported CMD estimate has been passed. */
export enum ePastEstimate {
  /** Continue steering toward the last estimated target position. */
  Seek = 'seek',
  /** Stop steering past the command estimate. */
  Coast = 'coast',
}

/** Why a round expired without a burst; recorded in the launching bridge's combat log. */
export enum eDisarmReason {
  /** Propellant spent and the post-burn coast allowance elapsed. */
  Fuel = 'fuel',
  /** The round reached its total flight time from release. */
  Lifetime = 'lifetime',
}

/** A possible future dwell is useful to the captain only when planning a shot. */
export enum eLaunchLock {
  None = 'none',
  Prospective = 'prospective',
  Held = 'held',
}

/** First obstacle to a launch on this particular guidance channel. */
export enum eLaunchReason {
  Ready = 'ready',
  NoContact = 'noContact',
  NoRange = 'noRange',
  NoSolution = 'noSolution',
  NoCommand = 'noCommand',
}

/** Exactly one physical end to a flight. A miss and expiry leave the warhead safe. */
export enum eRoundEnd {
  Burst = 'burst',
  Miss = 'miss',
  Expired = 'expired',
  Intercepted = 'intercepted',
}

/** The source of the most recent accepted estimate, distinct from the selected receiver. */
export enum eFixSource {
  Cue = 'cue',
  Ship = 'ship',
  Receiver = 'receiver',
}

/** The seeker uses search, track and memory. Only a computer can wait for a new position. */
export enum eGuidanceState {
  /** A launch cue has yet to be confirmed in flight. */
  Search = 'search',
  /** The receiver or ship is maintaining a solution. */
  Track = 'track',
  /** A once supported solution is now extrapolated. */
  Memory = 'memory',
  /** No remaining command point. Keep drifting until fresh evidence arrives. */
  Waiting = 'waiting',
}

/** An indication local to one captain. Only a located flash carries a position. */
export enum eWeaponSignal {
  Fire = 'fire',
  Flash = 'flash',
}

/** Stable snapshot keys for installed, individually fallible equipment. Structure has its own integrity. */
export enum eTorpedoComponent
{
    Motor = 'motor',
    Tank = 'tank',
    Computer = 'computer',
    Link = 'link',
    Seeker = 'seeker',
    Battery = 'battery',
    Fuse = 'fuse',
    Warhead = 'warhead',
}
