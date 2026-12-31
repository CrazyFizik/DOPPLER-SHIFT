import { expect, test } from 'vitest';
import { loadoutMass_t, SHIPS, REFERENCE_PROJECTS } from '../src/sim/blueprints';
import { eSection, eSide, eUnitStatus } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { allUnits } from '../src/sim/ship/units';
import { createEncounter, encounterTime } from '../src/sim/ship/encounter';
import { shipView } from '../src/sim/ship/view';
import { equipmentReadings, EQUIPMENT_ROWS } from '../src/ui/equipmentReadings';
import { effectLabel, firstRepair, sectionDetails, stateLabel, workClock, workLabel } from '../src/ui/equipmentCard';
import { applyUnitConsequences, stepUnitRepairs, toggleUnit } from '../src/sim/ship/damage';
import { wear } from './fixtures/faults';

test('WPN and ENG show only configured families, including an empty line for a spent supply', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.sentinel }, new PlayerHelm());
  const read = () => Object.fromEntries(equipmentReadings(ship.units.weapons.bay, ship, shipView(ship)));
  expect(shipView(ship).weapons.families).toEqual(['dual', 'arm']);
  expect(read()).not.toHaveProperty('CMD-2');
  ship.Bay.Issue({ cmd: 2 });
  expect(shipView(ship).weapons.families).toEqual(['dual', 'arm', 'cmd']);
  expect(read()).toMatchObject({ 'DUAL-2': 0, 'ARM-2': 0, 'CMD-2': 2, STOCK: '7 T' });
  ship.Bay.Issue({});
  expect(shipView(ship).weapons.families).toEqual(['dual', 'arm']);
  expect(read()).not.toHaveProperty('CMD-2');
});

test('the CMS lists the fitted profile limits and marks an absent set', () =>
{
    for (const blueprint of [SHIPS.burevestnik, SHIPS.swift, SHIPS.trader])
    {
        const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
        const facts = Object.fromEntries(equipmentReadings(ship.units.avionics.cms, ship, shipView(ship)));
        const display = (km: number) => km ? `${km.toLocaleString('en-US')} KM` : '—';
        expect(facts['NSR PROF']).toBe(display(blueprint.radar.profileRange_km));
        expect(facts['FCR PROF']).toBe(display(blueprint.radar.fireControl.profileRange_km));
    }
});

test.each([1, 1 / 60])('EW isolation hides transmissions without restarting DRFM at step %s s', dt => {
  const helm = new PlayerHelm();
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.burevestnik }, helm);
  const world = createEncounter(5, [ship]);
  const suite = ship.units.avionics.ew;
  const read = () => {
    world.Step(dt);
    const view = shipView(ship, null, encounterTime(world));
    const card = Object.fromEntries(equipmentReadings(suite, ship, view));
    const emitted = world.snapshot.find(s => s.id === ship.id)!;
    expect(view.ew.drfmActive).toBe(!!emitted.drfm?.length);
    expect(view.ew.jammer).toBe(emitted.jammer > 0);
    return { jammer: card.JAM, drfm: card.DRFM, available: view.ew.available };
  };

  helm.push({ kind: 'drfm' });
  helm.push({ kind: 'jammer', on: true });
  expect(read()).toEqual({ jammer: 'ON', drfm: 'ON', available: true });
  const { until, ready } = ship.ew.drfm;
  toggleUnit(ship, suite);
  expect(read()).toEqual({ jammer: 'OFFLINE', drfm: 'OFFLINE', available: false });
  toggleUnit(ship, suite);
  expect(read()).toEqual({ jammer: 'OFF', drfm: 'ON', available: true });
  expect(ship.ew.drfm).toMatchObject({ activations: 1, until, ready });
});

test('an expired DRFM programme stays off when EW power returns during recharge', () => {
  const helm = new PlayerHelm();
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.burevestnik }, helm);
  const world = createEncounter(5, [ship]);
  const suite = ship.units.avionics.ew;
  helm.push({ kind: 'drfm' });
  world.Step(1);
  const { until, ready } = ship.ew.drfm;
  expect(until).toBeGreaterThan(encounterTime(world));
  toggleUnit(ship, suite);
  while (encounterTime(world) < until) world.Step(1);
  toggleUnit(ship, suite);
  world.Step(1);

  const view = shipView(ship, null, encounterTime(world));
  expect(view.ew.available).toBe(true);
  expect(view.ew.drfmActive).toBe(false);
  expect(view.ew.drfmReadyIn).toBeGreaterThan(0);
  expect(view.ew.drfmReadyIn).toBeCloseTo(ready - encounterTime(world));
  expect(Object.fromEntries(equipmentReadings(suite, ship, view)).DRFM).toBe('OFF');
  expect(world.snapshot.find(s => s.id === ship.id)!.drfm).toBeNull();
  expect(ship.ew.drfm.activations).toBe(1);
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
        expect(facts.STOCK).toBe(loadoutMass_t(blueprint) + ' T');
        expect(Number(facts.LOADED) + Number(facts.STOWED)).toBe(aboard);
        expect(facts.SIZE).toBe(({ 0: '—', 1: 'S1', 2: 'S2', 4: 'S3' } as const)[blueprint.tubeSize]);
        if (blueprint === SHIPS.burevestnik) expect(facts).toMatchObject({ DUAL: 16, CMD: 8, ARM: 8, STOCK: '32 T' });
        if (blueprint === SHIPS.sentinel) expect(facts).toMatchObject({ 'DUAL-2': 32, 'ARM-2': 16, STOCK: '168 T' });
      }
    }
  }
});

