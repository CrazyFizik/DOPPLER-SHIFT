import { expect, test } from 'vitest';
import data from '../data/ships.json';
import { KESTREL_BLUEPRINT, massBudget, readShipBlueprints, SHIPS } from '../src/sim/blueprints';
import { COMBAT_SLOTS, FLEET_COMBAT_PROJECTS, FLEET_PROJECTS, fleetCombatProject, fleetProject, readFleetProjects, ROYAL_FLEET } from '../src/sim/fleetBlueprints';
import { FLEET_CLASSES } from '../src/sim/ship/registry';
import { eNavy, eFleetClass } from '../src/sim/ship/enums';

test('each navy commissions two distinct projects in each of six combat slots', () => {
  expect(COMBAT_SLOTS).toHaveLength(6);
  const allProjects = new Set<string>();
  const names = new Set<string>();
  const roles = new Set<string>();
  for (const navy of [eNavy.Imperial, eNavy.Royal] as const) {
    for (const slot of COMBAT_SLOTS) {
      const pair = FLEET_COMBAT_PROJECTS[navy][slot];
      expect(pair).toHaveLength(2);
      const [lead, alternate] = pair;
      expect(lead.role).not.toBe(alternate.role);
      expect(massBudget(lead).wet).not.toBe(massBudget(alternate).wet);
      expect(lead.loadout).not.toEqual(alternate.loadout);
      for (const project of pair) {
        expect(FLEET_PROJECTS[navy][project.fleetClass]).toContain(project);
        expect(SHIPS[project.id]).toBe(project);
        allProjects.add(project.id);
        names.add(project.name);
        roles.add(project.role);
      }
      expect(fleetCombatProject(navy, slot, 1)).toBe(lead);
      expect(fleetCombatProject(navy, slot, 2)).toBe(alternate);
      expect(fleetCombatProject(navy, slot, 3)).toBe(lead);
    }
  }
  expect(allProjects.size).toBe(24);
  expect(names.size).toBe(24);
  expect(roles.size).toBe(24);
});

test('installed equipment leaves enough mass for the remaining sensor suite and mission bay', () => {
  for (const project of Object.values(SHIPS)) {
    const sensorMass = project.radar.mass_t + project.radar.fireControl.mass_t + project.ew.mass_t;
    expect(project.payload.sensors_t, project.id).toBeGreaterThan(sensorMass);
    expect(project.payload.weapons_t, project.id).toBeGreaterThanOrEqual(project.pds.mass_t);
  }
});

test('historic lead projects and the patrol, tug and convoy roles remain selectable', () => {
  expect(fleetProject(eNavy.Imperial, eFleetClass.Corvette, 1)).toBe(KESTREL_BLUEPRINT);
  for (const projects of Object.values(FLEET_COMBAT_PROJECTS.royal)) {
    for (const project of projects) {
      expect(fleetProject(eNavy.Royal, project.fleetClass, 1)).toBe(ROYAL_FLEET[project.fleetClass]);
    }
  }
  expect(fleetProject(eNavy.Royal, eFleetClass.PatrolShip, 19)).toBe(SHIPS.pike);
  expect(fleetProject(eNavy.Royal, eFleetClass.Auxiliary, 20)).toBe(SHIPS.collier);
  expect(fleetProject(eNavy.Imperial, eFleetClass.Auxiliary, 12)).toBe(SHIPS.bogatyr);
  expect(fleetProject(eNavy.Imperial, eFleetClass.PatrolShip, 3)).toBe(SHIPS.dozor);
  expect(() => fleetProject(eNavy.Royal, eFleetClass.Boat, 0)).toThrow(RangeError);
});

test.each([
  ['patrolCraft', 'battleship'], ['torpedoBoat', 'battleship'], ['fastAttackCraft', 'carrier'],
] as const)('commissions %s and %s in their sector slots alongside the existing types', (smallType, capitalType) => {
  const projects = readShipBlueprints({
    ...data.ships,
    sovereign: { ...data.ships.sovereign, fleetClass: 'battlecruiser' },
    regent: { ...data.ships.regent, fleetClass: capitalType },
    lancer: { ...data.ships.lancer, fleetClass: 'boat' },
    swift: { ...data.ships.swift, fleetClass: smallType },
    bastion: { ...data.ships.bastion, fleetClass: 'cruiser' },
    endeavour: { ...data.ships.endeavour, fleetClass: 'lightCruiser' },
  });
  const navy: Record<string, string[]> = {};
  for (const id of Object.values(data.fleetProjects.royal).flat()) {
    (navy[projects[id].fleetClass] ??= []).push(id);
  }
  const fleet = readFleetProjects({ ...data.fleetProjects, [eNavy.Royal]: navy }, projects);
  expect(fleet.projects.royal[capitalType]).toEqual([projects.regent]);
  expect(fleet.projects.royal[smallType]).toEqual([projects.swift]);
  expect(fleet.projects.royal.lightCruiser).toEqual([projects.endeavour]);
  expect(fleet.combatProjects.royal.capital).toEqual([projects.sovereign, projects.regent]);
  expect(fleet.combatProjects.royal.smallCraft).toEqual([projects.lancer, projects.swift]);
  expect(fleet.combatProjects.royal.cruiser).toEqual([projects.bastion, projects.endeavour]);
});

test('an uncommissioned type is available to authors and has no lead project', () => {
  const types = Object.keys(FLEET_CLASSES) as eFleetClass[];
  const empty = types.filter(type => FLEET_PROJECTS.royal[type].length === 0);
  expect(empty.length).toBeGreaterThan(0);
  for (const type of empty) {
    expect(ROYAL_FLEET[type]).toBeUndefined();
    expect(() => fleetProject(eNavy.Royal, type, 1)).toThrow(`royal.${type}`);
  }
});

test('the roster rejects a missing slot or unknown, duplicated and misclassified project IDs', () => {
  const royal = data.fleetProjects.royal;
  const load = (entries: Record<string, unknown>) => readFleetProjects({ ...data.fleetProjects, [eNavy.Royal]: { ...royal, ...entries } }, SHIPS);
  const small = FLEET_COMBAT_PROJECTS.royal.smallCraft[0];
  expect(() => load({ [small.fleetClass]: [] })).toThrow(/royal.smallCraft.*two/);
  expect(() => load({ unknownClass: [] })).toThrow(/royal.unknownClass.*unknown class/);
  expect(() => load({ [small.fleetClass]: [small.id, 'unknownShip'] })).toThrow(/\[1\].*unknownShip/);
  expect(() => load({ [small.fleetClass]: [small.id, small.id] })).toThrow(/\[1\].*already registered/);
  expect(() => load({ [small.fleetClass]: [small.id, 'pike'] })).toThrow(/\[1\].*pike.*patrolShip/);
  expect(() => load({ patrolShip: [] })).toThrow(/royal.patrolShip.*at least one/);
  expect(() => load({ auxiliary: [] })).toThrow(/royal.auxiliary.*at least one/);
});
