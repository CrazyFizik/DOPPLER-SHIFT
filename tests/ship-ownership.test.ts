import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { eCrewStatus, eShipLoss, eSide } from '../src/sim/ship/enums';
import { createEncounter, stepEncounter, shipLost } from '../src/sim/ship/encounter';
import { createSpaceShip, PlayerHelm, SpaceShip } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';

test('an unarmed hull owns its service, loss and crew without a weapon ledger', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 42,
    blueprint: { ...SHIPS.bogatyr, tubes: 0, loadout: {} } }, new PlayerHelm());
  const world = createEncounter(123, [ship]);
  expect(ship).toBeInstanceOf(SpaceShip);
  expect(ship).not.toHaveProperty('weapons');
  expect(ship.units.weapons).not.toHaveProperty('hull');
  expect(ship.Bay.Total).toBe(0);
  expect(ship.Pds).toBe(ship.units.weapons.pds);
  ship.ApplyOrder({ kind: 'sos' });
  expect(ship.beacon.On).toBe(true);
  const before = shipView(ship);
  expect(before.shipStatus).toMatchObject({ hull: 100, destroyed: false, crew: { status: eCrewStatus.Aboard } });
  shipLost(world, ship, eShipLoss.Stern, 0);
  shipLost(world, ship, eShipLoss.Bow, 1);
  ship.ApplyOrder({ kind: 'sos' });
  expect(ship.beacon.On).toBe(false);
  const after = shipView(ship);
  expect(after.shipStatus).toMatchObject({ destroyed: true, loss: eShipLoss.Stern, crew: { status: eCrewStatus.Evacuating } });
  expect(before.shipStatus.crew.status).toBe(eCrewStatus.Aboard);
  expect(after.weapons).not.toHaveProperty('destroyed');
  stepEncounter(world, 1_000);
  expect(after.shipStatus.crew.status).toBe(eCrewStatus.Evacuating);
  expect(ship.crew.status).toBe(eCrewStatus.Evacuated);
  expect(world.combatReports.get(ship.id)?.filter(r => r.kind === 'loss')).toHaveLength(1);
  expect(world.combatReports.get(ship.id)?.filter(r => r.kind === 'crew-evacuated')).toHaveLength(1);
});
