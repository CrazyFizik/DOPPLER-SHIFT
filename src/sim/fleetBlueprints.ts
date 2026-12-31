import { canCommission, SHIPS, type ShipBlueprint } from './blueprints';
import ships from '../../data/ships.json';
import { dataError, freezeData } from './data';
import { SHIP_TYPES } from './ship/registry';
import { eShipType, eCombatSlot, eFaction } from './ship/enums';
import { factionSide } from './factions';

const design = (id: string, at: string, designs = SHIPS): ShipBlueprint =>
  Object.hasOwn(designs, id) ? designs[id] : dataError('ships.json', at, `no ship "${id}"`);

/** A scenario slot accepts these exact types; an uncommissioned slot remains empty. */
const COMBAT_SLOT_TYPES = {
  [eCombatSlot.SmallCraft]: [eShipType.PatrolBoat, eShipType.PatrolCraft, eShipType.TorpedoBoat, eShipType.FastAttackCraft],
  [eCombatSlot.Corvette]: [eShipType.Corvette],
  [eCombatSlot.Frigate]: [eShipType.Frigate],
  [eCombatSlot.Destroyer]: [eShipType.Destroyer],
  [eCombatSlot.Cruiser]: [eShipType.HeavyCruiser, eShipType.LightCruiser],
  [eCombatSlot.Capital]: [eShipType.Battlecruiser, eShipType.Battleship, eShipType.Carrier],
} as const satisfies Record<eCombatSlot, readonly eShipType[]>;
export const COMBAT_SLOTS: readonly eCombatSlot[] = Object.freeze(Object.values(eCombatSlot));

/** The sides that commission warships from a project roster. */
export const FLEET_FACTIONS = [eFaction.MartianRepublic, eFaction.SolarEmpire] as const;
export type FleetFaction = (typeof FLEET_FACTIONS)[number];

type ProjectRoster = Readonly<Record<eShipType, readonly ShipBlueprint[]>>;
type CombatRoster = Readonly<Record<eCombatSlot, readonly ShipBlueprint[]>>;
type RawRoster = Readonly<Record<string, unknown>>;

function readRoster(navy: FleetFaction, raw: RawRoster, designs: typeof SHIPS): ProjectRoster {
  const registered = new Set<string>();
  const side = factionSide(navy);
  if (side === undefined) dataError('ships.json', `fleetProjects.${navy}`, 'side has no part in the scenario');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) dataError('ships.json', `fleetProjects.${navy}`, 'expected a roster');
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(SHIP_TYPES, key)) dataError('ships.json', `fleetProjects.${navy}.${key}`, 'unknown class');
  }
  const roster = {} as Record<eShipType, ShipBlueprint[]>;
  for (const shipType of Object.values(eShipType)) {
    const path = `fleetProjects.${navy}.${shipType}`;
    const ids = Object.hasOwn(raw, shipType) ? raw[shipType] : [];
    if (!Array.isArray(ids)) dataError('ships.json', path, 'expected a list of projects');
    roster[shipType] = ids.map((id, index) => {
      const entry = `${path}[${index}]`;
      if (typeof id !== 'string') dataError('ships.json', entry, 'expected a project ID');
      const ship = design(id, entry, designs);
      if (ship.shipType !== shipType) dataError('ships.json', entry, `"${id}" is a ${ship.shipType}`);
      if (!canCommission(ship, side)) dataError('ships.json', entry, `"${id}" requires the ${ship.shipyard} shipyard`);
      if (registered.has(id)) dataError('ships.json', entry, `"${id}" is already registered`);
      registered.add(id);
      return ship;
    });
  }
  return roster;
}

function combatRoster(roster: ProjectRoster): CombatRoster {
  const combat = {} as Record<eCombatSlot, ShipBlueprint[]>;
  for (const slot of COMBAT_SLOTS) {
    const projects = COMBAT_SLOT_TYPES[slot].flatMap(type => roster[type]);
    combat[slot] = projects;
  }
  return combat;
}

export function readFleetProjects(raw: Readonly<Record<FleetFaction, RawRoster>>, designs: typeof SHIPS) {
  for (const key of Object.keys(raw)) {
    if (!(FLEET_FACTIONS as readonly string[]).includes(key)) dataError('ships.json', `fleetProjects.${key}`, 'unknown fleet');
  }
  const projects = {
    [eFaction.MartianRepublic]: readRoster(eFaction.MartianRepublic, raw[eFaction.MartianRepublic], designs),
    [eFaction.SolarEmpire]: readRoster(eFaction.SolarEmpire, raw[eFaction.SolarEmpire], designs),
  };
  const combatProjects = { [eFaction.MartianRepublic]: combatRoster(projects[eFaction.MartianRepublic]), [eFaction.SolarEmpire]: combatRoster(projects[eFaction.SolarEmpire]) };
  return freezeData({ projects, combatProjects });
}

const fleets = readFleetProjects(ships.fleetProjects, SHIPS);
export const FLEET_PROJECTS = fleets.projects;
export const FLEET_COMBAT_PROJECTS = fleets.combatProjects;

function selectProject(projects: readonly ShipBlueprint[], serial: number, path: string): ShipBlueprint {
  if (!Number.isSafeInteger(serial) || serial < 1) throw new RangeError('Fleet project serial must be a positive integer');
  if (!projects.length) throw new RangeError(`No commissioned projects in ${path}`);
  return projects[(serial - 1) % projects.length];
}

/** Commission the declared ship type by its one-based serial. */
export function fleetProject(navy: FleetFaction, shipType: eShipType, serial: number): ShipBlueprint {
  return selectProject(FLEET_PROJECTS[navy][shipType], serial, `${navy}.${shipType}`);
}

/** Adjacent serials cycle through commissioned designs without consuming RNG; empty slots fail explicitly. */
export function fleetCombatProject(navy: FleetFaction, slot: eCombatSlot, serial: number): ShipBlueprint {
  return selectProject(FLEET_COMBAT_PROJECTS[navy][slot], serial, `${navy}.${slot}`);
}

export const PIKE_BLUEPRINT = design('pike', 'ships.pike');
export const SENTINEL_BLUEPRINT = design('sentinel', 'ships.sentinel');

/** The lead project of each commissioned Earth type, used by historical scenarios and fleet comparisons. */
export const EMPIRE_FLEET: Readonly<Partial<Record<eShipType, ShipBlueprint>>> = Object.freeze(Object.fromEntries(
  Object.entries(FLEET_PROJECTS[eFaction.SolarEmpire]).filter(([, projects]) => projects.length).map(([type, projects]) => [type, projects[0]]),
));
