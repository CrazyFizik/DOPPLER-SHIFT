import { expect, test } from 'vitest';
import { inspectableTrack, pickContact, visibleSelection } from '../../src/game/contactSelection';
import { eBearingSensor, eRangeSensor, eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { createTracker, updateTracker } from '../../src/sim/sensors/tracker';
import { eSide } from '../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../src/sim/ship/view';

const own = { x: 0, y: 0 };
const bearing = { kind: eBearingSensor.Ir, objectId: 7, emitter: 'plume' as const,
  bearing: 0, err: 0.001, radial: 0, origin: own };
function shipWithBearing() {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  ship.helm.s.pos = { ...own };
  for (let time = 0; time <= 5; time++) updateTracker(ship.sensors.tracker, [], [bearing], time, own);
  return ship;
}

test.each([
  { pos: { x: 500, y: 0 }, mode: eTrackMode.Lost, click: { x: 500, y: 0 } },
  { pos: null, mode: eTrackMode.Lost, click: { x: 500, y: 0 } },
  { pos: { x: 1_000, y: 0 }, mode: eTrackMode.Passive, click: { x: 500, y: 0 } },
])('LOST memory stays inspectable but its absent point or bearing cannot be picked: $mode, $pos', ({ pos, mode, click }) => {
  const track: TrackView = { number: 2, status: eTrackStatus.Lost, pos, mode, vel: own, radial: 0,
    sources: [eTrackSource.Infrared], errAlong: 1, errCross: 0.001, bearing: 0, origin: own,
    age: 60, uncertainty: 1, mature: false };
  const view = { ...shipView(shipWithBearing(), null, 60), tracks: [track], torpedoes: [] };
  expect(inspectableTrack(track)).toBe(true);
  expect(visibleSelection(view, { kind: 'track', number: 2 })).toEqual({ kind: 'track', number: 2 });
  expect(pickContact(view, click, 14)).toBeNull();
});

test('ordinary selection follows a later ranged contact into the older bearing after a batch of ticks', () => {
  const ship = shipWithBearing();
  const tracker = ship.sensors.tracker;
  const older = tracker.tracks[0];
  const separate = createTracker();
  updateTracker(separate, [{ kind: eRangeSensor.Radar, objectId: 7, pos: { x: 1_000, y: 0 }, radial: 0,
    errRadial: 0.01, amplitude: 1010, perRcs: 1000, bearing: 0, range: 1_000,
    errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 5, refinement: 1,
  }], [], 10, own);
  const ranged = separate.tracks[0];
  ranged.status = eTrackStatus.Confirmed;
  ranged.number = 2;
  tracker.addTrack(ranged);
  const selected = visibleSelection(shipView(ship, null, 10), { kind: 'track', number: ranged.number });
  expect(selected).not.toBeNull();
  for (let time = 11; time <= 70; time++) updateTracker(tracker, [], [bearing], time, own);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].number).toBe(older.number);
  expect(tracker.reserved.size).toBe(0);
  expect(visibleSelection(shipView(ship, null, 70), selected)).toMatchObject({ kind: 'track', number: older.number });
});

test.each(['retain', 'clearMemory'] as const)('selection does not jump to a recycled number after %s in the same frame', method => {
  const ship = shipWithBearing();
  const tracker = ship.sensors.tracker;
  const old = tracker.tracks[0];
  const selected = visibleSelection(shipView(ship, null, 5), { kind: 'track', number: old.number });
  if (method === 'retain') tracker.retainTracks(() => false);
  else {
    old.pos = { x: 500, y: 0 };
    old.status = eTrackStatus.Coasting;
    applyOrder(ship, { kind: 'clearMemory' });
  }
  for (let time = 6; time <= 10; time++) updateTracker(tracker, [], [{ ...bearing, objectId: 8, bearing: 1 }], time, own);
  tracker.renumber(tracker.tracks[0], old.number);
  expect(tracker.tracks[0].number).toBe(old.number);
  expect(visibleSelection(shipView(ship, null, 10), selected)).toBeNull();
});
