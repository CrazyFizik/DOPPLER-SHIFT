import type { ISectionIntegrity } from '../IVessel';
import { VesselSection, type ISectionHit } from '../VesselSection';
import { MissionBay } from '../weapons/bay/MissionBay';
import { dataError } from '../data';
import { SensorSuite, type ISensorUnitSpec } from '../sensors/catalog/SensorSuite';
import type { IEwBlueprint } from '../sensors/catalog/EwBlueprints';
import { CountermeasureEjectionEquipment } from '../weapons/defence/CountermeasureEjectionEquipment';
import { PointDefence } from '../weapons/defence/PointDefence';
import type { ShipBlueprint } from '../blueprints';
import { HULL_SECTIONS, SubSystem, type UnitSpec } from './subsystem';
import { HULL_LAYOUTS, sizedModel, type HullLayout, type InstallationId, type SizedUnitRole } from './equipment';
import { eSensorUnitKey } from '../sensors/enums';
import { Cms } from '../sensors/units/Cms';
import type { EsmReceiver } from '../sensors/units/EsmReceiver';
import type { FireControlRadar } from '../sensors/units/FireControlRadar';
import type { Irst } from '../sensors/units/Irst';
import type { PclReceiver } from '../sensors/units/PclReceiver';
import { CommsTerminal } from '../comms/CommsTerminal';
import type { SearchRadar } from '../sensors/units/SearchRadar';
import { DAMAGE_TUNING } from './damageTuning';
import { eSection, eUnitStatus, ePowerState } from './enums';

// Every installed subsystem owns its condition and resolves its model and placement from data.

export class MainEngine extends SubSystem<UnitSpec & { thrust_kN: number; exhaustVelocity_kms: number }> {
  protected override get damagedOutput(): number { return DAMAGE_TUNING.damagedThrust; }
  copy(): MainEngine {
    return this.copyStateTo(new MainEngine(this.spec));
  }
}

export class Rcs extends SubSystem<UnitSpec & { translationThrust_kN: number; angularAccel_degs2: number }> {
  copy(): Rcs {
    return this.copyStateTo(new Rcs(this.spec));
  }
}

/** The empty tank. Its load is the flight body's propellant, which the flight code meters. */
export class PropellantTank extends SubSystem<UnitSpec & { capacity_t: number }> {
  protected override get damagedOutput(): number { return 1; } // A leak does not throttle the feed.
  copy(): PropellantTank {
    return this.copyStateTo(new PropellantTank(this.spec));
  }
}

/** Command and navigation: the route, the orders and the installed autopilot. */
export class FlightComputer extends SubSystem {
  protected override get damagedOutput(): number { return 1; }
  copy(): FlightComputer {
    return this.copyStateTo(new FlightComputer(this.spec));
  }
}

/**
 * The generator converts heat from the main engine's reactor into ship-service power.
 * Reactor SCRAM and a local plant outage both stop generation. The distress beacon
 * has its own battery.
 */
export class PowerPlant extends SubSystem<UnitSpec & { electric_MW: number }> {
  copy(): PowerPlant {
    return this.copyStateTo(new PowerPlant(this.spec));
  }
}



/** The installed EW suite: noise jammer and DRFM. */
export class EwSuite extends SubSystem<UnitSpec & { set: IEwBlueprint }> {
  copy(): EwSuite {
    return this.copyStateTo(new EwSuite(this.spec));
  }
}



/** Each section owns the frame it was built with and the integrity points that frame is worth. */
interface StructureSpec extends UnitSpec {
  maxIntegrity: number;
  /**
   * Each section's mass limit, t: the fittings it is built to carry. For now the installed mass
   * with room for heavier fittings (SECTION_MARGIN); a refit stays within it.
   */
  sectionCapacity_t: Readonly<Partial<Record<eSection, number>>>;
  /** The frame installed in each section, t. */
  sectionFrame_t: Readonly<Record<eSection, number>>;
  /** What each frame can take, points. */
  sectionIntegrity: Readonly<Record<eSection, number>>;
}

export class Structure extends SubSystem<StructureSpec>
{
    private readonly _frames: Record<eSection, VesselSection>;
    private readonly _view: readonly ISectionIntegrity[];

    get sections(): Readonly<Record<eSection, number>>
    {
        return {
            [eSection.Bow]: this._frames[eSection.Bow].Integrity,
            [eSection.Midships]: this._frames[eSection.Midships].Integrity,
            [eSection.Stern]: this._frames[eSection.Stern].Integrity,
        };
    }

    get Frames(): readonly ISectionIntegrity[] { return this._view; }

