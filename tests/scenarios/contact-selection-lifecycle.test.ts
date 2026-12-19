import { fix, frame, line, OWN, point } from '../sensors/contacts/sample-looks';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { describe, expect, test } from 'vitest';
import { inspectableTrack, pickContact, salvoOrder, tubeOrder, visibleSelection } from '../../src/game/contactSelection';
import { TICKS_PER_SECOND } from '../../src/sim/clock';
import { eBearingSensor, eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { eSide } from '../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { navContactDetails } from '../../src/ui/navContactCard';
import { wpnContactDetails } from '../../src/ui/wpnContactCard';
import { equipmentReadings } from '../../src/ui/equipmentReadings';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';

const own = { x: 0, y: 0 };
const bearing = { kind: eBearingSensor.Ir, emitter: 'plume' as const };
function shipWithBearing() {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  ship.helm.s.pos = { ...own };
  stepEncounter(createEncounter(1, [ship]), 1);
  for (let time = 0; time <= 5; time++) {
    const log = frame(time);
    line(log, 7, 0, 0.001, bearing);
    ship.sensors.contacts.Integrate(log.Looks, time, OWN, () => point(1_000));
  }
  expect(ship.sensors.contacts.Records).toHaveLength(1);
  return ship;
}

test.each([
  { pos: { x: 500, y: 0 }, mode: eTrackMode.Lost, click: { x: 500, y: 0 } },
  { pos: null, mode: eTrackMode.Lost, click: { x: 500, y: 0 } },
  { pos: { x: 1_000, y: 0 }, mode: eTrackMode.Passive, click: { x: 500, y: 0 } },
])('LOST memory stays inspectable but its absent point or bearing cannot be picked: $mode, $pos', ({ pos, mode, click }) => {
  const track: TrackView = { number: 2, status: eTrackStatus.Lost, pos, mode, vel: own, radial: 0,
    sources: [eTrackSource.Infrared], errAlong: 1, errCross: 0.001, bearing: 0, origin: own,
    age: 60, lostAge: 1, hasBearingHistory: pos !== null, uncertainty: 1, mature: false };
  const view = { ...shipView(shipWithBearing(), null, 60), tracks: [track], torpedoes: [] };
  expect(inspectableTrack(track)).toBe(true);
  expect(visibleSelection(view, { kind: 'track', number: 2 })).toEqual({ kind: 'track', number: 2 });
  expect(pickContact(view, click, 14)).toBeNull();
});

describe('contact picture', () =>
{
  test('NAV and WPN date the same history from loss even when the last observation is much older', () => {
    const ship = shipWithBearing();
    const lost = 6 + SENSOR_TUNING.tracker.bearingLost_s;
    const picture = ship.sensors.contacts;
    picture.Integrate([], lost, point(200, 100), () => undefined);
    const { number, reference, lostAt } = picture.Records[0];
    expect(lostAt).toBe(lost);
    for (const [age, display] of [[0, 'LOST 00:00'], [420, 'LOST 07:00'], [3360, 'LOST 56:00']] as const) {
      picture.Integrate([], lost + age, point(300, age), () => undefined);
      const view = shipView(ship, null, lost + age);
      view.own.pos = { x: 300, y: 100 };
      const selected = { kind: 'track', number, reference } as const;
      expect(view.tracks[0]).toMatchObject({ recordAge: lost + age, lostAge: age, age: lost + age - 5, origin: own });
      for (const card of [navContactDetails(view, selected), wpnContactDetails(view, selected)]) {
        expect(card!.fields.find(row => row.label === 'LCD')?.value).toBe(display);
      }
      const pick = pickContact(view, { x: 500, y: 0 }, 14);
      expect(visibleSelection(view, pick)).toEqual(age < SENSOR_TUNING.tracker.bearingLost_s ? selected : null);
      expect(pickContact(view, { x: -500, y: 0 }, 14)).toBeNull();
      expect(pickContact(view, { x: 500, y: 100 }, 14)).toBeNull();
      const live = { ...view.tracks[0], number: 80, reference: 80, status: eTrackStatus.Confirmed, mode: eTrackMode.Bearing,
        origin: own, bearing: 0, errCross: 0.01, hasBearingHistory: false };
      const both = { ...view, own: { ...view.own, pos: own }, tracks: [view.tracks[0], live] };
      const click = { x: 500, y: 0 };
      const first = pickContact(both, click, 14);
      expect(first?.number).toBe(80);
      expect(pickContact(both, click, 14, first)?.number).toBe(pick ? number : 80);
    }
  });

  test('the same record keeps its birthday through a gap and a return', () => {
    const ship = shipWithBearing();
    const picture = ship.sensors.contacts;
    const { reference, number } = picture.Records[0];
    const lost = 6 + SENSOR_TUNING.tracker.bearingLost_s;
    picture.Integrate([], lost, OWN, () => undefined);
    const before = shipView(ship, null, lost).tracks[0];
    expect(before).toMatchObject({ recordAge: lost, lostAge: 0, age: lost - 5 });
    for (let time = lost + 1; time <= lost + 5; time++) {
      const log = frame(time);
      line(log, 7, 0, 0.001, bearing);
      picture.Integrate(log.Looks, time, OWN, () => point(1_000));
    }
    const now = shipView(ship, null, lost + 5).tracks[0];
    expect(now).toMatchObject({ reference, number, recordAge: lost + 5, age: 0, status: eTrackStatus.Confirmed });
    expect(now.lostAge).toBeUndefined();
    expect(before.recordAge).toBe(lost);
  });

  test('three range visits confirm the position without replacing the selected bearing', () => {
    const ship = shipWithBearing();
    const picture = ship.sensors.contacts;
    const { number, reference } = picture.Records[0];
    const selected = visibleSelection(shipView(ship, null, 5), { kind: 'track', number });
    expect(selected).toEqual({ kind: 'track', number, reference });
    for (let t = 8; t <= 10; t++) {
      const log = frame(t);
      fix(log, 7, point(1_000), { accuracy_km: 5 });
      picture.Integrate(log.Looks, t, OWN, () => point(1_000));
      expect(visibleSelection(shipView(ship, null, t), selected)).toEqual(selected);
      if (t < 10) expect(picture.Records[0].pos).toBeNull();
    }
    expect(picture.Records).toHaveLength(1);
    expect(picture.Records[0].pos).not.toBeNull();
    expect(visibleSelection(shipView(ship, null, 10), selected)).toEqual(selected);
  });

  test.each([
    { selection: 'member', direct: false }, { selection: 'group', direct: false },
    { selection: 'member', direct: true }, { selection: 'group', direct: true },
  ])('a selected member returns after a shared position while a group click cannot choose a member ($selection, direct $direct)', ({ selection, direct }) => {
    const ship = shipWithBearing();
    const picture = ship.sensors.contacts;
    const older = picture.Records[0];
    const primary = point(1_000);
    const other = point(0, 1_000);
    for (let t = 8; t <= 10; t++) {
      const first = frame(t);
      fix(first, 7, primary);
      fix(first, 8, other, { snr: 500 });
      picture.Integrate(first.Looks, t, OWN, id => id === 7 ? primary : other);
    }
    expect(picture.Records).toHaveLength(2);
    const absorbed = picture.Records[1];
    const selected = visibleSelection(shipView(ship, null, 10), { kind: 'track', number: absorbed.number });
    expect(selected?.reference).toBe(absorbed.reference);
    for (let time = 11; time <= 70; time++) {
      const log = frame(time);
      fix(log, 7, primary);
      fix(log, 8, primary, { snr: 500 });
      picture.Integrate(log.Looks, time, OWN, () => primary);
    }
    expect(picture.Records).toHaveLength(1);
    expect(picture.Records[0].number).toBe(older.number);
    const shared = shipView(ship, null, 70);
    // The one visible row borrows a number. Both individual histories still occupy CMS slots.
    const used = () => Object.fromEntries(equipmentReadings(ship.units.avionics.cms, ship, shipView(ship))).USED;
    expect(used()).toBe(2);
    const group = visibleSelection(shared, { kind: 'track', number: older.number });
    expect(group?.reference).not.toBe(older.reference);
    expect(group?.reference).not.toBe(absorbed.reference);
    const held = visibleSelection(shared, selected);
    expect(held).toEqual({ kind: 'track', number: older.number, reference: absorbed.reference });
    // Queue a bridge action on the borrowed number and let the picture split before execution.
    const original = { kind: 'track', number: older.number, reference: older.reference } as const;
    const target = selection === 'group' ? group : original;
    const order = direct ? tubeOrder(shared, target, 1) : salvoOrder(shared, target);
    expect(order).not.toBeNull();
    expect(order?.reference).toBe(target?.reference);
    applyOrder(ship, order!, 70);
    if (direct) expect(ship.weapons.launches).toHaveLength(1);
    else expect(ship.weapons.salvo).not.toBeNull();
    const frozen = absorbed.lastUpdate;
    for (let time = 71; time <= 110; time++) {
      const log = frame(time);
      fix(log, 7, primary);
      fix(log, 8, other, { snr: 500 });
      picture.Integrate(log.Looks, time, OWN, id => id === 7 ? primary : other);
    }
    const split = shipView(ship, null, 110);
    expect(picture.Records.map(row => row.number)).toEqual([older.number, absorbed.number]);
    expect(picture.RecordByKey(8)).toBe(absorbed);
    expect(absorbed.lastUpdate).toBeGreaterThan(frozen);
    expect(visibleSelection(split, held)).toEqual(selected);
    expect(visibleSelection(split, group)).toBeNull();
    expect(used()).toBe(2);
    const encounter = createEncounter(1, [ship]);
    encounter.timeTicks = 110 * TICKS_PER_SECOND;
    stepEncounter(encounter, 1);
    expect(ship.weapons.totalLaunches).toBe(selection === 'member' ? 1 : 0);
    expect(ship.weapons.salvo).toBeNull();
    picture.Retain(() => false);
    expect(used()).toBe(0);
  });

  test.each(['retain', 'clearMemory'] as const)('selection and number both retire after %s in the same frame', method => {
    const ship = shipWithBearing();
    const picture = ship.sensors.contacts;
    const old = picture.Records[0];
    const selected = visibleSelection(shipView(ship, null, 5), { kind: 'track', number: old.number });
    expect(selected?.reference).toBe(old.reference);
    if (method === 'retain') picture.Retain(() => false);
    else {
      // Let the ranged estimate settle and coast before clearing its memory.
      for (let time = 6; time <= 1_210; time++) {
        const log = frame(time);
        const state = point(1_000, 0.3 * time, 0, 0.3);
        if (time <= 1_200) fix(log, 7, state);
        picture.Integrate(log.Looks, time, OWN, () => state);
      }
      expect(old.pos).not.toBeNull();
      expect(old.status).toBe(eTrackStatus.Coasting);
      applyOrder(ship, { kind: 'clearMemory' });
    }
    expect(picture.Records).toHaveLength(0);
    const start = method === 'retain' ? 6 : 1_211;
    for (let time = start; time <= start + 4; time++) {
      const log = frame(time);
      line(log, 8, 1, 0.001, bearing);
      picture.Integrate(log.Looks, time, OWN, () => point(1_000 * Math.cos(1), 1_000 * Math.sin(1)));
    }
    expect(picture.Records[0].number).toBe(old.number + 1);
    expect(picture.RecordByNumber(old.number)).toBeUndefined();
    expect(picture.Records[0].reference).not.toBe(old.reference);
    expect(shipView(ship, null, start + 4).tracks[0]).toMatchObject({ recordAge: 4, age: 0 });
    expect(visibleSelection(shipView(ship, null, start + 4), selected)).toBeNull();
  });
});
