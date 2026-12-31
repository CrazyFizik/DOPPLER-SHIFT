// Sector tasks, services and historical duel outcomes.
// Keep serialized values stable across saved scenarios and replay fixtures.

/** Legacy duel presentation states; the sector run currently uses Active and Defeat. */
export enum eDuelStatus {
  Active = 'active',
  /** Awaiting the original duel's outstanding rounds. */
  Resolving = 'resolving',
  Victory = 'victory',
  Defeat = 'defeat',
  /** Both participants were destroyed. */
  MutualLoss = 'mutual-loss',
  /** Neither participant can continue firing. */
  Disarmed = 'disarmed',
}

/** Task objectives recorded by the sector director; values are stable mission identifiers. */
export enum eMissionKind {
  /** Proceed to a navigation mark and hold there below a speed limit. */
  Navigate = 'navigate',
  /** Clear a hunting zone of its assigned patrol. */
  Hunt = 'hunt',
  /** Destroy the colliers before their convoy leaves. */
  Convoy = 'convoy',
  /** Destroy an enemy reinforcement group. */
  Strike = 'strike',
  /** Hunt a particular searching ship. */
  Destroy = 'destroy',
  /** Establish the identity of an arriving contact. */
  Identify = 'identify',
  /** Fleet Command's order: search the waypoints of a datum search, or patrol an area. */
  Patrol = 'patrol',
  /** Fleet Command's order: go to a reported enemy position and engage what is there. */
  Attack = 'attack',
  /** Fleet Command's order: go to a reported position and look. */
  Recon = 'recon',
  /** Fleet Command's recall: return to New Khiva. */
  Rtb = 'rtb',
}

/**
 * The player's radio calls up the fleet net (COM REPORTS): the same reports AI captains send
 * their commander (hunter.ts). Values are stable identifiers.
 */
export enum eRadioCall {
  /** A hostile contact's position. */
  Contact = 'contact',
  /** A reported contact is no longer held: its last position. */
  Lost = 'lost',
  /** The ordered recon or attack is done: nothing found there. */
  Complete = 'complete',
  /** The hull has been hit: what is left of it. */
  Damage = 'damage',
  /** No torpedoes left aboard. */
  Winchester = 'winchester',
  /** Ready for tasking: asks Fleet Command for an order. */
  Ready = 'ready',
}

/**
 * What a base on the sector chart is (sectorMap.ts, data/sector.json): giant fixed installations,
 * charted and selectable on NAV. Values are stable keys of data/sector.json.
 */
export enum eBaseKind {
  /** A fleet's main base: its heaviest garrison, far behind the front. */
  FleetBase = 'fleetBase',
  /** A naval base: patrol groups and a trade terminus. */
  NavalBase = 'navalBase',
  /** A picket outpost nearest the enemy: one squadron, no trade. */
  Outpost = 'outpost',
  /** A neutral trade port: lane traffic starts and ends here. */
  Port = 'port',
}

/** Completion state of one task, independent of whether the sector run continues. */
export enum eMissionStatus {
  Open = 'open',
  Done = 'done',
  Failed = 'failed',
  /** Replaced by command without personal credit or penalty. */
  Relieved = 'relieved',
}

/** What the player can ask Fleet Command for on COM. Values also key service tuning. */
export enum eServiceKind {
  /** Replenish propellant, ordnance and countermeasures. */
  Supply = 'supply',
  /** Restore the hull and installed equipment. */
  Repair = 'repair',
}

/** The SOS auxiliary's current assignment, independent of its estimated arrival. */
export enum eTugPhase
{
    Inbound = 'inbound',
    Alongside = 'alongside',
    Returning = 'returning',
}

/**
 * How urgent a bridge report is, as on an aircraft's warning panel. Values are stable ids used in
 * data/reports.json and as the log lines' `data-level` CSS attribute.
 */
export enum eReportLevel {
  /** A threat to the ship now: a lock, an inbound round, a hit, a plant failure. */
  Warning = 'warning',
  /** Needs the captain's attention soon: a miss, a fine, a failed task, an enemy group inbound. */
  Caution = 'caution',
  /** Routine traffic: launches, kills, completed tasks, services. */
  Advisory = 'advisory',
}

/**
 * Every line the bridge log and the radio print: the key of its terse text in data/reports.json.
 * Values are the stable JSON keys.
 */
