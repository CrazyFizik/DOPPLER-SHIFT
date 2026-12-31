import { expect, test } from 'vitest';
import data from '../data/ships.json';
import { blueprintSummary, massBudget, REFERENCE_PROJECTS, SHIPS } from '../src/sim/blueprints';
import { fleetProject, FLEET_PROJECTS } from '../src/sim/fleetBlueprints';
import { electricalBudget } from '../src/sim/ship/electricalBudget';
import { eShipType, eFaction, eShipRank, eSide } from '../src/sim/ship/enums';
import { sideNames } from '../src/sim/factions';
import { rankOf } from '../src/sim/ship/registry';
import { allUnits, unitsFromBlueprint } from '../src/sim/ship/units';
import { parameterTables } from '../src/ui/parameterTable';

const variant = SHIPS.ravenIIB;

test('Rook uses the variant B budget and keeps the commissioned Raven hull', () =>
{
  const raven = data.ships.pike;
  expect(data.ships.ravenIIB).toEqual({
    ...raven,
    loadout: { sarh: 24 },
    name: 'Rook-class patrol ship',
    role: variant.role,
    thruster: { ...raven.thruster, engine: 'openGas8000', tanks_t: 66 },
    propellant: { ...raven.propellant, capacity_t: 721 },
    // Twice the drive mass and a harder push ask for a heavier frame.
    structure: { bow_t: 24, mid_t: 28, stern_t: 28 },
    payload: { ...raven.payload, weapons_t: raven.payload.weapons_t + 8 },
  });
  const mass = massBudget(variant);
  expect(mass).toMatchObject({ dry: 386, propellant: 721, wet: 1107 });
  expect(rankOf(mass.wet)).toBe(eShipRank.III);
  const units = unitsFromBlueprint(variant);
  expect(allUnits(units).reduce((sum, unit) => sum + unit.installedMass(), 0)).toBeCloseTo(mass.dry, 9);
  expect(electricalBudget(variant)).toEqual(electricalBudget(SHIPS.pike));
  const performance = blueprintSummary(variant);
  expect(performance.accelFull_ms2).toBeCloseTo(8000 / 1107, 7);
  expect(performance.deltaV_kms).toBeCloseTo(50 * Math.log(1107 / 386), 7);
  expect(performance.fullBurnTime_s).toBe(721 / (8000 / 50 / 1000));
});

test('both Raven projects are in service under one type, selected by serial', () =>
{
  expect(REFERENCE_PROJECTS[variant.id]).toBeUndefined();
  expect(FLEET_PROJECTS.solarEmpire.patrolShip).toEqual([SHIPS.pike, variant]);
  for (const serial of [1, 2, 19, 20])
    expect(fleetProject(eFaction.SolarEmpire, eShipType.PatrolShip, serial)).toBe(serial % 2 === 1 ? SHIPS.pike : variant);
});

test('Settings compares both commissioned Raven designs and lists them in the Earth fleet', () =>
{
  const settings = parameterTables();
  const sections = settings.split('</section>');
  const comparison = sections.find(section => section.includes('Design comparison'));
  expect(comparison).toContain(SHIPS.pike.name);
  expect(comparison).toContain(variant.name);
  expect(comparison).toContain('<td>Status</td><td>In service</td><td>In service</td>');
  expect(comparison).toContain('<td>Full mass (t)</td><td>1,073</td><td>1,107</td>');
  const empire = sections.find(section => section.includes(`${sideNames(eSide.Red).adjective} fleet`));
  expect(empire).toContain(variant.id);
  expect(empire).toContain(variant.name);
  expect(sections.find(section => section.includes('Contact memory'))).toContain('ID firm (%)');
});

test('settings distinguish layout cost, linear scale, rounded mass and fleet status', () =>
{
  const sections = parameterTables().split('</section>');
  const sizes = sections.find(section => section.includes('data/torpedoSizes.json'));
  expect(sizes).toContain('<td>S1</td><td>1</td><td>1</td><td>1,000</td><td>In service</td>');
  expect(sizes).toContain('<td>S2</td><td>2</td><td>1.5</td><td>3,500</td><td>In service</td>');
  expect(sizes).toContain('<td>S3</td><td>4</td><td>2</td><td>8,000</td><td>Reserve</td>');
  expect(sections.find(section => section.includes(`${sideNames(eSide.Red).adjective} fleet`))).toContain('<td>S2</td>');
});
