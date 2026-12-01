import { expect, test } from 'vitest';
import { navContactDetails } from '../src/ui/navContactCard';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';

const ship = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
const view = shipView(ship);
const track: TrackView = {
  number: 12, status: 'confirmed', pos: { x: 30, y: 40 }, vel: { x: 1, y: 0 },
  radial: -0.12, sources: ['R', 'I'], errAlong: 1, errCross: 1, bearing: 0,
  origin: { x: 0, y: 0 }, age: 3, uncertainty: 1, mature: true,
};
const selected = { kind: 'track', number: 12 } as const;
const iff = { side: 'red', prefix: 'FF', pennant: 'F72', name: 'East <Reach> & Co.', fleetClass: 'frigate' } as const;
const details = (entry: TrackView) => navContactDetails({ ...view, tracks: [entry] }, selected)!;
const values = (entry: TrackView) => Object.fromEntries(details(entry).fields.map(field => [field.label, field.value]));

test('NAV shows name, class, position, motion, last contact and source lamps, one fact per row', () => {
  expect(details({ ...track, iff }).id).toBe('◇ T12');
  expect(values({ ...track, iff })).toMatchObject({
    NAME: 'F72 East <Reach> & Co.', CLS: 'Frigate', BRG: '037°', RNG: '50 km', RV: '−0.12 km/s', CRS: '090°', SPD: '1.00 km/s',
    LCD: 'TRK',
  });
  expect(details({ ...track, iff }).fields.map(field => field.label)).toEqual(['NAME', 'CLS', 'BRG', 'RNG', 'RV', 'CRS', 'SPD', 'LCD', 'SRC']);
  // Sources are a fixed row of lamps: R and I feed this track, P and E do not.
  expect(details({ ...track, iff }).fields.find(field => field.label === 'SRC')!.lamps).toEqual([
    { letter: 'R', on: true }, { letter: 'P', on: false }, { letter: 'E', on: false }, { letter: 'I', on: true },
  ]);
  // A previous reply is marked as such; a coasting contact shows how long ago it was last heard.
  expect(values({ ...track, iff: null, lastIff: iff })).toMatchObject({ NAME: 'F72 East <Reach> & Co.', CLS: 'Frigate' });
  expect(details({ ...track, iff: null, lastIff: iff }).fields[0].stale).toBe(true);
  expect(details({ ...track, iff }).fields[0].stale).toBe(false);
  // LCD names what holds the contact; PSV counts from the last range, DR from the last contact.
  expect(values({ ...track, mode: 'ACQ' })).toMatchObject({ LCD: 'ACQ' });
  expect(values({ ...track, mode: 'TRK' })).toMatchObject({ LCD: 'TRK' });
  expect(values({ ...track, mode: 'PSV', age: 2, sinceRange: 600 })).toMatchObject({ LCD: 'PSV 10:00' });
  expect(values({ ...track, mode: 'DR', status: 'coasting', age: 95 })).toMatchObject({ LCD: 'DR 01:35' });
});

test('a passive IR bearing and a side declaration do not supply a hull class, name, range or radial speed', () => {
  const fields = values({ ...track, pos: null, sources: ['I'], declaredSide: 'red', broadcastRole: 'SHIP' });
  expect(fields).toMatchObject({ NAME: 'Unknown', CLS: 'Unknown', BRG: '090°', RNG: '—' });
  expect(fields).not.toHaveProperty('RV');
  expect(fields).not.toHaveProperty('CRS');
  expect(fields).not.toHaveProperty('SPD');
  expect(values({ ...track, iff: null })).toMatchObject({ NAME: 'No reply' });
});
