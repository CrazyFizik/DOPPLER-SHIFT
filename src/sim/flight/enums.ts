// Flight configuration, pilot grades, route feasibility and order status.
// Dependency-free definitions. Stable values and usage guide: ../../ENUMS.md.

/** Physical hull families. Stable IDs pair fixed-mass odd models with fuel-dependent even models. */
export enum eFlightModelId {
  /** Vector thrust, constant mass. */
  M1 = 'm1',
  /** Vector thrust, propellant-dependent mass. */
  M2 = 'm2',
  /** Axial thrust and rate-limited steering, constant mass. */
  M3 = 'm3',
  /** Axial thrust and rate-limited steering, propellant-dependent mass. */
  M4 = 'm4',
  /** Axial thrust and torque-driven steering, constant mass and inertia. */
  M5 = 'm5',
  /** Axial thrust and torque-driven steering, propellant-dependent mass and inertia. */
  M6 = 'm6',
  /** Main engine and RCS translation/torque, constant mass and inertia. */
  M7 = 'm7',
  /** Main engine and RCS translation/torque, variable mass and inertia; the game hull. */
  M8 = 'm8',
}

/** Installed guidance families. Values are stable settings and worker-message identifiers. */
export enum ePilotKind {
  /** Scheduled guidance based on zero-effort miss and zero-effort velocity. */
  Zem = 'zem',
  /** Scheduled acceleration and braking burns fitted to the installed actuators. */
  BangBang = 'bangBang',
  /** Feedback guidance using measured closure and braking distance, without a scheduled arrival. */
  Reactive = 'reactive',
}

/** Equipment grades inspired by ΔV; stable Roman-numeral IDs label guidance capability. */
export enum eAutopilotTier {
  /** Reactive feedback; no scheduled arrival time. */
  I = 'I',
  /** Bang-bang guidance with a scheduled burn plan. */
  II = 'II',
  /** ZEM/ZEV guidance with a scheduled arrival and acceleration profile. */
  III = 'III',
}

/** Fuel-budget conclusions for a route leg. IDs remain stable in telemetry and forecasts. */
export enum eFuelFeasibility {
  /** The available estimate or completed forecast funds this leg. */
  Feasible = 'feasible',
  /** Even the required minimum velocity change exceeds the remaining budget. */
  InsufficientDeltaV = 'insufficientDeltaV',
  /** The current estimate cannot certify a funded, executable leg. */
  Unverified = 'unverified',
}

/** Navigation result shown to the bridge; values are stable simulation-view identifiers. */
export enum eOrderStatus {
  /** The current flight order is still being executed. */
  Active = 'active',
  /** Arrival or stopping tolerances were met. */
  Done = 'done',
  /** No usable propellant remains. */
  NoPropellant = 'noPropellant',
  /** The estimated manoeuvre exceeds the remaining delta-v. */
  InsufficientDeltaV = 'insufficientDeltaV',
  /** The planner could not establish a feasible manoeuvre. */
  Unverified = 'unverified',
}
