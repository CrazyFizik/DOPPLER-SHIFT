import { expect, test } from 'vitest';
import { loadoutMass_t, SHIPS, REFERENCE_PROJECTS } from '../src/sim/blueprints';
import { eSection, eSide, eUnitStatus } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm, stockTorpedoes } from '../src/sim/ship/spaceShip';
import { allUnits } from '../src/sim/ship/units';
import { shipView } from '../src/sim/ship/view';
import { equipmentReadings, EQUIPMENT_ROWS } from '../src/ui/equipmentReadings';
import { effectLabel, firstRepair, sectionDetails, stateLabel, workClock, workLabel } from '../src/ui/equipmentCard';
import { applyUnitConsequences, stepUnitRepairs, toggleUnit } from '../src/sim/ship/damage';

test('WPN and ENG show only configured families, including an empty line for a spent supply', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.sentinel }, new PlayerHelm());
  const read = () => Object.fromEntries(equipmentReadings(ship.units.weapons.bay, ship, shipView(ship)));
  expect(shipView(ship).weapons.families).toEqual(['sarh', 'arm']);
  expect(read()).not.toHaveProperty('CMD-2');
  stockTorpedoes(ship, { cmd: 2 });
  expect(shipView(ship).weapons.families).toEqual(['sarh', 'arm', 'cmd']);
  expect(read()).toMatchObject({ 'SARH-2': 0, 'ARM-2': 0, 'CMD-2': 2, STOCK: '3.4 t' });
  stockTorpedoes(ship, {});
  expect(shipView(ship).weapons.families).toEqual(['sarh', 'arm']);
  expect(read()).not.toHaveProperty('CMD-2');
});

test('the CMS lists the fitted profile limits and marks an absent set', () =>
{
    for (const blueprint of [SHIPS.burevestnik, SHIPS.swift, SHIPS.trader])
    {
        const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
        const facts = Object.fromEntries(equipmentReadings(ship.units.avionics.cms, ship, shipView(ship)));
        const display = (km: number) => km ? `${km.toLocaleString('en-US')} km` : '—';
        expect(facts['NSR PROF']).toBe(display(blueprint.radar.profileRange_km));
        expect(facts['FCR PROF']).toBe(display(blueprint.radar.fireControl.profileRange_km));
    }
});

test('each installed fitting has finite readings within the two-column ENG card', () => {
  for (const blueprint of Object.values({ ...SHIPS, ...REFERENCE_PROJECTS })) {
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
    const view = shipView(ship);
    for (const unit of allUnits(ship.units)) {
      if (unit === ship.units.hull.structure) continue;
      const readings = equipmentReadings(unit, ship, view);
      expect(readings.length).toBeGreaterThan(0);
      expect(readings.length).toBeLessThanOrEqual(2 * EQUIPMENT_ROWS);
      for (const [key, value] of readings) {
        expect(String(value), `${blueprint.name} / ${unit.spec.model} / ${key}`).not.toMatch(/undefined|NaN|Infinity|^$/);
      }
      if (unit === ship.units.weapons.bay) {
        const facts = Object.fromEntries(readings);
        const aboard = Object.values(blueprint.loadout).reduce((a, b) => a + b, 0);
        expect(facts.TOTAL).toBe(aboard);
        expect(facts.STOCK).toBe(loadoutMass_t(blueprint) + ' t');
        expect(Number(facts.LOADED) + Number(facts.STOWED)).toBe(aboard);
        expect(facts.SIZE).toBe(({ 0: '—', 1: 'S1', 2: 'S2', 4: 'S3' } as const)[blueprint.tubeSize]);
        if (blueprint === SHIPS.burevestnik) expect(facts).toMatchObject({ SARH: 16, CMD: 8, ARM: 8, STOCK: '16 t' });
        if (blueprint === SHIPS.sentinel) expect(facts).toMatchObject({ 'SARH-2': 32, 'ARM-2': 16, STOCK: '81.6 t' });
      }
    }
  }
});

test('ENG shows next transition, parallel completion and halted work separately', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { tank, rcs } = ship.units.flight;
  expect(workClock(3599.9)).toBe('1:00:00');
  expect(workClock(1.25)).toBe('0:00:02');
  expect(workLabel(0, true)).toBe('—');
  tank.ApplyFault(eUnitStatus.Damaged, () => 2700);
  rcs.ApplyFault(eUnitStatus.Failure, () => 2400);
  expect(workLabel(rcs.restart_s, true)).toBe('0:40:00');
  expect(workLabel(rcs.fullRepair_s, true)).toBe('1:20:00');
  expect(workLabel(tank.fullRepair_s, false)).toBe('HALTED');
  expect(firstRepair([tank, rcs])).toBe(rcs);
  const summary = sectionDetails(ship, eSection.Midships);
  expect(summary.next).toBe(rcs);
  expect(summary.full).toBe(4800);
  expect(summary.maximum).toBe(488);
  expect(Object.fromEntries(summary.readings)).toMatchObject({ DAMAGED: 1, FAILURE: 1, ACTIVE: 2, OUTAGES: 1 });
});

