import { expect, test } from 'vitest';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { eSide, eFleetClass, eShipTypeCode } from '../src/sim/ship/enums';
import { eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { contactRows } from '../src/ui/hud';
import { navContactDetails } from '../src/ui/navContactCard';

const view = shipView(createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm()));
const bearing: TrackView = {
  number: 1, status: eTrackStatus.Confirmed, mode: eTrackMode.Bearing,
  pos: null, vel: { x: 0, y: 0 }, radial: 0, bearing: 0, origin: { x: 0, y: 0 },
  errAlong: 0, errCross: 0.02, age: 0, uncertainty: 0, mature: false,
  sources: [eTrackSource.Infrared],
};

test('WPN leaves radial speed unknown for IR-only bearings and frozen datum positions', () => {
  const datum = { ...bearing, pos: { x: 1000, y: 0 }, mode: eTrackMode.Datum,
    status: eTrackStatus.Coasting, sources: [], radial: -0.25 };
  for (const track of [bearing, datum]) {
    expect(contactRows({ ...view, tracks: [track] })[0].cells[4]).toBe('—');
  }
});

test('WPN retains signed measured Doppler for ESM bearings and ranged radar tracks', () => {
  const esm = { ...bearing, sources: [eTrackSource.Esm], radial: -0.25 };
  const radar = { ...bearing, pos: { x: 1000, y: 0 }, mode: eTrackMode.Acquiring,
    sources: [eTrackSource.Radar], radial: 0.5 };
  expect(contactRows({ ...view, tracks: [esm] })[0].cells[4]).toBe('−0.25');
  expect(contactRows({ ...view, tracks: [radar] })[0].cells[4]).toBe('+0.50');
});

test('PCL does not masquerade as measured receiver Doppler, and solved motion is marked estimated', () => {
  const pcl = { ...bearing, sources: [eTrackSource.Passive], pos: { x: 1000, y: 0 },
    radial: 0.75, radialAvailable: false, radialEstimated: false };
  expect(contactRows({ ...view, tracks: [pcl] })[0].cells[4]).toBe('—');
  const solved = { ...pcl, radialAvailable: true, radialEstimated: true };
  expect(contactRows({ ...view, tracks: [solved] })[0].cells[4]).toBe('~+0.75');
  const details = navContactDetails({ ...view, tracks: [solved] }, { kind: 'track', number: 1 })!;
  expect(details.fields.find(row => row.label === 'RV EST')?.value).toBe('+0.75 km/s');
});

test('a class known only from an old IFF reply is marked stale along with the name', () => {
  const lastIff = { side: eSide.Red, prefix: eShipTypeCode.FF, pennant: 'F72',
    name: 'Vigilant', fleetClass: eFleetClass.Frigate };
  const fields = (track: TrackView) => navContactDetails({ ...view, tracks: [track] },
    { kind: 'track', number: track.number })!.fields;
  const remembered = { ...bearing, iff: null, lastIff };
  expect(fields(remembered).find(row => row.label === 'CLS')).toMatchObject({ value: 'Frigate', stale: true });
  expect(fields({ ...remembered, classGuess: 'Corvette', classSure: false }).find(row => row.label === 'CLS'))
    .toMatchObject({ value: 'Corvette?', stale: false });
});
