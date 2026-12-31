import { expect, test } from 'vitest';
import data from '../data/ships.json';
import { canCommission, KESTREL_BLUEPRINT, massBudget, readShipBlueprints, SHIPS } from '../src/sim/blueprints';
import { COMBAT_SLOTS, FLEET_COMBAT_PROJECTS, FLEET_PROJECTS, fleetCombatProject, fleetProject, FLEET_FACTIONS, readFleetProjects, EMPIRE_FLEET } from '../src/sim/fleetBlueprints';
import { SHIP_TYPES } from '../src/sim/ship/registry';
import { eFaction, eShipType, eService, eShipyard, eSide } from '../src/sim/ship/enums';

test('the sparse fleet commissions seven naval projects by exact type', () => {
  const ids: string[] = [];
  for (const navy of FLEET_FACTIONS) {
    for (const [type, projects] of Object.entries(FLEET_PROJECTS[navy])) {
      for (const project of projects) {
        expect(project.shipType).toBe(type);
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
  expect(ids.sort()).toEqual(['bogatyr', 'burevestnik', 'herald', 'pike', 'ravenIIB', 'sentinel', 'swift']);
});

test('installed equipment leaves enough mass for the remaining sensor suite and mission bay', () => {
  for (const project of Object.values(SHIPS)) {
    const sensorMass = project.radar.mass_t + project.radar.fireControl.mass_t + project.ew.mass_t;
    expect(project.payload.sensors_t, project.id).toBeGreaterThan(sensorMass);
    expect(project.payload.weapons_t, project.id).toBeGreaterThanOrEqual(project.pds.mass_t);
  }
});

test('active patrol, frigate, player and tug projects remain selectable by any positive serial', () => {
  expect(fleetProject(eFaction.MartianRepublic, eShipType.Corvette, 1)).toBe(KESTREL_BLUEPRINT);
  expect(fleetProject(eFaction.SolarEmpire, eShipType.PatrolBoat, 20)).toBe(SHIPS.swift);
  expect(fleetProject(eFaction.SolarEmpire, eShipType.PatrolShip, 19)).toBe(SHIPS.pike);
  expect(fleetProject(eFaction.SolarEmpire, eShipType.Frigate, 20)).toBe(SHIPS.sentinel);
  expect(fleetProject(eFaction.MartianRepublic, eShipType.Auxiliary, 12)).toBe(SHIPS.bogatyr);
  expect(() => fleetProject(eFaction.SolarEmpire, eShipType.PatrolBoat, 0)).toThrow(RangeError);
});

// Synthetic authoring fixtures retain support for future types without commissioning them in the game.
test.each([
  [eShipType.PatrolCraft, eShipType.Battleship], [eShipType.TorpedoBoat, eShipType.Battleship],
  [eShipType.FastAttackCraft, eShipType.Carrier],
])('maps authored %s and %s to the proper scenario slots', (smallType, capitalType) => {
  const projects = readShipBlueprints({
    ...data.ships,
    alternate: { ...data.ships.swift, shipType: smallType },
    capital: { ...data.ships.sentinel, shipType: capitalType, service: eService.Formation },
    light: { ...data.ships.sentinel, shipType: eShipType.LightCruiser },
  });
  const fleet = readFleetProjects({ martianRepublic: data.fleetProjects.martianRepublic, solarEmpire: {
    patrolBoat: ['swift'], [smallType]: ['alternate'], [capitalType]: ['capital'], lightCruiser: ['light'],
  } }, projects);
  expect(fleet.projects.solarEmpire[capitalType]).toEqual([projects.capital]);
  expect(fleet.combatProjects.solarEmpire.capital).toEqual([projects.capital]);
  expect(fleet.combatProjects.solarEmpire.smallCraft).toEqual([projects.swift, projects.alternate]);
  expect(fleet.combatProjects.solarEmpire.cruiser).toEqual([projects.light]);
  expect(massBudget(projects.alternate)).toEqual(massBudget(projects.swift));
});

test('the loader keeps three projects in authored order without requiring a fixed roster size', () => {
  const projects = readShipBlueprints({ ...data.ships, sister: { ...data.ships.swift }, third: { ...data.ships.swift } });
  const fleet = readFleetProjects({ martianRepublic: data.fleetProjects.martianRepublic,
    solarEmpire: { patrolBoat: ['swift', 'sister', 'third'] } }, projects);
  expect(fleet.combatProjects.solarEmpire.smallCraft.map(bp => bp.id)).toEqual(['swift', 'sister', 'third']);
});

test('an uncommissioned type is available to authors and has no lead project', () => {
  const types = Object.keys(SHIP_TYPES) as eShipType[];
  const empty = types.filter(type => FLEET_PROJECTS.solarEmpire[type].length === 0);
  expect(empty.length).toBeGreaterThan(0);
  for (const type of empty) {
    expect(EMPIRE_FLEET[type]).toBeUndefined();
    expect(() => fleetProject(eFaction.SolarEmpire, type, 1)).toThrow(`solarEmpire.${type}`);
  }
});

test('sparse rosters still reject unknown, duplicated and misclassified project IDs', () => {
  const load = (entries: Record<string, unknown>) => readFleetProjects({ ...data.fleetProjects,
    solarEmpire: { ...data.fleetProjects.solarEmpire, ...entries } }, SHIPS);
  expect(() => load({ unknownClass: [] })).toThrow(/solarEmpire.unknownClass.*unknown class/);
  expect(() => load({ patrolBoat: ['swift', 'unknownShip'] })).toThrow(/\[1\].*unknownShip/);
  expect(() => load({ patrolBoat: ['swift', 'swift'] })).toThrow(/\[1\].*already registered/);
  expect(() => load({ patrolBoat: ['swift', 'pike'] })).toThrow(/\[1\].*pike.*patrolShip/);
  expect(() => load({ corvette: ['burevestnik'] })).toThrow(/solarEmpire.corvette.*shipyard/);
  expect(() => load({ patrolBoat: 'swift' })).toThrow(/solarEmpire.patrolBoat.*expected a list/);
});

test('shipyard licences apply regardless of which navy happens to list a hull', () =>
{
    expect(SHIPS.burevestnik.shipyard).toBe(eShipyard.MartianRepublic);
    expect(SHIPS.sentinel.shipyard).toBe(eShipyard.SolarEmpire);
    expect(SHIPS.herald.shipyard).toBe(eShipyard.SolarEmpire);
    expect(canCommission(SHIPS.herald, eSide.Neutral)).toBe(false);
    expect(canCommission(SHIPS.herald, eSide.Blue)).toBe(false);
    for (const key of ['swift', 'pike', 'ravenIIB', 'trader', 'bogatyr'])
    {
        expect(SHIPS[key].shipyard).toBe(eShipyard.Public);
        for (const side of Object.values(eSide)) expect(canCommission(SHIPS[key], side)).toBe(true);
    }
    expect(canCommission(SHIPS.sentinel, eSide.Neutral)).toBe(false);
    expect(canCommission(SHIPS.burevestnik, eSide.Neutral)).toBe(false);
    expect(() => readFleetProjects({ martianRepublic: { frigate: ['sentinel'] }, solarEmpire: {} }, SHIPS))
        .toThrow(/martianRepublic.frigate.*shipyard/);
    expect(() => readShipBlueprints({ x: { ...data.ships.swift, shipyard: 'unknown' } })).toThrow(/x.shipyard/);
    const fleet = readFleetProjects({ martianRepublic: { patrolBoat: ['swift'] }, solarEmpire: { patrolBoat: ['swift'] } }, SHIPS);
    expect(fleet.projects.martianRepublic.patrolBoat).toEqual(fleet.projects.solarEmpire.patrolBoat);
});
