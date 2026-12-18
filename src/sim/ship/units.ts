import { dataError } from '../data';
import { SENSOR_UNITS } from '../sensors/sensorSuite';
import type { EwBlueprint } from '../sensors/ewBlueprints';
import type { PdsBlueprint } from '../weapons/pdsBlueprints';
import { massBudget, type ShipBlueprint } from '../blueprints';
import { HULL_SECTIONS, SubSystem, type UnitSpec } from './subsystem';
import { frameShares, HULL_LAYOUTS, sizedModel, type HullLayout, type InstallationId, type SizedUnitRole } from './equipment';
import { eSensorUnitKey } from '../sensors/enums';
import { Cms } from '../sensors/units/Cms';
import { EsmReceiver } from '../sensors/units/EsmReceiver';
import { FireControlRadar } from '../sensors/units/FireControlRadar';
import { Irst } from '../sensors/units/Irst';
import { PclReceiver } from '../sensors/units/PclReceiver';
import { CommsTerminal } from '../comms/CommsTerminal';
import { SearchRadar } from '../sensors/units/SearchRadar';
import { type eSection, eUnitStatus, ePowerState } from './enums';

// Every installed subsystem owns its condition and resolves its model and placement from data.

export class MainEngine extends SubSystem<UnitSpec & { thrust_kN: number; exhaustVelocity_kms: number }> {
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
 * The ship-service generator and radiators, using drive heat or an auxiliary fission reactor.
 * The current damage model retains a shared SCRAM interlock for both arrangements. While the
 * plant is out, every other unit is unpowered and does nothing; only the distress
 * beacon, on its own battery, still calls. The crew restarts it after a hit like any unit; a
 * destroyed plant waits for a tug or a repair tender.
 */
export class PowerPlant extends SubSystem<UnitSpec & { electric_MW: number }> {
  copy(): PowerPlant {
    return this.copyStateTo(new PowerPlant(this.spec));
  }
}



/** The installed EW suite: noise jammer, DRFM and decoy dispensers. */
export class EwSuite extends SubSystem<UnitSpec & { set: EwBlueprint }> {
  copy(): EwSuite {
    return this.copyStateTo(new EwSuite(this.spec));
  }
}



/** The installed point defence: one instance of the blueprint's PDS set. */
export class PointDefence extends SubSystem<UnitSpec & { set: PdsBlueprint }> {
  copy(): PointDefence {
    return this.copyStateTo(new PointDefence(this.spec));
  }
}

/** Cargo, service stores, handling gear, tubes and magazine; point defence is its own unit. */
export class MissionBay extends SubSystem {
  copy(): MissionBay {
    return this.copyStateTo(new MissionBay(this.spec));
  }
}

/** Each section owns its share of the full-load design mass as structural integrity. */
interface StructureSpec extends UnitSpec {
  maxIntegrity: number;
  /**
   * Each section's mass limit, t: the fittings it is built to carry. For now the installed mass
   * with room for heavier fittings (SECTION_MARGIN); a refit stays within it.
   */
  sectionCapacity_t: Readonly<Partial<Record<eSection, number>>>;
  /** Each section's share of the frame (sum 1), by the hull's frame distribution: its strength and its size as a target. */
  sectionShare: Readonly<Partial<Record<eSection, number>>>;
}

export class Structure extends SubSystem<StructureSpec>
{
    private readonly _frames: Partial<Record<eSection, number>> = {};

    get sections(): Readonly<Partial<Record<eSection, number>>> { return this._frames; }

    constructor(spec: Readonly<StructureSpec>)
    {
        super(spec);
        this.SetIntegrityFraction(1);
    }

    override Restore(): void
    {
        super.Restore();
        this.SetIntegrityFraction(1);
    }

    SectionMaximum(section: eSection): number
    {
        return this.spec.maxIntegrity * (this.spec.sectionShare[section] ?? 0);
    }

    /** The pre-hit frame screens its own fittings. Overkill never spills into another section. */
    AbsorbHit(section: eSection, points: number, roll: number): number
    {
        const frame = this._frames[section];
        const maximum = this.SectionMaximum(section);
        if (frame === undefined || maximum <= 0) throw new Error('Hit outside the fitted hull layout');
        const fraction = Math.min(1, frame / maximum);
        const absorbed = points * (fraction + roll * (1 - fraction));
        this._frames[section] = Math.max(0, frame - absorbed);
        return absorbed;
    }

