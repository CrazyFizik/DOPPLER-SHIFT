import { eRoundFormat } from '../src/sim/weapons/enums';
import { expect, test } from 'vitest';
import { KESTREL_BLUEPRINT } from '../src/sim/blueprints';
import { eSide } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { MissionBay } from '../src/sim/weapons/bay/MissionBay';
import { TORPEDO_TYPES } from '../src/sim/weapons/catalog/TorpedoCatalogue';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { Dock } from '../src/game/Dock';
import { SECTOR_TUNING } from '../src/game/sector';

function commission() {
  return createSpaceShip(71, { side: eSide.Red, hullNumber: 71, blueprint: {
    ...KESTREL_BLUEPRINT, tubes: 4, loadout: { sarh: 4, arm: 1, cmd: 2 },
  } }, new PlayerHelm());
}

test('commissioning and controlled release conserve each family, including a loading tube', () => {
  const ship = commission();
  const bay = ship.Bay;
  expect(bay).toBeInstanceOf(MissionBay);
  expect(bay).toBe(ship.units.weapons.bay);
  const initial = bay.Tubes;
  const stores = bay.Stores;
  const loaded = TORPEDO_TYPES.filter(type => ship.blueprint.loadout[type]);
  expect(initial.map(t => t.loaded)).toEqual([...loaded, 'sarh']);
  expect(bay.TryRelease(0, 'arm', 1)).toBeNull();
  expect(bay.Total).toBe(7);
  expect(bay.TryRelease(0, 'sarh', 1)).toBe('sarh');
  expect(bay.TryRelease(0, 'sarh', 1)).toBeNull();
  bay.Update(1);
  const deadline = 1 + WEAPON_TUNING.tubes.reload_s;
  expect(bay.Tubes[0].readyAt).toBe(deadline);
  bay.Select(0, 'sarh');
  expect(bay.TryRelease(0, 'sarh', deadline - 0.001)).toBeNull();
  expect(bay.TryRelease(0, 'sarh', deadline)).toBe('sarh');
  for (const type of TORPEDO_TYPES) {
    const count = bay.Stores[type] + bay.Tubes.filter(t => t.loaded === type).length;
    expect(count + (type === 'sarh' ? 2 : 0)).toBe(ship.blueprint.loadout[type] ?? 0);
    expect(count).toBe(bay.Aboard(type));
  }
  expect(Object.isFrozen(initial)).toBe(true);
  expect(Object.isFrozen(initial[0])).toBe(true);
  expect(initial[0].readyAt).toBe(0);
  expect(stores.sarh).toBe(2);
  Dock.Restock(ship);
  Dock.Restock(ship);
  expect(bay.Total).toBe(7);
  expect(bay.Tubes[0].loaded).toBeNull();
  expect(ship.ReceiveRounds('sarh', 1)).toBe(0);
});

test('changing a loader returns exactly one item and restarts only the new feed', () => {
  const bay = commission().Bay;
  bay.TryRelease(0, 'sarh', 0);
  bay.Update(4);
  const copy = bay.copy();
  const deadline = bay.Tubes[0].readyAt;
  bay.Select(0, 'cmd');
  bay.Select(0, 'cmd');
  expect(bay.Stores.sarh).toBe(2);
  bay.powered = false;
  bay.Update(5);
  expect(bay.Tubes[0].loaded).toBeNull();
  expect(bay.TryRelease(1, bay.Tubes[1].loaded!, 5)).toBeNull();
  bay.powered = true;
  bay.Update(6);
  expect(bay.Tubes[0]).toEqual({ load: 'cmd', loaded: 'cmd', readyAt: deadline + 2 });
  expect(bay.Aboard('cmd')).toBe(2);
  expect(copy.TryRelease(0, 'sarh', deadline)).toBe('sarh');
  expect(copy.Total).toBe(5);
  expect(bay.Total).toBe(6);
});

test('a small issue fills only the available items and an invalid issue cannot corrupt inventory', () => {
  const bay = commission().Bay;
  bay.Issue({ cmd: 1 });
  expect(bay.Tubes.map(t => t.loaded)).toEqual(['cmd', null, null, null]);
  expect(bay.Aboard('cmd')).toBe(1);
  expect(() => bay.Issue({ arm: -1 })).toThrow();
  expect(() => bay.Issue({ cmd: 0.5 })).toThrow();
  expect(bay.Total).toBe(1);
  bay.Issue({});
  bay.Update(20);
  expect(bay.Total).toBe(0);
  expect(bay.Tubes.every(t => t.loaded === null)).toBe(true);
});

test('gradual delivery credits one item at a time to the largest deficit without touching occupied tubes', () => {
  const ship = commission();
  const { Bay: bay } = ship;
  bay.Issue({ sarh: 1, arm: 1, cmd: 1 });
  const tubes = bay.Tubes;
  const interval = SECTOR_TUNING.resupply.torpedo_s;
  const clocks = { torpedoClock_s: interval - 2, chaffClock_s: 0 };
  const tick = () => Dock.SupplySecond(ship, clocks, SECTOR_TUNING.resupply);
  tick();
  expect(bay.Total).toBe(3);
  tick();
  expect(bay.Stores).toEqual({ sarh: 1, dual: 0, arm: 0, cmd: 0 });
  for (let i = 0; i < 6 * interval; i++) tick();
  expect(bay.Total).toBe(7);
  expect(bay.Tubes).toBe(tubes);
  for (const type of TORPEDO_TYPES) expect(bay.Aboard(type)).toBe(ship.blueprint.loadout[type] ?? 0);
});

test('a versioned store restores the combined family in the magazine, loaders and tubes exactly once', () => {
  const bay = commission().Bay;
  bay.TryRelease(0, 'sarh', 0);
  bay.Update(1);
  const state = structuredClone(bay.Snapshot());
  const old = { ...state, format: eRoundFormat.Combined };
  const restored = commission().Bay;
  restored.RestoreStock(old);
  expect(restored.Aboard('dual')).toBe(3);
  expect(restored.Aboard('sarh')).toBe(0);
  expect(restored.Tubes.map(tube => tube.load)).toEqual(['dual', 'arm', 'cmd', 'dual']);
  expect(restored.Tubes[0]).toMatchObject({ loaded: 'dual', readyAt: state.tubes[0].readyAt });
  const current = restored.Snapshot();
  expect(() => restored.RestoreStock({ ...old, format: undefined })).toThrow(/ambiguous/i);
  expect(restored.Snapshot()).toEqual(current);
  restored.RestoreStock(JSON.parse(JSON.stringify(current)));
  expect(restored.Snapshot()).toEqual(current);
  expect(bay.Aboard('dual')).toBe(0);
});
