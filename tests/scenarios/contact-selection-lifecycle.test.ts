import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { fix, frame, line, OWN, point } from '../sensors/contacts/sample-looks';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { describe, expect, test } from 'vitest';
import { inspectableTrack, pickContact, tubeOrder, visibleSelection } from '../../src/game/contactSelection';
import { eBearingSensor, eObservationChannel, eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { eSide } from '../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { RoundReadout } from '../../src/sim/weapons/reports/RoundReadout';
import { Torpedo } from '../../src/sim/weapons/torpedo/Torpedo';
import { navContactDetails } from '../../src/ui/navContactCard';
import { wpnContactDetails } from '../../src/ui/wpnContactCard';
import { Irst } from '../../src/sim/sensors/units/Irst';

const own = { x: 0, y: 0 };
const bearing = { kind: eBearingSensor.Ir, emitter: 'plume' as const, snr: 100 };
const thermalSigma = Irst.BearingSigma_rad(bearing.snr);
function shipWithBearing() {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  ship.helm.s.pos = { ...own };
  stepEncounter(createEncounter(1, [ship]), 1);
  for (let time = 0; time <= 5; time++) {
    const log = frame(time);
    line(log, 7, 0, thermalSigma, bearing);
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
    const picture = ship.sensors.contacts;
    let lost = 5;
    while (picture.Records[0].status !== eTrackStatus.Lost) picture.Integrate([], ++lost, point(200, 100), () => undefined);
    const { number, reference, lostAt } = picture.Records[0];
    expect(lostAt).toBe(lost);
    for (const [age, display] of [[0, 'LOST 00:00'], [420, 'LOST 07:00']] as const) {
      picture.Integrate([], lost + age, point(300, age), () => undefined);
      const view = shipView(ship, null, lost + age);
      view.own.pos = { x: 300, y: 100 };
      const selected = { kind: 'track', number, reference } as const;
      expect(view.tracks[0]).toMatchObject({ recordAge: lost + age, lostAge: age, age: lost + age - 5, origin: own });
      for (const card of [navContactDetails(view, selected), wpnContactDetails(view, selected)]) {
        expect(card!.fields.find(row => row.label === 'LCD')?.value).toBe(display);
      }
      // The faded line keeps the direction in which it was drawn, up to two deviations off the source.
      const { bearing: drawn } = view.tracks[0];
      const on = { x: 500 * Math.cos(drawn), y: 500 * Math.sin(drawn) };
      const pick = pickContact(view, on, 14);
      expect(visibleSelection(view, pick)).toEqual(age < CmsTuning.BearingLost_s ? selected : null);
      expect(pickContact(view, { x: -500, y: 0 }, 14)).toBeNull();
      expect(pickContact(view, { x: on.x - 100 * Math.sin(drawn), y: on.y + 100 * Math.cos(drawn) }, 14)).toBeNull();
      const live = { ...view.tracks[0], number: 80, reference: 80, status: eTrackStatus.Confirmed, mode: eTrackMode.Bearing,
        origin: own, bearing: drawn, errCross: 0.01, hasBearingHistory: false, sources: [eTrackSource.Infrared] };
      const both = { ...view, own: { ...view.own, pos: own }, tracks: [view.tracks[0], live] };
      const click = on;
      const first = pickContact(both, click, 14);
      expect(first?.number).toBe(80);
      expect(pickContact(both, click, 14, first)?.number).toBe(pick ? number : 80);
    }
  });

  test('the same record keeps its birthday through a gap and a return', () => {
    const ship = shipWithBearing();
    const picture = ship.sensors.contacts;
    const { reference, number } = picture.Records[0];
    let lost = 5;
    while (picture.Records[0].status !== eTrackStatus.Lost) picture.Integrate([], ++lost, OWN, () => undefined);
    const before = shipView(ship, null, lost).tracks[0];
    expect(before).toMatchObject({ recordAge: lost, lostAge: 0, age: lost - 5 });
    for (let time = lost + 1; time <= lost + 5; time++) {
      const log = frame(time);
      line(log, 7, 0, thermalSigma, bearing);
      picture.Integrate(log.Looks, time, OWN, () => point(1_000));
    }
    const now = shipView(ship, null, lost + 5).tracks[0];
    expect(now).toMatchObject({ reference, number, recordAge: lost + 5, age: 0, status: eTrackStatus.Confirmed });
    expect(now.lostAge).toBeUndefined();
    expect(before.recordAge).toBe(lost);
  });

  test('a selected bearing can launch a searching ARM during a gap without borrowing a nearby passive point', () =>
  {
    const ship = shipWithBearing();
    ship.Bay.Issue({ arm: 1 });
    const picture = ship.sensors.contacts;
    const { number, reference } = picture.Records[0];
    const selection = { kind: 'track' as const, number, reference };
    const neighbour = point(8_000);
    for (let t = 6; t <= 17; ++t)
    {
      const log = frame(t);
      line(log, 8, 0, thermalSigma, bearing);
      if (t <= 8 || t >= 15) line(log, 7, 0, thermalSigma, bearing);
      else log.Miss(eObservationChannel.Infrared, 7, 0, 0);
      const reports = t === 6 ? [{ Source: 8, Report: { Time: t, Pos: neighbour.pos, Vel: neighbour.vel } }] : [];
      picture.Integrate(log.Looks, t, OWN, () => undefined, reports);
      const view = shipView(ship, null, t);
      expect(view.tracks.some(r => r.mode === eTrackMode.Passive)).toBe(true);
      expect(visibleSelection(view, selection)).toEqual(selection);
      expect(view.tracks.find(r => r.reference === reference)).toMatchObject({ number, mode: eTrackMode.Bearing, pos: null });
      const order = tubeOrder(view, selection, 0);
      if (t <= 14) expect(order).toMatchObject({ track: number, reference, tube: 0 });
      else expect(order).toBeNull();
      if (t === 14)
      {
        const row = view.tracks.find(r => r.reference === reference)!;
        expect(row.activeInfrared).toBe(false);
        ship.ApplyOrder(order!, t);
        const shots = ship.OperateWeapons(t);
        expect(shots).toMatchObject([{ type: 'arm', trackReference: reference,
          aim: { bearing: { Angle_rad: row.bearing } } }]);
        expect(shots[0]).not.toHaveProperty('rangedAt');
        ship.PublishTelemetry([RoundReadout.Capture(Torpedo.Launch(43, shots[0]))]);
        expect(row.status).toBe(eTrackStatus.Coasting);
        checkAssignment(shipView(ship, null, t), number, false);
      }
    }
  });

  function checkAssignment(view: ReturnType<typeof shipView>, number: number, lost: boolean)
  {
    const ownRound = { kind: 'ownTorpedo' as const, number: 1 };
    const target = 'T' + String(number).padStart(2, '0') + (lost ? ' LOST' : '');
    expect(navContactDetails(view, ownRound)?.fields.find(field => field.label === 'TARGET')?.value).toBe(target);
    const wpn = wpnContactDetails(view, ownRound)!;
    expect(wpn.fields.find(field => field.label === 'TGT')?.value).toBe(target);
    expect(wpn.fields.find(field => field.label === 'HEAD')?.value).toBe('SEARCH');
  }

  test('the faded line under the pointer launches ARM parallel to the last observation from the new origin', () =>
  {
    const ship = shipWithBearing();
    ship.Bay.Issue({ arm: 1 });
    const picture = ship.sensors.contacts;
    let time = 5;
    ship.helm.s.pos = { x: 300, y: 100 };
    while (picture.Records[0].status !== eTrackStatus.Lost) picture.Integrate([], ++time, point(300, 100), () => undefined);
    const view = shipView(ship, null, time);
    const row = view.tracks[0];
    expect(row).toMatchObject({ hasBearingHistory: true, origin: own, pos: null });
    const selected = pickContact(view, { x: 500 * Math.cos(row.bearing), y: 500 * Math.sin(row.bearing) }, 14);
    const order = tubeOrder(view, selected, 0);
    expect(order).toMatchObject({ track: row.number, reference: row.reference });
    ship.ApplyOrder(order!, time);
    const shots = ship.OperateWeapons(time);
    expect(shots).toMatchObject([{ type: 'arm', pos: { x: 300, y: 100 },
      aim: { bearing: { Angle_rad: row.bearing, Rate_rad_s: null } } }]);
    expect(shots[0]).not.toHaveProperty('rangedAt');
    ship.PublishTelemetry([RoundReadout.Capture(Torpedo.Launch(43, shots[0]))]);
    checkAssignment(shipView(ship, null, time), row.number, true);
  });

  test('two coasting lines keep the last visible reference until a fresh bearing separates them', () =>
  {
    const ship = shipWithBearing();
    const picture = ship.sensors.contacts;
    const { number, reference } = picture.Records[0];
    const selected = { kind: 'track' as const, number, reference };
    for (let t = 6; t <= 11; ++t)
    {
      const log = frame(t);
      log.Miss(eObservationChannel.Infrared, 7, 0, 0);
      if (t <= 8) line(log, 8, 0, thermalSigma, bearing);
      else log.Miss(eObservationChannel.Infrared, 8, 0, 0);
      picture.Integrate(log.Looks, t, OWN, () => undefined);
      if (t < 8) continue;
      const view = shipView(ship, null, t);
      expect(view.tracks).toHaveLength(1);
      expect(view.tracks[0].number).not.toBe(number);
      expect(visibleSelection(view, selected)).toEqual({ ...selected, number: view.tracks[0].number });
    }
    const log = frame(12);
    line(log, 7, Math.PI / 2, thermalSigma, bearing);
    picture.Integrate(log.Looks, 12, OWN, () => undefined);
    const view = shipView(ship, null, 12);
    expect(view.tracks).toHaveLength(2);
    expect(visibleSelection(view, selected)).toEqual(selected);
  });

  test('a numbered ray that expires under another line keeps its own LOST record', () =>
  {
    const ship = shipWithBearing();
    const picture = ship.sensors.contacts;
    const { number, reference } = picture.Records[0];
    const expiry = 5 + 1800; // Both the angle and rate errors have propagated beyond the cell.
    for (const t of [6, 7, 8, expiry])
    {
      const log = frame(t);
      log.Miss(eObservationChannel.Infrared, 7, 0, 0);
      line(log, 8, 0, thermalSigma, bearing);
      picture.Integrate(log.Looks, t, OWN, () => undefined);
      if (t === 8) expect(picture.BearingOwners.has(reference)).toBe(true);
    }
    expect(picture.RecordByNumber(number)).toMatchObject({ reference, mode: eTrackMode.Lost, quality: 0 });
    expect(picture.BearingOwners.has(reference)).toBe(false);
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

  test.each(['retain', 'clearMemory'] as const)('selection and number both retire after %s in the same frame', method => {
    const ship = shipWithBearing();
    const picture = ship.sensors.contacts;
    const old = picture.Records[0];
    const selected = visibleSelection(shipView(ship, null, 5), { kind: 'track', number: old.number });
    expect(selected?.reference).toBe(old.reference);
    if (method === 'retain') picture.Retain(() => false);
    else {
      // Let the ranged estimate settle and coast before clearing its memory.
      for (let time = 6; time <= 1_400; time++) {
        const log = frame(time);
        const state = point(1_000, 0.3 * time, 0, 0.3);
        if (time <= 1_340) fix(log, 7, state);
        picture.Integrate(log.Looks, time, OWN, () => state);
      }
      expect(old.pos).not.toBeNull();
      expect(old.status).toBe(eTrackStatus.Coasting);
      applyOrder(ship, { kind: 'clearMemory' });
    }
    expect(picture.Records).toHaveLength(0);
    const start = method === 'retain' ? 6 : 1_401;
    for (let time = start; time <= start + 4; time++) {
      const log = frame(time);
      line(log, 8, 1, thermalSigma, bearing);
      picture.Integrate(log.Looks, time, OWN, () => point(1_000 * Math.cos(1), 1_000 * Math.sin(1)));
    }
    expect(picture.Records[0].number).toBe(old.number + 1);
    expect(picture.RecordByNumber(old.number)).toBeUndefined();
    expect(picture.Records[0].reference).not.toBe(old.reference);
    expect(shipView(ship, null, start + 4).tracks[0]).toMatchObject({ recordAge: 4, age: 0 });
    expect(visibleSelection(shipView(ship, null, start + 4), selected)).toBeNull();
  });
});