export enum eReport {
  // Receiver warnings and own-ship state.
  /** An enemy fire-control radar holds a LOCK on us. */
  Spike = 'spike',
  /** An enemy radar illuminates us for a semi-active round: a torpedo is homing. */
  Vampire = 'vampire',
  /** A torpedo's own seeker has locked onto us. */
  VampireTerminal = 'vampireTerminal',
  /** A reactor flash could not be assigned to one of our contacts. */
  Flash = 'flash',
  /** A reactor flash confirmed the loss of one observed contact (KIA). */
  Splash = 'splash',
  /** The CMS confirmed a new track: its number and bearing. */
  NewContact = 'newContact',
  /** A track's class became firm. */
  ContactClassified = 'contactClassified',
  /** A track's identity became hostile, friend or neutral. */
  ContactIdentified = 'contactIdentified',
  /** A track passed its retention deadline. */
  ContactLost = 'contactLost',
  ContactRecovered = 'contactRecovered',
  /** We took a hit: the struck section and the hull left. */
  HullHit = 'hullHit',
  /** One of our units changed status in a hit: one line per unit, after the hit's line. */
  UnitCritical = 'unitCritical',
  UnitDamaged = 'unitDamaged',
  UnitOffline = 'unitOffline',
  UnitDestroyed = 'unitDestroyed',
  UnitOnline = 'unitOnline',
  ReactorScram = 'reactorScram',
  ReactorOnline = 'reactorOnline',
  PowerDown = 'powerDown',
  PowerOnline = 'powerOnline',
  /** Our air reserve is low: the habitat needs the damage control party. */
  AirLow = 'airLow',
  /** We are lost: the drive went up. */
  LossReactor = 'lossReactor',
  /** The stern frame is gone: the crew abandons ship before the reactor goes up. */
  LossStern = 'lossStern',
  /** The middle frame is gone: the hull broke in two; the crew abandons ship. */
  LossSplit = 'lossSplit',
  /** The bow frame is gone, and the crew with it. */
  LossBow = 'lossBow',
  /** The air ran out: the crew abandons the ship, which drifts as a derelict. */
  LossDerelict = 'lossDerelict',
  /** The surviving crew are abandoning our lost ship. */
  CrewEvacuationStarted = 'crewEvacuationStarted',
  /** All surviving crew have reached the escape craft. */
  CrewEvacuated = 'crewEvacuated',
  /** No crew survived the immediate loss of the bow or drive. */
  CrewDead = 'crewDead',
  /** Our point defence killed an inbound round. */
  PdKill = 'pdKill',
  // Own rounds.
  Away = 'away',
  Hit = 'hit',
  Miss = 'miss',
  /** Point defence or another burst destroyed our round. */
  ShotDown = 'shotDown',
  /** The round disarmed itself: its Δv spent. */
  SafedFuel = 'safedFuel',
  /** The round reached its flight time limit. */
  SafedLifetime = 'safedLifetime',
  /** Our burst struck a ship that is not hostile. */
  CollateralHit = 'collateralHit',
  // Radio: the sector, Fleet Command and services.
  OnStation = 'onStation',
  AlongsideBase = 'alongsideBase',
  NewOrders = 'newOrders',
  TaskComplete = 'taskComplete',
  TaskFailed = 'taskFailed',
  Identified = 'identified',
  CivilianLost = 'civilianLost',
  /** Fleet Command fines a non-hostile strike. */
  Fined = 'fined',
  /** An Earth group sent toward the last fight. */
  EnemyInbound = 'enemyInbound',
  Sos = 'sos',
  ComeAlongside = 'comeAlongside',
  TenderSent = 'tenderSent',
  TenderAtRv = 'tenderAtRv',
  SupplyComplete = 'supplyComplete',
  RepairComplete = 'repairComplete',
  TugBusy = 'tugBusy',
  TugUnavailable = 'tugUnavailable',
  TugSent = 'tugSent',
  TugLost = 'tugLost',
  TugAlongsideRepair = 'tugAlongsideRepair',
  TugAlongside = 'tugAlongside',
  TugRepairComplete = 'tugRepairComplete',
  /** The player's ship destroyed: the run is over. */
  ShipLost = 'shipLost',
  /** Fleet-net calls, ours and our captains': `{who}` is the calling ship. */
  NetContact = 'netContact',
  NetLost = 'netLost',
  NetComplete = 'netComplete',
  NetDamage = 'netDamage',
  NetWinchester = 'netWinchester',
  NetReady = 'netReady',
  /** Fleet Command's order to one of its groups, on the net. */
  FleetOrder = 'fleetOrder',
  /** Fleet Command heard our call and gives no new order. */
  FleetRoger = 'fleetRoger',
  /** A Ceres duty, claim or shipping update from an addressed desk. */
  CeresDispatch = 'ceresDispatch',
}

/** Which names of the NAV chart are written first when the plot is crowded. */
export enum eCaption
{
    Selected = 0,
    Task = 1,
    Service = 2,
    /** An enemy another ship of ours reported. */
    Report = 3,
    Place = 4,
}

/** The worth of a shot at the selected contact, in thirds of the warhead (ShotWorth). Values are the words on the bridge. */
export enum eShotWorth
{
    Good = 'GOOD',
    Fair = 'FAIR',
    Poor = 'POOR',
}
