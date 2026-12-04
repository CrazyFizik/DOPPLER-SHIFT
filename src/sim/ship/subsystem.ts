// One installed unit of a ship: something that can be damaged, switched and seen (the main
// engine, the tank, the reactor, the sensors...). The base holds only the owner's state model and
// the questions the whole ship asks of its parts. It has no generic step(): each unit gets typed
// methods in the stage that gives it behaviour (ship-systems.md, "SubSystem").

import { freezeData } from '../data';
import type { InstallationId } from './equipment';

export type Station = 'CMD' | 'HELM' | 'SENS' | 'WEAP' | 'ENG';
/** Structural zones in schematic order. The crew's transverse decks occupy the forebody. */
export const HULL_SECTIONS = ['bow', 'fwd', 'mid', 'stern'] as const;
export type Section = (typeof HULL_SECTIONS)[number];
/** Every unit's state, one enum for all: ONLINE (green), OFFLINE (grey), DAMAGED (yellow), DESTROYED (red). */
export type UnitStatus = 'online' | 'damaged' | 'offline' | 'destroyed';

export interface UnitSpec {
  /** Stable within a hull; identifies the fitted unit through a fault, repair or copy. */
  installationId: InstallationId;
  /** Key in this installation type's equipment catalogue. */
  modelId: string;
  /** False for an empty mission-equipment slot exposed to older capability callers. */
  fitted?: boolean;
  /** System type: the unit's role, the same on every hull (MAIN ENGINE, SEARCH RADAR); the damage board's name. */
  systemType: string;
  /** Model name: the make fitted (Open-cycle gas-core NTR, Mk II), shown beside the name on ENG. */
  model: string;
  /** Equipment handbook entry displayed for this model on ENG. */
  description: string;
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
  condition: UnitCondition = { status: 'online', health: 1 };
  /** False while the ship's power plant is out: an unpowered unit does nothing (set by the ship). */
  powered = true;

  constructor(readonly spec: Readonly<Spec>) {
    freezeData(spec);
    if (!this.installed) {
      this.condition = { status: 'offline', health: 0 };
      this.powered = false;
    }
  }

  get installed(): boolean { return this.spec.fitted !== false; }

  protected copyStateTo<T extends SubSystem>(unit: T): T {
    unit.condition = { ...this.condition };
    unit.powered = this.powered;
    return unit;
  }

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

  /** 1 when normal, the health when damaged, 0 when offline, destroyed or unpowered. */
  effectiveness(): number {
    if (!this.installed || !this.powered) return 0;
    const { status, health } = this.condition;
    if (status === 'online') return 1;
    if (status === 'damaged') return health;
    return 0;
  }

  /** An independent unit with the same spec (shared, never cloned) and a copy of the condition. */
  abstract copy(): SubSystem<Spec>;
}