test('NEXT SYS identifies the actual fitting due next, even with two radars in the same section', () =>
{
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const { avionics, energy, flight, weapons } = ship.units;
    const next = (section: eSection) => Object.fromEntries(sectionDetails(ship, section).readings)['NEXT SYS'];
    avionics.radar.ApplyFault(eUnitStatus.Damaged, () => 90);
    avionics.fireControl.ApplyFault(eUnitStatus.Failure, () => 60);
    expect(next(eSection.Bow)).toBe('FCR');
    stepUnitRepairs(ship, 60);
    expect(next(eSection.Bow)).toBe('NSR');
    flight.computer.ApplyFault(eUnitStatus.Damaged, () => 10);
    expect(next(eSection.Bow)).toBe('FCC');
    energy.powerPlant.ApplyFault(eUnitStatus.Failure, () => 30);
    expect(next(eSection.Stern)).toBe('PWR');
    weapons.bay.ApplyFault(eUnitStatus.Damaged, () => 40);
    expect(next(eSection.Midships)).toBe('BAY');
});

test('ENG separates SCRAM, power loss and local damage', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { flight, energy, avionics } = ship.units;
  const reactor = flight.mainEngine;
  avionics.cms.ApplyFault(eUnitStatus.Damaged, () => 1800);
  applyUnitConsequences(ship);
  expect(effectLabel(avionics.cms, ship.units)).toBe('ID ×0.5');
  expect(stateLabel(avionics.cms, ship.units)).toBe('DAMAGED');
  expect(stateLabel(avionics.radar, ship.units)).toBe('ONLINE');
  toggleUnit(ship, reactor);
  expect(effectLabel(reactor, ship.units)).toBe('SCRAM');
  expect(effectLabel(energy.powerPlant, ship.units)).toBe('NO OUTPUT');
  expect(effectLabel(avionics.radar, ship.units)).toBe('NO POWER');
  expect(avionics.radar.status).toBe(eUnitStatus.Normal);
  expect(stateLabel(avionics.radar, ship.units)).toBe('OFFLINE');
  expect(energy.powerPlant.fullRepair_s).toBe(0);
  toggleUnit(ship, reactor);
  expect(effectLabel(avionics.cms, ship.units)).toBe('ID ×0.5');
  expect(effectLabel(avionics.radar, ship.units)).toBe('—');
});

test('ENG distinguishes resupply from onboard fuel and reports the leak in both cases', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { tank } = ship.units.flight;
  tank.ApplyFault(eUnitStatus.Damaged, () => 2700);
  const read = (docked: boolean) => Object.fromEntries(equipmentReadings(tank, ship, shipView(ship), docked));
  expect(read(true)).toMatchObject({ SUPPLY: 'BASE', LEAK: '8.2 t/h' });
  expect(read(false)).toMatchObject({ SUPPLY: 'ONBOARD', LEAK: '8.2 t/h' });
  toggleUnit(ship, tank);
  expect(effectLabel(tank, ship.units)).toBe('LEAK');
  expect(read(false)).toMatchObject({ FEED: 'ISOLATED', LEAK: '8.2 t/h', SUPPLIES: 'ENGINE + RCS' });
  toggleUnit(ship, ship.units.flight.mainEngine);
  expect(effectLabel(tank, ship.units)).toBe('LEAK');
});

test('ENG flight computer reports installed authority after tank isolation and restart', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { tank, mainEngine, computer } = ship.units.flight;
  const read = () => Object.fromEntries(equipmentReadings(computer, ship, shipView(ship)));
  mainEngine.ApplyFault(eUnitStatus.Damaged, () => 3600);
  applyUnitConsequences(ship);
  expect(read()).toMatchObject({ ENGINE: '50%', RCS: '100%' });
  toggleUnit(ship, tank);
  expect(read()).toMatchObject({ ENGINE: '0%', RCS: '0%' });
  toggleUnit(ship, tank);
  expect(read()).toMatchObject({ ENGINE: '50%', RCS: '100%' });
});
