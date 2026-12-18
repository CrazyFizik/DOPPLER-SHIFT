import { expect, test } from 'vitest';
import { duel } from '../fixtures/sensors';



test('the same seed gives the same tracks', () => {
  const runs = [duel(), duel()];
  for (const run of runs) {
    run.order({ kind: 'radar', on: true });
    run.step(30);
  }
  expect(runs[0].player.sensors.contacts.Records).toEqual(runs[1].player.sensors.contacts.Records);
});
