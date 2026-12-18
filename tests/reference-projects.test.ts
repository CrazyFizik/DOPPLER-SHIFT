import { expect, test } from 'vitest';
import data from '../data/ships.json';
import { blueprintSummary, massBudget, REFERENCE_PROJECTS, SHIPS } from '../src/sim/blueprints';
import { fleetProject, FLEET_PROJECTS } from '../src/sim/fleetBlueprints';
import { electricalBudget } from '../src/sim/ship/electricalBudget';
import { eShipType, eNavy, eShipRank } from '../src/sim/ship/enums';
import { rankOf } from '../src/sim/ship/registry';
import { allUnits, unitsFromBlueprint } from '../src/sim/ship/units';
import { parameterTables } from '../src/ui/parameterTable';

const variant = SHIPS.ravenIIB;

test('Raven II uses the variant B budget and keeps the commissioned Raven hull', () =>
{
  const raven = data.ships.pike;
  expect(data.ships.ravenIIB).toEqual({
    ...raven,
    loadout: { sarh: 24 },
    name: 'Raven II',
    role: variant.role,
    thruster: { ...raven.thruster, engine: 'gasCore100050' },
    propellant: { ...raven.propellant, capacity_t: 650 },
  });
  const mass = massBudget(variant);
  expect(mass).toMatchObject({ dry: 372, propellant: 650, wet: 1022 });
  expect(rankOf(mass.wet)).toBe(eShipRank.III);
  const units = unitsFromBlueprint(variant);
  expect(allUnits(units).reduce((sum, unit) => sum + unit.installedMass(), 0)).toBeCloseTo(mass.dry, 9);
  expect(electricalBudget(variant)).toEqual(electricalBudget(SHIPS.pike));
  const performance = blueprintSummary(variant);
  expect(performance.accelFull_ms2).toBeCloseTo(0.97847358, 7);
  expect(performance.deltaV_kms).toBeCloseTo(50.53114582, 7);
  expect(performance.fullBurnTime_s).toBe(32500);
});

test('both Raven projects are in service under one type, selected by serial', () =>
{
  expect(REFERENCE_PROJECTS[variant.id]).toBeUndefined();
  expect(FLEET_PROJECTS.royal.patrolShip).toEqual([SHIPS.pike, variant]);
  for (const serial of [1, 2, 19, 20])
    expect(fleetProject(eNavy.Royal, eShipType.PatrolShip, serial)).toBe(serial % 2 === 1 ? SHIPS.pike : variant);
});

test('Settings compares both commissioned Raven designs and lists them in the Royal Fleet', () =>
{
  const settings = parameterTables();
  const sections = settings.split('</section>');
  const comparison = sections.find(section => section.includes('Design comparison'));
  expect(comparison).toContain(SHIPS.pike.name);
  expect(comparison).toContain(variant.name);
  expect(comparison).toContain('<td>Status</td><td>In service</td><td>In service</td>');
  expect(comparison).toContain('<td>Full mass (t)</td><td>992</td><td>1,022</td>');
  const royal = sections.find(section => section.includes('Royal Fleet'));
  expect(royal).toContain(variant.id);
  expect(royal).toContain(variant.name);
  expect(sections.find(section => section.includes('Contact memory'))).toContain('ID firm (%)');
});

test('settings distinguish layout cost, linear scale, rounded mass and fleet status', () =>
{
  const sections = parameterTables().split('</section>');
  const sizes = sections.find(section => section.includes('data/torpedoSizes.json'));
  expect(sizes).toContain('<td>S1</td><td>1</td><td>1</td><td>500</td><td>In service</td>');
  expect(sizes).toContain('<td>S2</td><td>2</td><td>1.5</td><td>1,700</td><td>In service</td>');
  expect(sizes).toContain('<td>S3</td><td>4</td><td>2</td><td>4,000</td><td>Reserve</td>');
  expect(sections.find(section => section.includes('Royal Fleet'))).toContain('<td>S2</td>');
});
