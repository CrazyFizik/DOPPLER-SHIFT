// One installed unit of a ship: something that can be damaged, switched and seen (the main
// engine, the tank, the reactor, the sensors...). The base holds only the owner's state model and
// the questions the whole ship asks of its parts. It has no generic step(): each unit gets typed
// methods in the stage that gives it behaviour (ship-systems.md, "SubSystem").

export type Station = 'CMD' | 'HELM' | 'SENS' | 'WEAP' | 'ENG';
/** Along the hull from the nozzle: stern 0–15 m, mid (tank) 15–145 m, fwd (D04–D02), bow (D01, mast). */
export type Section = 'stern' | 'aft' | 'mid' | 'fwd' | 'bow';
export type UnitStatus = 'normal' | 'damaged' | 'offline' | 'destroyed';

export interface UnitSpec {
  /** Name on the damage board. */
  name: string;
  /** Installed dry mass, t. */
  mass_t: number;
  section: Section;
  station: Station;
  /** Its place in the section, bow side first: the order of the ENG ship schematic. */
  slot: number;
}

/** The unit's own condition: plain numbers, copied for forecasts. */
export interface UnitCondition {
  status: UnitStatus;
  /** 0–1. */
  health: number;
  /**
   * While OFFLINE after a hit or a fault: the game time the crew brings it back, s. Absent: it
   * stays off (switched off from the ENG board) until switched on.
   */
  until?: number;
}

export abstract class SubSystem<Spec extends UnitSpec = UnitSpec> {
  condition: UnitCondition = { status: 'normal', health: 1 };

  constructor(readonly spec: Readonly<Spec>) {}

  get status(): UnitStatus {
    return this.condition.status;
  }

  get health(): number {
    return this.condition.health;
  }

  /** Dry mass of the unit, t. */
  installedMass(): number {
    return this.spec.mass_t;
  }

  /** 1 when normal, the health when damaged, 0 when offline or destroyed. */
  effectiveness(): number {
    const { status, health } = this.condition;
    if (status === 'normal') return 1;
    if (status === 'damaged') return health;
    return 0;
  }

  /** An independent unit with the same spec (shared, never cloned) and a copy of the condition. */
  abstract copy(): SubSystem<Spec>;
}