    constructor(spec: Readonly<StructureSpec>, source?: Structure)
    {
        super(spec);
        const frame = (key: eSection) => source?._frames[key].Copy() ?? new VesselSection(spec.sectionIntegrity[key]);
        this._frames = {
            [eSection.Bow]: frame(eSection.Bow),
            [eSection.Midships]: frame(eSection.Midships),
            [eSection.Stern]: frame(eSection.Stern),
        };
        this._view = Object.freeze(HULL_SECTIONS.map(key => this._frames[key]));
    }

    override Restore(): void
    {
        super.Restore();
        this.SetIntegrityFraction(1);
    }

    SectionMaximum(section: eSection): number
    {
        return this.spec.sectionIntegrity[section];
    }

    TakeHit(section: eSection, points: number, roll: number): ISectionHit
    {
        return this._frames[section].TakeHit(points, roll);
    }

    /** Scenario setup. Gameplay damage writes only the struck frame. */
    SetIntegrityFraction(fraction: number): void
    {
        for (const key of HULL_SECTIONS) this._frames[key].SetIntegrityFraction(fraction);
    }

    get integrity(): number
    {
        let total = 0;
        for (const frame of this._view) total += frame.Integrity;
        return total;
    }

    get integrityFraction(): number
    {
        return Math.min(1, this.integrity / this.spec.maxIntegrity);
    }

    override get status(): eUnitStatus
    {
        if (this.destroyed) return eUnitStatus.Destroyed;
        return this.integrityFraction < 1 - Number.EPSILON ? eUnitStatus.Damaged : eUnitStatus.Normal;
    }

    copy(): Structure
    {
        return this.copyStateTo(new Structure(this.spec, this));
    }
}

/** Habitat and life support of the crew. */
export class Habitat extends SubSystem<UnitSpec & { crew: number }> {
  copy(): Habitat {
    return this.copyStateTo(new Habitat(this.spec));
  }
}

export type ReceiverSelection = Partial<Record<eSensorUnitKey, ISensorUnitSpec>>;

export interface ShipUnits {
  readonly index: InstallationIndex;
  flight: { mainEngine: MainEngine; rcs: Rcs; tank: PropellantTank; computer: FlightComputer };
  energy: { powerPlant: PowerPlant };
  readonly avionics: Readonly<{
    cms: Cms; esm: EsmReceiver; irst: Irst; pcl: PclReceiver;
    radar: SearchRadar; fireControl: FireControlRadar; ew: EwSuite;
    comms: CommsTerminal;
  }>;
  weapons: { bay: MissionBay; pds: PointDefence; cmee: CountermeasureEjectionEquipment };
  hull: { structure: Structure };
  crew: { habitat: Habitat };
}

interface ModelLabel { id: string; name: string; description: string }
function unitSpec(layout: HullLayout, id: InstallationId, systemType: string, model: ModelLabel, mass_t: number): UnitSpec {
  const { section, station, slot } = layout[id];
  return { installationId: id, systemType, modelId: model.id, model: model.name, description: model.description, section, station, slot, mass_t };
}

function sizedSpec(layout: HullLayout, role: SizedUnitRole, systemType: string, mass_t: number, prefix = ''): UnitSpec {
  const modelId = layout[role].model!;
  const model = sizedModel(role, modelId);
  return unitSpec(layout, role, systemType, { id: modelId, name: prefix + model.name, description: model.description }, mass_t);
}

function sensorUnits(layout: HullLayout, mass_t: number, bp: ShipBlueprint, models: ReceiverSelection): Cms {
  const spec = (role: eSensorUnitKey) => {
    const initial = SensorSuite.Models[layout[role].model!];
    const model = models[role] ?? initial;
    if (model.role !== role) throw new Error('Incorrect sensor role for ' + role);
    return { ...unitSpec(layout, role, model.systemType, { ...model, name: model.model }, mass_t * initial.share), set: model };
  };
  const fc = bp.radar.fireControl;
  return new Cms(spec(eSensorUnitKey.Cms), {
    Esm: spec(eSensorUnitKey.Esm), Irst: spec(eSensorUnitKey.Irst), Pcl: spec(eSensorUnitKey.Pcl),
    Search: { ...unitSpec(layout, 'radar', 'Search radar', bp.radar, bp.radar.mass_t), set: bp.radar },
    FireControl: { ...unitSpec(layout, 'fireControl', 'Fire-control radar', fc, fc.mass_t),
      range_km: fc.range_km, fitted: fc.id !== 'none' },
  });
}

/** Read-only paths during migration. Only the CMS constructs, operates and copies its receivers. */
function avionics(cms: Cms, ew: EwSuite, comms: CommsTerminal): ShipUnits['avionics'] {
  return Object.freeze({ cms, esm: cms.Esm, irst: cms.Irst, pcl: cms.Pcl, radar: cms.Search,
    fireControl: cms.FireControl, ew, comms });
}

