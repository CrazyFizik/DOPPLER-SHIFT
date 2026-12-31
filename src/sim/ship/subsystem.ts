// One installed unit of a ship: something that can be damaged, switched and seen (the main
// engine, the tank, the reactor, the sensors...). The base holds only the owner's state model and
// the questions the whole ship asks of its parts. It has no generic step(): each unit gets typed
// methods in the stage that gives it behaviour.

import { TICKS_PER_SECOND } from '../clock';
import { freezeData } from '../data';
import type { InstallationId } from './equipment';
import { eSection, type eStation, eUnitStatus } from './enums';
import { DAMAGE_TUNING } from './damageTuning';

/** Schematic order from bow to drive; also used when allocating section frames. */
export const HULL_SECTIONS = [eSection.Bow, eSection.Midships, eSection.Stern] as const;

/** Damage and recovery identify the installation, independent of its model or bridge label. */
export interface UnitChange
{
    readonly unit: InstallationId;
    readonly section: eSection;
    readonly status: eUnitStatus;
}

export interface UnitSpec {
  /** Stable within a hull; identifies the fitted unit through a fault, repair or copy. */
  installationId: InstallationId;
  /** Key in this installation type's equipment catalogue. */
  modelId: string;
  /** False for an empty mission-equipment slot exposed to older capability callers. */
  fitted?: boolean;
  /** Descriptive role shared by models of the same installation. */
  systemType: string;
  /** Model name: the make fitted (Gas-Core NTR 3500, FCR-200Ku), shown beside the name on ENG. */
  model: string;
  /** Equipment handbook entry displayed for this model on ENG. */
  description: string;
  /** Installed dry mass, t. */
  mass_t: number;
  section: eSection;
  station: eStation;
  /** Its place in the section, bow side first: the order of the ENG ship schematic. */
  slot: number;
}

export abstract class SubSystem<Spec extends UnitSpec = UnitSpec>
{
    // Keep fractional draws but subtract whole ticks at both supported step sizes.
    private _repairTicks = 0;
    private _worn = false;
    private _destroyed = false;
    private _switchedOff = false;
    private _powered = true;

    constructor(readonly spec: Readonly<Spec>)
    {
        freezeData(spec);
        this._powered = this.installed;
    }

    get installed(): boolean { return this.spec.fitted !== false; }
    get powered(): boolean { return this._powered; }
    set powered(value: boolean) { this._powered = value && this.installed; }
    get switchedOff(): boolean { return this._switchedOff; }
    get destroyed(): boolean { return this._destroyed; }

    /** The crew's work left before the unit runs again, simulation seconds. */
    get repair_s(): number { return this._repairTicks / TICKS_PER_SECOND; }
    /** Struck at least once since a yard or a repair ship last restored it. */
    get worn(): boolean { return this._worn; }

    get status(): eUnitStatus
    {
        if (this._destroyed) return eUnitStatus.Destroyed;
        if (this._repairTicks > 0) return eUnitStatus.Failure;
        if (this._worn) return eUnitStatus.Damaged;
        return this._switchedOff || !this.installed ? eUnitStatus.Offline : eUnitStatus.Normal;
    }

    /** Independent of the electrical bus, so the drive and plant can restart a dark ship. */
    get enabled(): boolean
    {
        return this.installed && !this._switchedOff && !this._destroyed && this._repairTicks === 0;
    }

    SetSwitchedOff(off: boolean): void
    {
        if (this.installed && !this._destroyed && this._repairTicks === 0) this._switchedOff = off;
    }

    /**
     * A struck unit stops until the crew has done `work_s` of repairs. Another hit adds its work to what
     * is left. The unit then runs DAMAGED: the crew cannot undo the wear, only Restore can.
     */
    ApplyFault(work_s: number): void
    {
        if (!this.installed || this._destroyed) return;
        this._repairTicks += work_s * TICKS_PER_SECOND;
        this._worn = true;
    }

    AdvanceRepair(dt: number): void
    {
        if (!(dt > 0)) return;
        this._repairTicks = Math.max(0, this._repairTicks - dt * TICKS_PER_SECOND);
    }

    /** Permanent loss is a separate scenario event. Ordinary hits only add work. */
    Destroy(): void
    {
        this._destroyed = true;
        this._repairTicks = 0;
    }

    /** The work of a yard, a repair ship or a tug. */
    Restore(): void
    {
        this._destroyed = this._worn = false;
        this._repairTicks = 0;
    }

    protected copyStateTo<T extends SubSystem>(unit: T): T
    {
        unit._repairTicks = this._repairTicks;
        unit._worn = this._worn;
        unit._destroyed = this._destroyed;
        unit._switchedOff = this._switchedOff;
        unit._powered = this._powered;
        return unit;
    }

    installedMass(): number { return this.spec.mass_t; }

    /** Specialised effects such as a leak or slower identification are applied by their owners. */
    protected get damagedOutput(): number { return DAMAGE_TUNING.damagedOutput; }

    effectiveness(): number
    {
        if (!this.enabled || !this._powered) return 0;
        return this._worn ? this.damagedOutput : 1;
    }

    abstract copy(): SubSystem<Spec>;
}