    /** Scenario setup. Gameplay damage writes only the struck frame. */
    SetIntegrityFraction(fraction: number): void
    {
        const ratio = Math.max(0, Math.min(1, fraction));
        for (const [section, share] of Object.entries(this.spec.sectionShare))
        {
            this._frames[section as eSection] = this.spec.maxIntegrity * share * ratio;
        }
    }

    get integrity(): number
    {
        let total = 0;
        for (const section of HULL_SECTIONS) total += this._frames[section] ?? 0;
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
        const unit = this.copyStateTo(new Structure(this.spec));
        Object.assign(unit._frames, this._frames);
        return unit;
    }
}

/** Habitat and life support of the crew. */
export class Habitat extends SubSystem<UnitSpec & { crew: number }> {
  copy(): Habitat {
    return this.copyStateTo(new Habitat(this.spec));
  }
}

export interface ShipUnits {
  flight: { mainEngine: MainEngine; rcs: Rcs; tank: PropellantTank; computer: FlightComputer };
  energy: { powerPlant: PowerPlant };
  avionics: {
    cms: Cms; esm: EsmReceiver; irst: Irst; pcl: PclReceiver;
    radar: SearchRadar; fireControl: FireControlRadar; ew: EwSuite;
    comms: CommsTerminal;
  };
  weapons: { bay: MissionBay; pds: PointDefence };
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

function sensorUnits(layout: HullLayout, mass_t: number): Pick<ShipUnits['avionics'], eSensorUnitKey> {
  const spec = (role: eSensorUnitKey) => {
    const model = SENSOR_UNITS[layout[role].model!];
    return { ...unitSpec(layout, role, model.systemType, { ...model, name: model.model }, mass_t * model.share), set: model };
  };
  return { [eSensorUnitKey.Cms]: new Cms(spec(eSensorUnitKey.Cms)), [eSensorUnitKey.Esm]: new EsmReceiver(spec(eSensorUnitKey.Esm)),
    [eSensorUnitKey.Irst]: new Irst(spec(eSensorUnitKey.Irst)), [eSensorUnitKey.Pcl]: new PclReceiver(spec(eSensorUnitKey.Pcl)) };
}

/** Room above a section's installed mass for heavier fittings: its mass limit is 20 % above it. */
const SECTION_MARGIN = 0.2;

/** Split a blueprint into its units. Their masses add up to the blueprint's dry mass. */
export function unitsFromBlueprint(bp: ShipBlueprint): ShipUnits {
  const layout = HULL_LAYOUTS[bp.layout];
  const fitted = fittedUnits(bp, layout);
  // Allocate the terminal from the existing frame budget, preserving total dry and wet mass.
  const frameMass = bp.structure.mass_t - fitted.avionics.comms.spec.mass_t;
  if (frameMass < 0) dataError('ships.json', `${bp.id}.structure.mass_t`, 'Comms terminal mass exceeds the structural allocation');
  // Each section's mass limit, from what it carries.
  const capacity: Partial<Record<eSection, number>> = {};
  for (const group of Object.values(fitted)) {
    for (const unit of Object.values(group) as SubSystem[]) {
      if (!unit.installed) continue;
      capacity[unit.spec.section] = (capacity[unit.spec.section] ?? 0) + unit.spec.mass_t * (1 + SECTION_MARGIN);
    }
  }
  // The frame is shared by the hull's frame distribution (hullLayouts.json), over the sections
  // that carry fittings; bow to stern, in hull order.
  const design = frameShares(bp.layout);
  const total = HULL_SECTIONS.reduce((sum, section) => sum + (capacity[section] ? design[section] : 0), 0);
  const share: Partial<Record<eSection, number>> = {};
  for (const section of HULL_SECTIONS) {
    if (capacity[section]) share[section] = design[section] / total;
  }
  return {
    ...fitted,
    hull: { structure: new Structure({ ...sizedSpec(layout, 'structure', 'Structure', frameMass),
      maxIntegrity: massBudget(bp).wet, sectionCapacity_t: capacity, sectionShare: share }) },
  };
}

/** Every unit but the hull's frame. */
function fittedUnits(bp: ShipBlueprint, layout: HullLayout): Omit<ShipUnits, 'hull'> {
  const t = bp.thruster;
  const fc = bp.radar.fireControl;
  const computer = sizedModel('computer', layout.computer.model!);
  const habitat = sizedModel('habitat', layout.habitat.model!);
  if (bp.payload.command_t !== computer.mass_t)
    dataError('ships.json', `${bp.id}.payload.command_t`, 'must match the fitted computer model mass');
  if (bp.payload.habitat_t !== habitat.mass_t || bp.payload.crew !== habitat.crew)
    dataError('ships.json', `${bp.id}.payload`, 'habitat mass and crew must match the fitted life-support model');
  const sensorMass = bp.payload.sensors_t - bp.radar.mass_t - fc.mass_t - bp.ew.mass_t;
  const bayMass = bp.payload.weapons_t + bp.payload.cargo_t - bp.pds.mass_t;
  if (sensorMass < 0) dataError('ships.json', `${bp.id}.payload.sensors_t`, 'fitted avionics exceed the mass budget');
  if (bp.payload.weapons_t < bp.pds.mass_t)
    dataError('ships.json', `${bp.id}.payload.weapons_t`, 'fitted point defence exceeds the weapons mass budget');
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
    avionics: {
      ...sensorUnits(layout, sensorMass),
      radar: new SearchRadar({ ...unitSpec(layout, 'radar', 'Search radar', bp.radar, bp.radar.mass_t), set: bp.radar }),
      fireControl: new FireControlRadar({ ...unitSpec(layout, 'fireControl', 'Fire-control radar', fc, fc.mass_t),
        range_km: fc.range_km, fitted: fc.id !== 'none' }),
      ew: new EwSuite({ ...unitSpec(layout, 'ew', 'EW suite', bp.ew, bp.ew.mass_t), set: bp.ew }),
      comms: new CommsTerminal(sizedSpec(layout, 'comms', 'Comms terminal', sizedModel('comms', layout.comms.model!).mass_t!)),
    },
    weapons: {
      bay: new MissionBay(sizedSpec(layout, 'bay', 'Mission bay', bayMass, bp.tubes > 0 ? `${bp.tubes}-tube ` : '')),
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
const indexes = new WeakMap<ShipUnits, InstallationIndex>();
function installationIndex(units: ShipUnits): InstallationIndex {
  const cached = indexes.get(units);
  if (cached) return cached;
  const all: SubSystem[] = [];
  const byId = new Map<InstallationId, SubSystem>();
  const bySection = new Map<eSection, SubSystem[]>();
  for (const group of Object.values(units)) {
    for (const unit of Object.values(group) as SubSystem[]) {
      if (!unit.installed) continue;
      all.push(unit);
      byId.set(unit.spec.installationId, unit);
      const list = bySection.get(unit.spec.section);
      if (list) list.push(unit);
      else bySection.set(unit.spec.section, [unit]);
    }
  }
  const index = { all: Object.freeze(all), byId, bySection };
  for (const list of bySection.values()) Object.freeze(list);
  indexes.set(units, index);
  return index;
}

export function allUnits(units: ShipUnits): readonly SubSystem[] {
  return installationIndex(units).all;
}

export function unitById(units: ShipUnits, id: InstallationId): SubSystem | undefined {
  return installationIndex(units).byId.get(id);
}

const emptySection: readonly SubSystem[] = Object.freeze([]);
export function unitsInSection(units: ShipUnits, section: eSection): readonly SubSystem[] {
  return installationIndex(units).bySection.get(section) ?? emptySection;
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

export function copyUnits(units: ShipUnits): ShipUnits {
  const f = units.flight;
  return {
    flight: { mainEngine: f.mainEngine.copy(), rcs: f.rcs.copy(), tank: f.tank.copy(), computer: f.computer.copy() },
    energy: { powerPlant: units.energy.powerPlant.copy() },
    avionics: {
      cms: units.avionics.cms.copy(), esm: units.avionics.esm.copy(), irst: units.avionics.irst.copy(), pcl: units.avionics.pcl.copy(),
      radar: units.avionics.radar.copy(), fireControl: units.avionics.fireControl.copy(), ew: units.avionics.ew.copy(),
      comms: units.avionics.comms.copy(),
    },
    weapons: { bay: units.weapons.bay.copy(), pds: units.weapons.pds.copy() },
    crew: { habitat: units.crew.habitat.copy() },
    hull: { structure: units.hull.structure.copy() },
  };
}
