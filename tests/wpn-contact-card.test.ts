import { expect, test } from 'vitest';

import { wpnContactDetails } from '../src/ui/wpnContactCard';
import { navContactDetails } from '../src/ui/navContactCard';
import { contactRows } from '../src/ui/hud';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { eFleetClass, eRank, eShipTypeCode, eStandardIdentity, eSide } from '../src/sim/ship/enums';
import { eCategory, eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';

const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
const view = shipView(ship);
// Closing head-on from the north-east: a closest point of approach ahead.
const track: TrackView = {
  number: 12, status: eTrackStatus.Confirmed, pos: { x: 300, y: 400 }, vel: { x: -1, y: -1.2 },
  radial: -0.12, sources: [eTrackSource.Radar, eTrackSource.Infrared], errAlong: 1, errCross: 1, bearing: 0,
  origin: { x: 0, y: 0 }, age: 3, uncertainty: 12.4, mature: true, mode: eTrackMode.Tracking,
};
const selected = { kind: 'track', number: 12 } as const;
const iff = { side: eSide.Red, prefix: eShipTypeCode.FF, pennant: 'F72', name: 'Vigilant', fleetClass: eFleetClass.Frigate, rank: eRank.III } as const;
const card = (entry: TrackView) => wpnContactDetails({ ...view, tracks: [entry] }, selected)!;
const values = (entry: TrackView) => Object.fromEntries(card(entry).fields.map((field) => [field.label, field.value]));

test('WPN adds the firing solution to the NAV box: error and closest approach, one fact per row', () => {
  expect(card({ ...track, iff }).id).toBe('◇ T12');
  expect(card({ ...track, iff }).fields.map((field) => field.label))
    .toEqual(['NAME', 'CLS', 'ID', 'BRG', 'RNG', 'ERR', 'RV', 'CRS', 'SPD', 'CPA', 'TCPA', 'LCD', 'SRC']);
  expect(values({ ...track, iff })).toMatchObject({
    NAME: 'F72 VIGILANT', CLS: 'FF III', BRG: '037°', RNG: '500 km', ERR: '±12 km', RV: '−0.12 km/s', LCD: 'TRK',
  });
  // An opening contact has no closest approach ahead.
  expect(values({ ...track, vel: { x: 1, y: 1 } })).toMatchObject({ CPA: '—', TCPA: '—' });
});

test('WPN values are upper case and class names are type codes, with no closing/opening words', () => {
  const ladder = { ...track, category: eCategory.Vessel, classGuess: 'Corvette', classSure: false, rankGuess: eRank.III, rankSure: true,
    identity: eStandardIdentity.AssumedFriend };
  expect(values(ladder)).toMatchObject({ NAME: '—', CLS: 'FS? III', ID: 'ASM FRIEND' });
  expect(values({ ...track, iff: null })).toMatchObject({ NAME: 'NO REPLY', ID: 'PENDING' });
  for (const field of card(ladder).fields) {
    expect(field.value.replace(/km(\/s)?/g, '')).toBe(field.value.replace(/km(\/s)?/g, '').toUpperCase());
    expect(field.value).not.toMatch(/CLOSING|OPENING/);
  }
});

test('the WPN and NAV cards are separate: WPN detail never leaks into the NAV box', () => {
  const nav = navContactDetails({ ...view, tracks: [{ ...track, iff }] }, selected)!.fields.map((field) => field.label);
  expect(nav).not.toContain('ERR');
  expect(nav).not.toContain('CPA');
});

test('the WPN contact list has five columns: number, bearing, range, radial velocity and identity', () => {
  const [row] = contactRows({ ...view, tracks: [{ ...track, iff }] }, 'weapon');
  expect(row.cells).toEqual(['T12 ', '037°', '500', '−0.12', '◇F72']);
});
