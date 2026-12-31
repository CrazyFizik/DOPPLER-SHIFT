import { expect, test } from 'vitest';

import { navContactDetails } from '../src/ui/navContactCard';
import { ContactRows } from '../src/ui/models/ContactRows';
import { eBridgeStation } from '../src/ui/enums';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { eShipType, eShipRank, eShipTypeCode, eSide } from '../src/sim/ship/enums';
import { eStandardIdentity, eCategory, eTrackMode, eTrackSource, eTrackStatus, eBroadcastRole } from '../src/sim/sensors/enums';

const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
const view = shipView(ship);
const track: TrackView = {
  number: 12, status: eTrackStatus.Confirmed, pos: { x: 30, y: 40 }, vel: { x: 1, y: 0 },
  radial: -0.12, radialSigma: 0.002, velocitySigma: 0.002, sources: [eTrackSource.Radar, eTrackSource.Infrared],
  errAlong: 1, errCross: 0.1, errAxis: Math.atan2(40, 30), bearing: 0,
  origin: { x: 0, y: 0 }, age: 3, uncertainty: 1, mature: true,
};
const selected = { kind: 'track', number: 12 } as const;
const iff = { side: eSide.Red, prefix: eShipTypeCode.FF, pennant: 'F72', name: 'East <Reach> & Co.', shipType: eShipType.Frigate } as const;
const details = (entry: TrackView) => navContactDetails({ ...view, tracks: [entry] }, selected)!;
const values = (entry: TrackView) => Object.fromEntries(details(entry).fields.map(field => [field.label, field.value]));

test('NAV shows name, type, class, position, motion, last contact and source lamps, one fact per row', () => {
  expect(details({ ...track, iff }).id).toBe('◇ T12');
  expect(values({ ...track, iff })).toMatchObject({
    NAME: 'F72 EAST <REACH> & CO.', TYP: 'FRIGATE', CLS: '—', IFF: 'ENEMY', BRG: '037°', RNG: '50 KM', RV: '−0.12 KM/S', CRS: '090°', SPD: '1.00 KM/S',
    LCD: 'TRK',
  });
  expect(details({ ...track, iff }).fields.map(field => field.label)).toEqual(['NAME', 'TYP', 'CLS', 'IFF', 'BRG', 'RNG', 'RV', 'CRS', 'SPD', 'LCD', 'CHN']);
  // Sources are a fixed row of lamps: R and I feed this track, P and E do not.
  expect(details({ ...track, iff }).fields.find(field => field.label === 'CHN')!.lamps).toEqual([
    { letter: 'R', on: true }, { letter: 'P', on: false }, { letter: 'E', on: false }, { letter: 'I', on: true },
  ]);
  // A previous reply is marked as such; a coasting contact shows how long ago it was last heard.
  expect(values({ ...track, iff: null, lastIff: iff })).toMatchObject({ NAME: 'F72* EAST <REACH> & CO.', TYP: 'FRIGATE', CLS: '—' });
  expect(details({ ...track, iff: null, lastIff: iff }).fields[0].stale).toBe(true);
  expect(details({ ...track, iff }).fields[0].stale).toBe(false);
  // LCD names what holds the contact; PSV counts from the last range, DR from the last contact.
  expect(values({ ...track, mode: eTrackMode.Acquiring })).toMatchObject({ LCD: 'ACQ' });
  expect(values({ ...track, mode: eTrackMode.Tracking })).toMatchObject({ LCD: 'TRK' });
  expect(values({ ...track, mode: eTrackMode.Passive, age: 2, sinceRange: 600 })).toMatchObject({ LCD: 'PSV 10:00' });
  expect(values({ ...track, mode: eTrackMode.DeadReckoning, status: eTrackStatus.Coasting, age: 95 })).toMatchObject({ LCD: 'DR 01:35' });
});

test('without a reply the card shows the classifier ladder: "?" until firm, the hull by its fingerprint', () => {
  const ladder = { ...track, category: eCategory.Vessel, categorySure: true, classGuess: 'Corvette', classSure: false, rankGuess: eShipRank.III, rankSure: true,
    designGuess: 'Burevestnik-class corvette', designSure: false,
    identity: eStandardIdentity.Suspect, clues: ['RCS 0.91 / 40 looks', 'RADAR 1.00 kHz / 25.0 µs → patrol set'] };
  expect(values(ladder)).toMatchObject({ NAME: '—', TYP: 'CORVETTE? III', CLS: 'BUREVESTNIK-CLASS?', IFF: 'ENEMY?' });
  expect(values({ ...track, category: eCategory.Vessel, categorySure: false, identity: eStandardIdentity.Unknown })).toMatchObject({ TYP: 'VESSEL?', CLS: '—', IFF: 'UNKNOWN' });
  expect(values({ ...track, category: eCategory.Vessel, categorySure: true, rankGuess: eShipRank.IV, rankSure: true, identity: eStandardIdentity.Unknown }))
    .toMatchObject({ TYP: 'VESSEL IV', CLS: '—', IFF: 'UNKNOWN' });
  const named = { ...ladder, classSure: true, designSure: true, hull: iff, hullSure: false, identity: eStandardIdentity.Hostile, hostileAction: true };
  expect(values(named)).toMatchObject({ NAME: 'F72? EAST <REACH> & CO.', TYP: 'CORVETTE III', CLS: 'BUREVESTNIK-CLASS', IFF: 'ENEMY' });
  expect(details(named).fields[0].stale).toBe(false);
  // The classifier's evidence lines are WPN material: NAV ends with the source lamps.
  expect(details(ladder).fields.at(-1)!.label).toBe('CHN');
});

test('a ship role in the world alone cannot supply a public SHIP label', () => {
  const reading = { ...track, broadcastRole: eBroadcastRole.Ship, identity: eStandardIdentity.Unknown };
  expect(ContactRows.Read({ ...view, tracks: [reading] }, eBridgeStation.Navigation)[0].cells[1]).toBe('—');
});

test('a passive IR bearing does not supply a hull class, name, range or radial speed', () => {
  const fields = values({ ...track, pos: null, sources: [eTrackSource.Infrared], broadcastRole: eBroadcastRole.Ship });
  expect(fields).toMatchObject({ NAME: '—', TYP: '—', CLS: '—', BRG: '090°', RNG: '—' });
  // The rows stay, blank: the card keeps its shape whatever the track holds.
  expect(fields).toMatchObject({ RV: '—', CRS: '—', SPD: '—' });
  expect(values({ ...track, iff: null })).toMatchObject({ NAME: 'NO REPLY' });
});
