import { expect, test } from 'vitest';
import { RollingTrack } from '../src/sim/rollingTrack';
import { vec } from '../src/sim/vec';

// A coasting ship with a different displacement on every tick makes time offsets visible.
const makeShip = () => ({ tick: 0, pos: vec(0, 0), speed: 2 });
type Ship = ReturnType<typeof makeShip>;
function step(ship: Ship): void {
  ship.tick++;
  ship.pos = vec(ship.pos.x + ship.speed, ship.pos.y);
}
const coast = {
  clone: (ship: Ship) => ({ ...ship, pos: { ...ship.pos } }),
  position: (ship: Ship) => ship.pos,
  step,
  stopped: (ship: Ship) => ship.speed === 0,
};

test('publishes a whole forecast, then moves its tip every tick even between plot samples', () => {
  const ship = makeShip();
  const track = new RollingTrack(coast, 15);
  expect(track.update(ship, 0, 32, 16).map(p => p.tick)).toEqual([0]);
  expect(track.update(ship, 0, 32, 16).map(p => p.tick)).toEqual([0, 15, 30, 32]);
  for (let i = 0; i < 65; i++) {
    step(ship);
    const frame = track.update(ship, 0, 32, 1);
    expect(frame[0]).toEqual({ tick: ship.tick, pos: ship.pos });
    expect(frame.at(-1)).toEqual({ tick: ship.tick + 32, pos: vec(2 * (ship.tick + 32), 0) });
    expect(frame.slice(1, -1).every(p => p.tick % 15 === 0)).toBe(true);
  }
});

test('a replacement order removes all old samples even before the real clock advances', () => {
  const ship = makeShip();
  const track = new RollingTrack(coast, 15);
  track.update(ship, 0, 32);
  ship.speed = -1;
  expect(track.update(ship, 1, 32, 1)).toEqual([{ tick: 0, pos: vec(0, 0) }]);
  expect(track.update(ship, 1, 32).at(-1)).toEqual({ tick: 32, pos: vec(-32, 0) });
});
