import { ContactQueries } from '../../../src/sim/sensors/picture/ContactQueries';
import { prepareContact } from '../../fixtures/sensors';
import { describe, expect, test } from 'vitest';
import { selectedRadarTrack } from '../../../src/game/contactSelection';
import { TICKS_PER_SECOND } from '../../../src/sim/clock';
import { eFireControlMode, eRangeSensor, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, fireControlMode, fireControlTrack, lockedTrack, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';

function contact(offset: number, speed: number, bias = 0, shownOffset = offset) {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  ship.helm.s.pos = { x: 0, y: 0 };
  const range = ship.units.avionics.fireControl.spec.range_km;
  const position = range + offset;
  prepareContact(ship, { kind: eRangeSensor.Radar, objectId: 2,
    pos: { x: position, y: 0 }, radial: speed, errRadial: 0.01, amplitude: 20, perRcs: 10,
    bearing: 0, range: position, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
  }, 0);
  const track = ship.sensors.contacts.Records[0];
  Object.assign(track, { status: eTrackStatus.Coasting, pos: { x: position + bias, y: 0 },
    vel: { x: speed, y: 0 }, lastRange: 0,
    shown: { pos: { x: range + shownOffset, y: 0 }, at: 180 } });
  applyOrder(ship, { kind: 'fireControl', on: true });
  return { ship, track, range };
}

describe('fire-control eligibility uses the current track estimate', () => {
  test('omitted time uses the ship clock for standalone orders, predicates and view', () => {
    const { ship, track } = contact(-100, 2);
    ship.helm.timeTicks = 180 * TICKS_PER_SECOND;
    ship.sensors.radar.lock = track.number;
    expect(fireControlTrack(ship, track.number)).toBeUndefined();
    expect(lockedTrack(ship, track.number)).toBeUndefined();
    expect(fireControlMode(ship)).toBe(eFireControlMode.Standby);
    expect(selectedRadarTrack(shipView(ship), { kind: 'track', number: track.number })).toBeNull();
    applyOrder(ship, { kind: 'lock', track: track.number });
    expect(ship.sensors.radar.lock).toBeNull();
  });

  test.each([
    { name: 'opening beyond range', offset: -100, speed: 2, accepted: false },
    { name: 'closing into range', offset: 100, speed: -2, accepted: true },
  ])('$name agrees for UI, order, held lock and RF mode at the same time', ({ offset, speed, accepted }) => {
    const { ship, track } = contact(offset, speed);
    const time = 180;
    const selected = { kind: 'track', number: track.number } as const;
    const expected = accepted ? track.number : null;
    expect(fireControlTrack(ship, track.number, time)?.number ?? null).toBe(expected);
    expect(selectedRadarTrack(shipView(ship, null, time), selected)).toBe(expected);
    applyOrder(ship, { kind: 'lock', track: track.number }, time);
    expect(ship.sensors.radar.lock).toBe(expected);
    // The order steers the beam. It cannot confirm three dwells on its own.
    expect(lockedTrack(ship, track.number, time)).toBeUndefined();
    expect(fireControlMode(ship, [], time)).toBe(accepted ? eFireControlMode.Track : eFireControlMode.Standby);
  });

  test.each([
    { bias: 300, shownOffset: -500, accepted: false },
    { bias: -300, shownOffset: 500, accepted: true },
  ])('preserves initial bias $bias km but ignores display smoothing', ({ bias, shownOffset, accepted }) => {
    const { ship, track, range } = contact(0, 0, bias, shownOffset);
    const time = 180;
    const view = shipView(ship, null, time);
    expect(ContactQueries.Position(track, time)?.x).toBe(range + bias);
    expect(view.tracks[0].pos?.x).toBe(range + bias);
    expect(view.tracks[0].pos?.x).not.toBe(range + shownOffset);
    expect(selectedRadarTrack(view, { kind: 'track', number: track.number })).toBe(accepted ? track.number : null);
    expect(fireControlTrack(ship, track.number, time)?.number ?? null).toBe(accepted ? track.number : null);
    expect(track.pos).toEqual({ x: range + bias, y: 0 });
  });
});