type Fittings = Omit<ShipUnits, 'hull' | 'index'>;

/** Stable order for damage draws, repair, power, mass and the engineering display. */
function installedFittings(fit: Fittings): SubSystem[] {
  const { flight, energy, avionics: { cms, ew, comms }, weapons, crew } = fit;
  return [flight.mainEngine, flight.rcs, flight.tank, flight.computer, energy.powerPlant,
    cms, cms.Esm, cms.Irst, cms.Pcl, cms.Search, cms.FireControl, ew, comms,
    weapons.bay, weapons.pds, weapons.cmee, crew.habitat].filter(unit => unit.installed);
}

/** Room above a section's installed mass for heavier fittings: its mass limit is 20 % above it. */
const SECTION_MARGIN = 0.2;

/**
 * Points of each section. The square-cube law: a hull carries its mass on a cross-section, so its
 * strength grows as structure^(2/3). The sections share it by the frame each was built with, to
 * two significant figures.
 */
function sectionIntegrity(frame_t: Readonly<Record<eSection, number>>): Record<eSection, number>
{
    const total = HULL_SECTIONS.reduce((sum, section) => sum + frame_t[section], 0);
    const points = { ...frame_t };
    for (const section of HULL_SECTIONS)
        points[section] = VesselSection.Rating(total, frame_t[section]);
    return points;
}

/** Split a blueprint into its units. Their masses add up to the blueprint's dry mass. */
export function unitsFromBlueprint(bp: ShipBlueprint, models: ReceiverSelection = {}): ShipUnits {
  const layout = HULL_LAYOUTS[bp.layout];
  const fitted = fittedUnits(bp, layout, models);
  const fittings = installedFittings(fitted);
  // The comms terminal hangs on the frame of its section and is paid for from it.
  const terminal = fitted.avionics.comms.spec;
  const frame: Record<eSection, number> = { [eSection.Bow]: bp.structure.bow_t, [eSection.Midships]: bp.structure.mid_t, [eSection.Stern]: bp.structure.stern_t };
  const integrity = sectionIntegrity(frame);
  frame[terminal.section] -= terminal.mass_t;
  if (frame[terminal.section] < 0) dataError('ships.json', `${bp.id}.structure`, 'Comms terminal mass exceeds the frame of its section');
  // Each section's mass limit, from what it carries.
  const capacity: Partial<Record<eSection, number>> = {};
  for (const unit of fittings) {
    capacity[unit.spec.section] = (capacity[unit.spec.section] ?? 0) + unit.spec.mass_t * (1 + SECTION_MARGIN);
  }
  const sum = (record: Record<eSection, number>) => HULL_SECTIONS.reduce((total, section) => total + record[section], 0);
  const structure = new Structure({ ...sizedSpec(layout, 'structure', 'Structure', sum(frame)),
    maxIntegrity: sum(integrity), sectionCapacity_t: capacity, sectionFrame_t: frame, sectionIntegrity: integrity });
  return { ...fitted, hull: { structure }, index: installationIndex([...fittings, structure]) };
}

