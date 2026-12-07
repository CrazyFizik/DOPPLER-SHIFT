import { fixture } from '../fixtures/hunter';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';



test('a silent patrol flies burn, coast, burn to each waypoint, then on to the next', () => {
  const { ship, patrol } = fixture();
  const encounter = createEncounter(1, [ship]);
  const visited: number[] = [];
  let burning = 0;
  let coasting = 0;
  const steps = 7_200 / SIM_DT;
  for (let i = 0; i < steps; ++i) {
    stepEncounter(encounter, SIM_DT);
    const at = patrol.findIndex((p) => Math.hypot(ship.helm.s.pos.x - p.x, ship.helm.s.pos.y - p.y) < 20);
    if (at >= 0 && visited[visited.length - 1] !== at) visited.push(at);
    if (ship.helm.thrust > 0.01) burning++;
    if (ship.helm.orderKind === 'coast') coasting++;
  }
  // It stands on each waypoint in turn.
  expect(visited.slice(0, 3)).toEqual([0, 1, 2]);
  // A coasting ship is dark to infrared: the drive is off most of the time.
  expect(coasting / steps).toBeGreaterThan(0.4);
  expect(burning / steps).toBeLessThan(0.5);
  expect(ship.sensors.radar.on).toBe(false);
});