test('ENG shows the next repair, the last one and halted work', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { tank, rcs } = ship.units.flight;
  expect(workClock(3599.9)).toBe('1:00:00');
  expect(workClock(1.25)).toBe('0:00:02');
  expect(workLabel(0, true)).toBe('—');
  tank.ApplyFault(2700);
  rcs.ApplyFault(2400);
  expect(workLabel(rcs.repair_s, true)).toBe('0:40:00');
  expect(workLabel(tank.repair_s, false)).toBe('HALTED');
  expect(firstRepair([tank, rcs])).toBe(rcs);
  const summary = sectionDetails(ship, eSection.Midships);
  expect(summary.next).toBe(rcs);
  expect(summary.full).toBe(2700);
  expect(summary.maximum).toBe(460);
  expect(Object.fromEntries(summary.readings)).toMatchObject({ DAMAGED: 0, FAILURE: 2, ACTIVE: 2, OUTAGES: 2 });
  stepUnitRepairs(ship, 2400);
  // Repaired by the crew: no work is left, and the unit stays DAMAGED.
  expect(workLabel(rcs.repair_s, true)).toBe('—');
  expect(stateLabel(rcs, ship.units)).toBe('DAMAGED');
  expect(Object.fromEntries(sectionDetails(ship, eSection.Midships).readings)).toMatchObject({ DAMAGED: 1, FAILURE: 1, ACTIVE: 1 });
});

test('NEXT SYS identifies the actual fitting due next, even with two radars in the same section', () =>
{
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const { avionics, energy, flight, weapons } = ship.units;
    const next = (section: eSection) => Object.fromEntries(sectionDetails(ship, section).readings)['NEXT SYS'];
    avionics.radar.ApplyFault(90);
    avionics.fireControl.ApplyFault(60);
    expect(next(eSection.Bow)).toBe('FCR');
    stepUnitRepairs(ship, 60);
    expect(next(eSection.Bow)).toBe('NSR');
    flight.computer.ApplyFault(10);
    expect(next(eSection.Bow)).toBe('FCC');
    energy.powerPlant.ApplyFault(30);
    expect(next(eSection.Stern)).toBe('PWR');
    weapons.bay.ApplyFault(40);
    expect(next(eSection.Midships)).toBe('BAY');
});

test('ENG separates SCRAM, power loss and local damage', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { flight, energy, avionics } = ship.units;
  const reactor = flight.mainEngine;
  wear(avionics.cms);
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
  expect(energy.powerPlant.worn).toBe(false);
  toggleUnit(ship, reactor);
  expect(effectLabel(avionics.cms, ship.units)).toBe('ID ×0.5');
  expect(effectLabel(avionics.radar, ship.units)).toBe('—');
});

test('ENG distinguishes resupply from onboard fuel and reports the leak in both cases', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { tank } = ship.units.flight;
  wear(tank);
  const read = (docked: boolean) => Object.fromEntries(equipmentReadings(tank, ship, shipView(ship), docked));
  expect(read(true)).toMatchObject({ SUPPLY: 'BASE', LEAK: '7.98 T/H' });
  expect(read(false)).toMatchObject({ SUPPLY: 'ONBOARD', LEAK: '7.98 T/H' });
  toggleUnit(ship, tank);
  expect(effectLabel(tank, ship.units)).toBe('LEAK');
  expect(read(false)).toMatchObject({ FEED: 'ISOLATED', LEAK: '7.98 T/H', SUPPLIES: 'ENGINE + RCS' });
  toggleUnit(ship, ship.units.flight.mainEngine);
  expect(effectLabel(tank, ship.units)).toBe('LEAK');
});

test('ENG flight computer reports installed authority after tank isolation and restart', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { tank, mainEngine, computer } = ship.units.flight;
  const read = () => Object.fromEntries(equipmentReadings(computer, ship, shipView(ship)));
  wear(mainEngine);
  applyUnitConsequences(ship);
  expect(read()).toMatchObject({ ENGINE: '80%', RCS: '100%' });
  toggleUnit(ship, tank);
  expect(read()).toMatchObject({ ENGINE: '0%', RCS: '0%' });
  toggleUnit(ship, tank);
  expect(read()).toMatchObject({ ENGINE: '80%', RCS: '100%' });
});

test('the equipment card shows pack stock, the safe interval and the independent CMEE outage', () =>
{
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const facts = () => Object.fromEntries(equipmentReadings(ship.Cmee, ship, shipView(ship)));
    expect(facts()).toMatchObject({ PACKS: '16 / 16', STATE: 'READY', 'PER SIDE': 4, RCS: '320 M²' });
    expect(facts()).toMatchObject({
        'CHAFF LIFE': ship.blueprint.cmee.chaffLife_s + ' S',
        'FLARE LIFE': ship.blueprint.cmee.flareLife_s + ' S',
    });
    ship.ApplyOrder({ kind: 'chaff' });
    expect(facts()).toMatchObject({ PACKS: '15 / 16', STATE: 'BUSY', 'READY IN': '18 S' });
    toggleUnit(ship, ship.Cmee);
    expect(facts()).toMatchObject({ PACKS: '15 / 16', STATE: 'OFFLINE', 'READY IN': '0 S' });
    expect(shipView(ship).ew.available).toBe(true);
    toggleUnit(ship, ship.Cmee);
    expect(facts().STATE).toBe('READY');
    wear(ship.Cmee);
    expect(effectLabel(ship.Cmee, ship.units)).toBe('EJECT ↓');
});