/** Every unit but the hull's frame. */
function fittedUnits(bp: ShipBlueprint, layout: HullLayout, models: ReceiverSelection): Fittings {
  const t = bp.thruster;
  const fc = bp.radar.fireControl;
  const computer = sizedModel('computer', layout.computer.model!);
  const habitat = sizedModel('habitat', layout.habitat.model!);
  if (bp.payload.command_t !== computer.mass_t)
    dataError('ships.json', `${bp.id}.payload.command_t`, 'must match the fitted computer model mass');
  if (bp.payload.habitat_t !== habitat.mass_t || bp.payload.crew !== habitat.crew)
    dataError('ships.json', `${bp.id}.payload`, 'habitat mass and crew must match the fitted life-support model');
  const sensorMass = bp.payload.sensors_t - bp.radar.mass_t - fc.mass_t - bp.ew.mass_t;
  const bayMass = bp.payload.weapons_t + bp.payload.cargo_t - bp.pds.mass_t - bp.cmee.mass_t;
  if (sensorMass < 0) dataError('ships.json', `${bp.id}.payload.sensors_t`, 'fitted avionics exceed the mass budget');
  if (bp.payload.weapons_t < bp.pds.mass_t + bp.cmee.mass_t)
    dataError('ships.json', `${bp.id}.payload.weapons_t`, 'fitted point defence and CMEE exceed the weapons mass budget');
  return {
    flight: {
      mainEngine: new MainEngine({ ...unitSpec(layout, 'mainEngine', 'Main engine', t.engine, t.engine.mass_t),
        thrust_kN: t.engine.thrust_kN, exhaustVelocity_kms: t.engine.exhaustVelocity_kms }),
      rcs: new Rcs({ ...sizedSpec(layout, 'rcs', 'Reaction control system', t.rcs.mass_t),
        translationThrust_kN: t.rcs.translationThrust_kN, angularAccel_degs2: t.rcs.angularAccel_degs2 }),
      tank: new PropellantTank({ ...sizedSpec(layout, 'tank', 'Fuel system', t.tanks_t),
        capacity_t: bp.propellant.capacity_t }),
      computer: new FlightComputer(sizedSpec(layout, 'computer', 'Flight computer', computer.mass_t!)),
    },
    energy: {
      powerPlant: new PowerPlant({ ...sizedSpec(layout, 'powerPlant', 'Power plant', bp.powerPlant.mass_t),
        electric_MW: bp.powerPlant.electric_MW }),
    },
    avionics: avionics(sensorUnits(layout, sensorMass, bp, models),
      new EwSuite({ ...unitSpec(layout, 'ew', 'EW suite', bp.ew, bp.ew.mass_t), set: bp.ew, fitted: bp.ew.id !== 'none' }),
      new CommsTerminal(sizedSpec(layout, 'comms', 'Comms terminal', sizedModel('comms', layout.comms.model!).mass_t!))),
    weapons: {
      bay: new MissionBay({ ...sizedSpec(layout, 'bay', 'Mission bay', bayMass, bp.tubes > 0 ? `${bp.tubes}-tube ` : ''), positions: bp.tubes, loadout: bp.loadout }),
      cmee: new CountermeasureEjectionEquipment({ ...unitSpec(layout, 'cmee', 'Countermeasure ejector', bp.cmee, bp.cmee.mass_t), set: bp.cmee }),
      pds: new PointDefence({ ...unitSpec(layout, 'pds', 'Point defence', bp.pds, bp.pds.mass_t),
        set: bp.pds, fitted: bp.pds.id !== 'none' }),
    },
    crew: {
      habitat: new Habitat({ ...sizedSpec(layout, 'habitat', 'Habitat', habitat.mass_t!), crew: habitat.crew! }),
    },
  };
}

interface InstallationIndex {
  all: readonly SubSystem[];
  byId: ReadonlyMap<InstallationId, SubSystem>;
  bySection: ReadonlyMap<eSection, readonly SubSystem[]>;
}

// Only the installation references are indexed. Condition and power stay on each live unit.
function installationIndex(all: SubSystem[]): InstallationIndex {
  const byId = new Map<InstallationId, SubSystem>();
  const bySection = new Map<eSection, SubSystem[]>();
  for (const unit of all) {
    const id = unit.spec.installationId;
    if (byId.has(id)) throw new Error('Duplicate installation: ' + id);
    byId.set(id, unit);
    const list = bySection.get(unit.spec.section);
    if (list) list.push(unit);
    else bySection.set(unit.spec.section, [unit]);
  }
  for (const list of bySection.values()) Object.freeze(list);
  return { all: Object.freeze(all), byId, bySection };
}

export function allUnits(units: ShipUnits): readonly SubSystem[] {
  return units.index.all;
}

export function unitById(units: ShipUnits, id: InstallationId): SubSystem | undefined {
  return units.index.byId.get(id);
}

const emptySection: readonly SubSystem[] = Object.freeze([]);
export function unitsInSection(units: ShipUnits, section: eSection): readonly SubSystem[] {
  return units.index.bySection.get(section) ?? emptySection;
}

export function powerState(units: ShipUnits): ePowerState
{
    // Inspect local availability only. Otherwise an unpowered drive could never restart.
    if (!units.flight.mainEngine.enabled) return ePowerState.Scram;
    return units.energy.powerPlant.enabled ? ePowerState.On : ePowerState.Down;
}

/** Whether the ship has power: without it every unit but the frame is dark (the SOS beacon has its own battery). */
export function powerAvailable(units: ShipUnits): boolean {
  return powerState(units) === ePowerState.On;
}

export function copyUnits(units: ShipUnits, random?: Parameters<Cms['Clone']>[0]): ShipUnits {
  const f = units.flight;
  const a = units.avionics;
  const fitted: Fittings = {
    flight: { mainEngine: f.mainEngine.copy(), rcs: f.rcs.copy(), tank: f.tank.copy(), computer: f.computer.copy() },
    energy: { powerPlant: units.energy.powerPlant.copy() },
    avionics: avionics(random ? a.cms.Clone(random) : a.cms.copy(), a.ew.copy(), a.comms.copy()),
    weapons: { bay: units.weapons.bay.copy(), pds: units.weapons.pds.copy(), cmee: units.weapons.cmee.copy() },
    crew: { habitat: units.crew.habitat.copy() },
  };
  const structure = units.hull.structure.copy();
  return { ...fitted, hull: { structure }, index: installationIndex([...installedFittings(fitted), structure]) };
}
