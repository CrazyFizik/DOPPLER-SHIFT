import { expect, test } from 'vitest';
import { advanceSectorFrame, createSectorRun, sendSos } from '../src/game/sector';
import { massBudget, SHIPS, type ShipBlueprint } from '../src/sim/blueprints';
import { COMBAT_SLOTS, FLEET_COMBAT_PROJECTS } from '../src/sim/fleetBlueprints';
import { HULL_LAYOUTS } from '../src/sim/ship/equipment';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, shipMass, type SpaceShip } from '../src/sim/ship/spaceShip';
import { HULL_SECTIONS } from '../src/sim/ship/subsystem';
import { allUnits, unitById, unitsInSection } from '../src/sim/ship/units';
import { eSide } from '../src/sim/ship/enums';

/** SOS, then Fleet Command's answer at once: the tug puts out. */
function sosAnswered(run: Parameters<typeof sendSos>[0]): void {
  sendSos(run);
  if (!run.sos) return;
  run.sos.reply_s = 0;
  advanceSectorFrame(run, run.simulationRate);
}

function expectCommissioned(ship: SpaceShip, design: ShipBlueprint): void {
  expect(ship.blueprint).toBe(design);
  expect(ship.helm.blueprint).toBe(design);
  expect(ship.identity.shipType).toBe(design.shipType);
  expect(ship.units.flight.mainEngine.spec.thrust_kN).toBe(design.thruster.engine.thrust_kN);
  expect(ship.units.flight.tank.spec.capacity_t).toBe(design.propellant.capacity_t);
  expect(shipMass(ship)).toBeCloseTo(massBudget(design).dry + ship.helm.s.propellant, 8);
  expect(ship.Bay.Tubes).toHaveLength(design.tubes);
  expect(ship.sensors.radar.spec).toBe(design.radar);
}

test('sector creation honours a prepared Martian hull and the ordinary opening commissions Burevestnik', () => {
  expectCommissioned(createSectorRun().duel.player, SHIPS.burevestnik);
  for (const slot of COMBAT_SLOTS) {
    for (const design of FLEET_COMBAT_PROJECTS.martianRepublic[slot]) {
      const run = createSectorRun(createDefaultFlight(design), 8);
      expectCommissioned(run.duel.player, design);
      expect(run.duel.player.identity.side).toBe('blue');
      expect(run.propellantCapacity).toBe(design.propellant.capacity_t);
    }
  }
});

test('commissioning sister ships gives every combat design independently owned installations in its fitted sections', () => {
  for (const [side, roster] of [[eSide.Blue, FLEET_COMBAT_PROJECTS.martianRepublic], [eSide.Red, FLEET_COMBAT_PROJECTS.solarEmpire]] as const) {
    for (const design of COMBAT_SLOTS.flatMap(slot => roster[slot])) {
      const first = createSpaceShip(1, { side, hullNumber: 11, blueprint: design }, new PlayerHelm());
      const sister = createSpaceShip(2, { side, hullNumber: 12, blueprint: design }, new PlayerHelm());
      expectCommissioned(first, design);
      const layout = HULL_LAYOUTS[design.layout];
      for (const unit of allUnits(first.units)) {
        const id = unit.spec.installationId;
        expect(unitsInSection(first.units, layout[id].section), design.id + '.' + id).toContain(unit);
        unit.Destroy();
        unit.powered = false;
        const other = unitById(sister.units, id);
        expect(other?.destroyed, design.id + '.' + id).toBe(false);
        expect(other?.powered, design.id + '.' + id).toBe(true);
      }
      const sectionMass = HULL_SECTIONS.flatMap(section => unitsInSection(first.units, section))
        .reduce((sum, unit) => sum + unit.installedMass(), 0);
      expect(sectionMass, design.id).toBeCloseTo(massBudget(design).dry, 8);
    }
  }
});

test('the director commissions the active Earth patrol, civilian trader and Martian SOS tug', () => {
  const observed = new Set<ShipBlueprint>();
  for (let seed = 1; seed <= 12; seed++) {
    const run = createSectorRun(undefined, seed);
    const patrol = run.duel.encounter.ships.find(ship => ship.identity.side === eSide.Red)!;
    observed.add(patrol.blueprint);
    expectCommissioned(patrol, SHIPS[patrol.blueprint.id]);
    expect(patrol.helm.s.propellant).toBe(patrol.blueprint.propellant.capacity_t);
  }
  expect(observed).toEqual(new Set(FLEET_COMBAT_PROJECTS.solarEmpire.smallCraft));

  const run = createSectorRun();
  run.nextNeutral_s = 1;
  advanceSectorFrame(run, 1);
  const trader = run.duel.encounter.ships.find(ship => ship.identity.side === eSide.Neutral)!;
  expectCommissioned(trader, SHIPS.trader);
  // Out from the base, so the tug is still on its way after the answer.
  run.duel.player.helm.s.pos = { x: 3_000, y: 0 };
  sosAnswered(run);
  const tug = run.duel.encounter.ships.find(ship => ship.id === run.tugShipId)!;
  expectCommissioned(tug, SHIPS.bogatyr);
  expect(tug.identity.side).toBe('blue');
});

test('ship construction rejects a prepared flight for a different design', () => {
  expect(() => createSpaceShip(1, { side: eSide.Red, hullNumber: 20, blueprint: SHIPS.swift },
    createDefaultFlight(SHIPS.burevestnik), new PlayerHelm())).toThrow(/same blueprint/);
});
