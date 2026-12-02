import { SENSOR_UNITS, type SensorUnitKey } from '../sensors/sensorSuite';
import type { EwBlueprint } from '../sensors/ewBlueprints';
import type { PdsBlueprint } from '../weapons/pdsBlueprints';
import type { RadarBlueprint } from '../sensors/radarBlueprints';
import { massBudget, type ShipBlueprint } from '../blueprints';
import { SubSystem, type Section, type Station, type UnitSpec } from './subsystem';

// The installed units of a ship, one per line of the blueprint's mass budget (ship_design.md §3,
// kestrel-layout.md "Where the registered mass is carried"). They are stubs: they hold their spec
// and report their mass. Behaviour arrives with its stage (ROADMAP.md): Sensors splits into
// radar, ESM and IR watch in D, MissionBay into tubes and point defence in W, Reactor gets its
// modes in H. The flight code itself still lives in the FlightComputer's FlightState.

export class MainEngine extends SubSystem<UnitSpec & { thrust_kN: number; exhaustVelocity_kms: number }> {
  copy(): MainEngine {
    const unit = new MainEngine(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

export class Rcs extends SubSystem<UnitSpec & { translationThrust_kN: number; angularAccel_degs2: number }> {
  copy(): Rcs {
    const unit = new Rcs(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/** The empty tank. Its load is the flight body's propellant, which the flight code meters. */
export class PropellantTank extends SubSystem<UnitSpec & { capacity_t: number }> {
  copy(): PropellantTank {
    const unit = new PropellantTank(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/** Command and navigation: the route, the orders and the installed autopilot. */
export class FlightComputer extends SubSystem {
  copy(): FlightComputer {
    const unit = new FlightComputer(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

export class Reactor extends SubSystem<UnitSpec & { electric_MW: number }> {
  copy(): Reactor {
    const unit = new Reactor(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/** The installed radar: one instance of the blueprint's radar set (sensor-model §3.7). */
export class Radar extends SubSystem<UnitSpec & { set: RadarBlueprint }> {
  copy(): Radar {
    const unit = new Radar(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/** The installed fire-control radar: a separate unit from the search radar, with its own range. */
export class FireControlRadar extends SubSystem<UnitSpec & { range_km: number }> {
  copy(): FireControlRadar {
    const unit = new FireControlRadar(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/** The installed EW suite: noise jammer, DRFM and decoy dispensers (sensor-model §6). */
export class EwSuite extends SubSystem<UnitSpec & { set: EwBlueprint }> {
  copy(): EwSuite {
    const unit = new EwSuite(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/**
 * One unit of the sensor suite (sensors/sensorSuite.ts): a passive receiver with its own
 * processing (ESM, IRST, PCL), or the combat management system that fuses their returns into tracks.
 */
export class SensorUnit extends SubSystem {
  copy(): SensorUnit {
    const unit = new SensorUnit(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/** The installed point defence: one instance of the blueprint's PDS set. */
export class PointDefence extends SubSystem<UnitSpec & { set: PdsBlueprint }> {
  copy(): PointDefence {
    const unit = new PointDefence(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/** The blueprint's weapons entry: torpedo tubes and magazine (point defence is its own unit). */
export class MissionBay extends SubSystem {
  copy(): MissionBay {
    const unit = new MissionBay(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/**
 * The hull: its hit points are the ship's full-load mass in tonnes (a bigger ship takes more). The
 * frame is split among the sections (damage.ts DAMAGE_TUNING.sectionShare): `sections` holds what
 * each section's frame has left, and a section at 0 is breached.
 */
export class Structure extends SubSystem<UnitSpec & { maxPoints: number }> {
  sections: Partial<Record<Section, number>> = {};

  get hitPoints(): number {
    return this.health * this.spec.maxPoints;
  }

  set hitPoints(points: number) {
    const health = Math.max(0, Math.min(1, points / this.spec.maxPoints));
    this.condition = { health, status: health === 0 ? 'destroyed' : health < 1 ? 'damaged' : 'normal' };
  }

  copy(): Structure {
    const unit = new Structure(this.spec);
    unit.condition = { ...this.condition };
    unit.sections = { ...this.sections };
    return unit;
  }
}

/** Habitat and life support of the crew. */
export class Habitat extends SubSystem<UnitSpec & { crew: number }> {
  copy(): Habitat {
    const unit = new Habitat(this.spec);
    unit.condition = { ...this.condition };
    return unit;
  }
}

/** Where each unit sits and which station runs it (kestrel-layout.md, ship-systems.md "The groups"). */
const PLACEMENT: Record<string, { section: Section; station: Station; slot: number }> = {
  // Bow: the sensor mast.
  esm: { section: 'bow', station: 'SENS', slot: 1 },
  irst: { section: 'bow', station: 'SENS', slot: 2 },
  pcl: { section: 'bow', station: 'SENS', slot: 3 },
  radar: { section: 'bow', station: 'SENS', slot: 4 },
  fireControl: { section: 'bow', station: 'WEAP', slot: 5 },
  ew: { section: 'bow', station: 'SENS', slot: 6 },
  // Forward: the computers, the bay and the crew.
  computer: { section: 'fwd', station: 'HELM', slot: 1 },
  cms: { section: 'fwd', station: 'CMD', slot: 2 },
  bay: { section: 'fwd', station: 'WEAP', slot: 3 },
  habitat: { section: 'fwd', station: 'CMD', slot: 4 },
  // Mid: the tank section, with the systems reactor and the structure along it.
  pds: { section: 'mid', station: 'WEAP', slot: 1 },
  rcs: { section: 'mid', station: 'HELM', slot: 2 },
  tank: { section: 'mid', station: 'HELM', slot: 3 },
  reactor: { section: 'mid', station: 'ENG', slot: 4 },
  structure: { section: 'mid', station: 'ENG', slot: 5 },
  // Stern: the drive.
  mainEngine: { section: 'stern', station: 'HELM', slot: 1 },
};

export interface ShipUnits {
  flight: { mainEngine: MainEngine; rcs: Rcs; tank: PropellantTank; computer: FlightComputer };
  energy: { reactor: Reactor };
  avionics: {
    cms: SensorUnit; esm: SensorUnit; irst: SensorUnit; pcl: SensorUnit;
    radar: Radar; fireControl: FireControlRadar; ew: EwSuite;
  };
  weapons: { bay: MissionBay; pds: PointDefence };
  hull: { structure: Structure };
  crew: { habitat: Habitat };
}

/** The sensor suite's units, sharing the sensors mass left after both radars and the EW suite. */
function sensorUnits(mass_t: number): Record<SensorUnitKey, SensorUnit> {
  const unit = (key: SensorUnitKey) => new SensorUnit({ name: SENSOR_UNITS[key].name, mass_t: mass_t * SENSOR_UNITS[key].share, ...PLACEMENT[key] });
  return { cms: unit('cms'), esm: unit('esm'), irst: unit('irst'), pcl: unit('pcl') };
}

/** Split a blueprint into its units. Their masses add up to the blueprint's dry mass. */
export function unitsFromBlueprint(bp: ShipBlueprint): ShipUnits {
  const t = bp.thruster;
  return {
    flight: {
      mainEngine: new MainEngine({ name: t.engine.name, mass_t: t.engine.mass_t, ...PLACEMENT.mainEngine,
        thrust_kN: t.engine.thrust_kN, exhaustVelocity_kms: t.engine.exhaustVelocity_kms }),
      rcs: new Rcs({ name: 'Reaction control system', mass_t: t.rcs.mass_t, ...PLACEMENT.rcs,
        translationThrust_kN: t.rcs.translationThrust_kN, angularAccel_degs2: t.rcs.angularAccel_degs2 }),
      tank: new PropellantTank({ name: `${bp.propellant.kind} tank`, mass_t: t.tanks_t, ...PLACEMENT.tank,
        capacity_t: bp.propellant.capacity_t }),
      computer: new FlightComputer({ name: 'Flight computer', mass_t: bp.payload.command_t, ...PLACEMENT.computer }),
    },
    energy: {
      reactor: new Reactor({ name: 'Systems reactor', mass_t: bp.powerPlant.mass_t, ...PLACEMENT.reactor,
        electric_MW: bp.powerPlant.electric_MW }),
    },
    avionics: {
      ...sensorUnits(bp.payload.sensors_t - bp.radar.mass_t - bp.radar.fireControl.mass_t - bp.ew.mass_t),
      radar: new Radar({ name: bp.radar.name, mass_t: bp.radar.mass_t, ...PLACEMENT.radar, set: bp.radar }),
      fireControl: new FireControlRadar({ name: bp.radar.fireControl.name, mass_t: bp.radar.fireControl.mass_t, ...PLACEMENT.fireControl,
        range_km: bp.radar.fireControl.range_km }),
      ew: new EwSuite({ name: bp.ew.name, mass_t: bp.ew.mass_t, ...PLACEMENT.ew, set: bp.ew }),
    },
    weapons: {
      bay: new MissionBay({ name: 'Mission bay', mass_t: bp.payload.weapons_t - bp.pds.mass_t, ...PLACEMENT.bay }),
      pds: new PointDefence({ name: bp.pds.name, mass_t: bp.pds.mass_t, ...PLACEMENT.pds, set: bp.pds }),
    },
    hull: { structure: new Structure({ name: 'Structure', mass_t: bp.structure.mass_t, ...PLACEMENT.structure, maxPoints: massBudget(bp).wet }) },
    crew: { habitat: new Habitat({ name: 'Habitat', mass_t: bp.payload.habitat_t, ...PLACEMENT.habitat,
      crew: bp.payload.crew }) },
  };
}

/** Every unit, group by group. */
export function allUnits(units: ShipUnits): SubSystem[] {
  const out: SubSystem[] = [];
  for (const group of Object.values(units)) {
    for (const unit of Object.values(group)) out.push(unit as SubSystem);
  }
  return out;
}

export function copyUnits(units: ShipUnits): ShipUnits {
  const f = units.flight;
  return {
    flight: { mainEngine: f.mainEngine.copy(), rcs: f.rcs.copy(), tank: f.tank.copy(), computer: f.computer.copy() },
    energy: { reactor: units.energy.reactor.copy() },
    avionics: {
      cms: units.avionics.cms.copy(), esm: units.avionics.esm.copy(), irst: units.avionics.irst.copy(), pcl: units.avionics.pcl.copy(),
      radar: units.avionics.radar.copy(), fireControl: units.avionics.fireControl.copy(), ew: units.avionics.ew.copy(),
    },
    weapons: { bay: units.weapons.bay.copy(), pds: units.weapons.pds.copy() },
    hull: { structure: units.hull.structure.copy() },
    crew: { habitat: units.crew.habitat.copy() },
  };
}
