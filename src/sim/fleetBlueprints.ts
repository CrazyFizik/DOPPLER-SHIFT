import { SHIPS, type ShipBlueprint } from './blueprints';
import ships from '../../data/ships.json';
import { dataError, freezeData } from './data';
import { FLEET_CLASSES } from './ship/registry';
import { eFleetClass, eCombatSlot, eNavy } from './ship/enums';

const design = (id: string, at: string, designs = SHIPS): ShipBlueprint =>
  Object.hasOwn(designs, id) ? designs[id] : dataError('ships.json', at, `no ship "${id}"`);

/** A scenario slot accepts these exact types; an uncommissioned slot remains empty. */
const COMBAT_SLOT_TYPES = {
  [eCombatSlot.SmallCraft]: [eFleetClass.Boat, eFleetClass.PatrolCraft, eFleetClass.TorpedoBoat, eFleetClass.FastAttackCraft],
  [eCombatSlot.Corvette]: [eFleetClass.Corvette],
  [eCombatSlot.Frigate]: [eFleetClass.Frigate],
  [eCombatSlot.Destroyer]: [eFleetClass.Destroyer],
  [eCombatSlot.Cruiser]: [eFleetClass.Cruiser, eFleetClass.LightCruiser],
  [eCombatSlot.Capital]: [eFleetClass.Battlecruiser, eFleetClass.Battleship, eFleetClass.Carrier],
} as const satisfies Record<eCombatSlot, readonly eFleetClass[]>;
export const COMBAT_SLOTS: readonly eCombatSlot[] = Object.freeze(Object.values(eCombatSlot));

type ProjectRoster = Readonly<Record<eFleetClass, readonly ShipBlueprint[]>>;
type CombatRoster = Readonly<Record<eCombatSlot, readonly ShipBlueprint[]>>;
type RawRoster = Readonly<Record<string, unknown>>;

function readRoster(navy: eNavy, raw: RawRoster, designs: typeof SHIPS, registered: Set<string>): ProjectRoster {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) dataError('ships.json', `fleetProjects.${navy}`, 'expected a roster');
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(FLEET_CLASSES, key)) dataError('ships.json', `fleetProjects.${navy}.${key}`, 'unknown class');
  }
  const roster = {} as Record<eFleetClass, ShipBlueprint[]>;
  for (const fleetClass of Object.values(eFleetClass)) {
    const path = `fleetProjects.${navy}.${fleetClass}`;
    const ids = Object.hasOwn(raw, fleetClass) ? raw[fleetClass] : [];
    if (!Array.isArray(ids)) dataError('ships.json', path, 'expected a list of projects');
    roster[fleetClass] = ids.map((id, index) => {
      const entry = `${path}[${index}]`;
      if (typeof id !== 'string') dataError('ships.json', entry, 'expected a project ID');
      const ship = design(id, entry, designs);
      if (ship.fleetClass !== fleetClass) dataError('ships.json', entry, `"${id}" is a ${ship.fleetClass}`);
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

export function readFleetProjects(raw: Readonly<Record<eNavy, RawRoster>>, designs: typeof SHIPS) {
  for (const key of Object.keys(raw)) {
    if (key !== eNavy.Imperial && key !== eNavy.Royal) dataError('ships.json', `fleetProjects.${key}`, 'unknown navy');
  }
  const registered = new Set<string>();
  const projects = {
    [eNavy.Imperial]: readRoster(eNavy.Imperial, raw[eNavy.Imperial], designs, registered),
    [eNavy.Royal]: readRoster(eNavy.Royal, raw[eNavy.Royal], designs, registered),
  };
  const combatProjects = { [eNavy.Imperial]: combatRoster(projects[eNavy.Imperial]), [eNavy.Royal]: combatRoster(projects[eNavy.Royal]) };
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
export function fleetProject(navy: eNavy, fleetClass: eFleetClass, serial: number): ShipBlueprint {
  return selectProject(FLEET_PROJECTS[navy][fleetClass], serial, `${navy}.${fleetClass}`);
}

/** Adjacent serials cycle through commissioned designs without consuming RNG; empty slots fail explicitly. */
export function fleetCombatProject(navy: eNavy, slot: eCombatSlot, serial: number): ShipBlueprint {
  return selectProject(FLEET_COMBAT_PROJECTS[navy][slot], serial, `${navy}.${slot}`);
}

export const PIKE_BLUEPRINT = design('pike', 'ships.pike');
export const SENTINEL_BLUEPRINT = design('sentinel', 'ships.sentinel');

/** The lead project of each commissioned Royal type, used by historical scenarios and fleet comparisons. */
export const ROYAL_FLEET: Readonly<Partial<Record<eFleetClass, ShipBlueprint>>> = Object.freeze(Object.fromEntries(
  Object.entries(FLEET_PROJECTS[eNavy.Royal]).filter(([, projects]) => projects.length).map(([type, projects]) => [type, projects[0]]),
));
