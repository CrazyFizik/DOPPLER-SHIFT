import { expect, test } from 'vitest';
import { shipView } from '../../src/sim/ship/view';
import { SIM_DT } from '../../src/sim/clock';
import { duel } from '../fixtures/sensors';
import { eObjectKind } from '../../src/sim/sensors/enums';



test('each CHAFF kit releases one reflector and one flare; an empty dispenser releases nothing', () => {
  const { encounter, player, step, order } = duel();
  const kits = player.blueprint.ew.decoyKits;
  expect(shipView(player).ew.chaff).toBe(kits);
  for (let i = 0; i < kits + 1; i++) order({ kind: 'chaff' });
  step(SIM_DT);
  expect(shipView(player).ew.chaff).toBe(0);
  const objects = encounter.environment.objects;
  expect(objects.filter(object => object.kind === eObjectKind.Chaff)).toHaveLength(kits);
  expect(objects.filter(object => object.kind === eObjectKind.Flare)).toHaveLength(kits);
  expect(new Set(objects.map(object => object.id)).size).toBe(2 * kits);
  step(SIM_DT);
  expect(encounter.environment.objects).toHaveLength(2 * kits);
});
