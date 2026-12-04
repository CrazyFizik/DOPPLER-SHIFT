import { expect, test } from 'vitest';
import data from '../data/ships.json';
import { KESTREL_BLUEPRINT, massBudget, readShipBlueprints, SHIPS } from '../src/sim/blueprints';
import { COMBAT_SLOTS, FLEET_COMBAT_PROJECTS, FLEET_PROJECTS, fleetCombatProject, fleetProject, readFleetProjects, ROYAL_FLEET } from '../src/sim/fleetBlueprints';
import { FLEET_CLASSES } from '../src/sim/ship/registry';
import { eNavy, eFleetClass, eService } from '../src/sim/ship/enums';

test('the sparse fleet commissions only the five accepted naval projects', () => {
  const ids: string[] = [];
  for (const navy of [eNavy.Imperial, eNavy.Royal]) {
    for (const [type, projects] of Object.entries(FLEET_PROJECTS[navy])) {
      for (const project of projects) {
        expect(project.fleetClass).toBe(type);
        expect(SHIPS[project.id]).toBe(project);
        ids.push(project.id);
      }
    }
    for (const slot of COMBAT_SLOTS) {
      const projects = FLEET_COMBAT_PROJECTS[navy][slot];
      if (projects.length) expect(fleetCombatProject(navy, slot, projects.length + 1)).toBe(projects[0]);
      else expect(() => fleetCombatProject(navy, slot, 1)).toThrow(`No commissioned projects in ${navy}.${slot}`);
    }
  }
  expect(ids.sort()).toEqual(['bogatyr', 'burevestnik', 'pike', 'sentinel', 'swift']);
});

test('installed equipment leaves enough mass for the remaining sensor suite and mission bay', () => {
  for (const project of Object.values(SHIPS)) {
    const sensorMass = project.radar.mass_t + project.radar.fireControl.mass_t + project.ew.mass_t;
    expect(project.payload.sensors_t, project.id).toBeGreaterThan(sensorMass);
    expect(project.payload.weapons_t, project.id).toBeGreaterThanOrEqual(project.pds.mass_t);
  }
});

test('active patrol, frigate, player and tug projects remain selectable by any positive serial', () => {
  expect(fleetProject(eNavy.Imperial, eFleetClass.Corvette, 1)).toBe(KESTREL_BLUEPRINT);
  expect(fleetProject(eNavy.Royal, eFleetClass.Boat, 20)).toBe(SHIPS.swift);
  expect(fleetProject(eNavy.Royal, eFleetClass.PatrolShip, 19)).toBe(SHIPS.pike);
  expect(fleetProject(eNavy.Royal, eFleetClass.Frigate, 20)).toBe(SHIPS.sentinel);
  expect(fleetProject(eNavy.Imperial, eFleetClass.Auxiliary, 12)).toBe(SHIPS.bogatyr);
  expect(() => fleetProject(eNavy.Royal, eFleetClass.Boat, 0)).toThrow(RangeError);
});

// Synthetic authoring fixtures retain support for future types without commissioning them in the game.
test.each([
  [eFleetClass.PatrolCraft, eFleetClass.Battleship], [eFleetClass.TorpedoBoat, eFleetClass.Battleship],
  [eFleetClass.FastAttackCraft, eFleetClass.Carrier],
])('maps authored %s and %s to the proper scenario slots', (smallType, capitalType) => {
  const projects = readShipBlueprints({
    ...data.ships,
    alternate: { ...data.ships.swift, fleetClass: smallType },
    capital: { ...data.ships.sentinel, fleetClass: capitalType, service: eService.Formation },
    light: { ...data.ships.sentinel, fleetClass: eFleetClass.LightCruiser },
  });
  const fleet = readFleetProjects({ imperial: data.fleetProjects.imperial, royal: {
    boat: ['swift'], [smallType]: ['alternate'], [capitalType]: ['capital'], lightCruiser: ['light'],
  } }, projects);
  expect(fleet.projects.royal[capitalType]).toEqual([projects.capital]);
  expect(fleet.combatProjects.royal.capital).toEqual([projects.capital]);
  expect(fleet.combatProjects.royal.smallCraft).toEqual([projects.swift, projects.alternate]);
  expect(fleet.combatProjects.royal.cruiser).toEqual([projects.light]);
  expect(massBudget(projects.alternate)).toEqual(massBudget(projects.swift));
});

test('the loader keeps three projects in authored order without requiring a fixed roster size', () => {
  const projects = readShipBlueprints({ ...data.ships, sister: { ...data.ships.swift }, third: { ...data.ships.swift } });
  const fleet = readFleetProjects({ imperial: data.fleetProjects.imperial,
    royal: { boat: ['swift', 'sister', 'third'] } }, projects);
  expect(fleet.combatProjects.royal.smallCraft.map(bp => bp.id)).toEqual(['swift', 'sister', 'third']);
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

test('sparse rosters still reject unknown, duplicated and misclassified project IDs', () => {
  const load = (entries: Record<string, unknown>) => readFleetProjects({ ...data.fleetProjects,
    royal: { ...data.fleetProjects.royal, ...entries } }, SHIPS);
  expect(() => load({ unknownClass: [] })).toThrow(/royal.unknownClass.*unknown class/);
  expect(() => load({ boat: ['swift', 'unknownShip'] })).toThrow(/\[1\].*unknownShip/);
  expect(() => load({ boat: ['swift', 'swift'] })).toThrow(/\[1\].*already registered/);
  expect(() => load({ boat: ['swift', 'pike'] })).toThrow(/\[1\].*pike.*patrolShip/);
  expect(() => load({ corvette: ['burevestnik'] })).toThrow(/already registered/);
  expect(() => load({ boat: 'swift' })).toThrow(/royal.boat.*expected a list/);
});
