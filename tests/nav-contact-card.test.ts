import { expect, test } from 'vitest';

import { navContactDetails } from '../src/ui/navContactCard';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { eFleetClass, eRank, eShipTypeCode, eStandardIdentity, eSide } from '../src/sim/ship/enums';
import { eCategory, eTrackMode, eTrackSource, eTrackStatus, eBroadcastRole } from '../src/sim/sensors/enums';

const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
const view = shipView(ship);
const track: TrackView = {
  number: 12, status: eTrackStatus.Confirmed, pos: { x: 30, y: 40 }, vel: { x: 1, y: 0 },
  radial: -0.12, sources: [eTrackSource.Radar, eTrackSource.Infrared], errAlong: 1, errCross: 1, bearing: 0,
  origin: { x: 0, y: 0 }, age: 3, uncertainty: 1, mature: true,
};
const selected = { kind: 'track', number: 12 } as const;
const iff = { side: eSide.Red, prefix: eShipTypeCode.FF, pennant: 'F72', name: 'East <Reach> & Co.', fleetClass: eFleetClass.Frigate } as const;
const details = (entry: TrackView) => navContactDetails({ ...view, tracks: [entry] }, selected)!;
const values = (entry: TrackView) => Object.fromEntries(details(entry).fields.map(field => [field.label, field.value]));

test('NAV shows name, class, position, motion, last contact and source lamps, one fact per row', () => {
  expect(details({ ...track, iff }).id).toBe('◇ T12');
  expect(values({ ...track, iff })).toMatchObject({
    NAME: 'F72 East <Reach> & Co.', CLS: 'Frigate', BRG: '037°', RNG: '50 km', RV: '−0.12 km/s', CRS: '090°', SPD: '1.00 km/s',
    LCD: 'TRK',
  });
  expect(details({ ...track, iff }).fields.map(field => field.label)).toEqual(['NAME', 'CLS', 'ID', 'BRG', 'RNG', 'RV', 'CRS', 'SPD', 'LCD', 'SRC']);
  // Sources are a fixed row of lamps: R and I feed this track, P and E do not.
  expect(details({ ...track, iff }).fields.find(field => field.label === 'SRC')!.lamps).toEqual([
    { letter: 'R', on: true }, { letter: 'P', on: false }, { letter: 'E', on: false }, { letter: 'I', on: true },
  ]);
  // A previous reply is marked as such; a coasting contact shows how long ago it was last heard.
  expect(values({ ...track, iff: null, lastIff: iff })).toMatchObject({ NAME: 'F72 East <Reach> & Co.', CLS: 'Frigate' });
  expect(details({ ...track, iff: null, lastIff: iff }).fields[0].stale).toBe(true);
  expect(details({ ...track, iff }).fields[0].stale).toBe(false);
  // LCD names what holds the contact; PSV counts from the last range, DR from the last contact.
  expect(values({ ...track, mode: eTrackMode.Acquiring })).toMatchObject({ LCD: 'ACQ' });
  expect(values({ ...track, mode: eTrackMode.Tracking })).toMatchObject({ LCD: 'TRK' });
  expect(values({ ...track, mode: eTrackMode.Passive, age: 2, sinceRange: 600 })).toMatchObject({ LCD: 'PSV 10:00' });
  expect(values({ ...track, mode: eTrackMode.DeadReckoning, status: eTrackStatus.Coasting, age: 95 })).toMatchObject({ LCD: 'DR 01:35' });
});

test('without a reply the card shows the classifier ladder: "?" until firm, the hull by its fingerprint, the evidence', () => {
  const ladder = { ...track, category: eCategory.Vessel, categorySure: true, classGuess: 'Corvette', classSure: false, rankGuess: eRank.III, rankSure: true,
    identity: eStandardIdentity.Suspect, clues: ['RCS 0.91 · 40 looks', 'RADAR 1.00 kHz · 25.0 µs → patrol set'] };
  expect(values(ladder)).toMatchObject({ NAME: 'Unknown', CLS: 'Corvette? · III', ID: 'SUSPECT' });
  expect(values({ ...track, category: eCategory.Vessel, categorySure: false, identity: eStandardIdentity.Unknown })).toMatchObject({ CLS: 'VESSEL?', ID: 'UNKNOWN' });
  const named = { ...ladder, classSure: true, hull: iff, hullSure: false, identity: eStandardIdentity.Hostile };
  expect(values(named)).toMatchObject({ NAME: 'F72 East <Reach> & Co.?', CLS: 'Corvette · III', ID: 'HOSTILE' });
  expect(details(named).fields[0].stale).toBe(false);
  // The evidence lines close the card, one per feature the classifier weighed.
  expect(details(ladder).fields.filter((field) => field.label === '·').map((field) => field.value)).toEqual(ladder.clues);
});

test('a passive IR bearing and a side declaration do not supply a hull class, name, range or radial speed', () => {
  const fields = values({ ...track, pos: null, sources: [eTrackSource.Infrared], declaredSide: eSide.Red, broadcastRole: eBroadcastRole.Ship });
  expect(fields).toMatchObject({ NAME: 'Unknown', CLS: 'Unknown', BRG: '090°', RNG: '—' });
  expect(fields).not.toHaveProperty('RV');
  expect(fields).not.toHaveProperty('CRS');
  expect(fields).not.toHaveProperty('SPD');
  expect(values({ ...track, iff: null })).toMatchObject({ NAME: 'No reply' });
});
