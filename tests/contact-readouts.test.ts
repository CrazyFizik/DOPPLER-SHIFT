import { expect, test } from 'vitest';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { eSide, eShipType, eShipTypeCode } from '../src/sim/ship/enums';
import { eCategory, eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { ContactRows } from '../src/ui/models/ContactRows';
import { ContactReadout } from '../src/ui/ContactReadout';
import { navContactDetails } from '../src/ui/navContactCard';

const view = shipView(createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm()));
const bearing: TrackView = {
  number: 1, status: eTrackStatus.Confirmed, mode: eTrackMode.Bearing,
  pos: null, vel: { x: 0, y: 0 }, radial: 0, bearing: 0, origin: { x: 0, y: 0 },
  errAlong: 0, errCross: 0.02, radialSigma: 0.002, age: 0, uncertainty: 0, mature: false,
  sources: [eTrackSource.Infrared],
};

test('WPN leaves radial speed unknown for IR-only bearings and frozen datum positions', () => {
  const datum = { ...bearing, pos: { x: 1000, y: 0 }, mode: eTrackMode.Datum,
    status: eTrackStatus.Coasting, sources: [], radial: -0.25 };
  for (const track of [bearing, datum]) {
    expect(ContactRows.Read({ ...view, tracks: [track] })[0].cells[3]).toBe('—');
  }
});

test('WPN retains signed measured Doppler for ESM bearings and ranged radar tracks', () => {
  const esm = { ...bearing, sources: [eTrackSource.Esm], radial: -0.25 };
  const radar = { ...bearing, pos: { x: 1000, y: 0 }, mode: eTrackMode.Acquiring,
    sources: [eTrackSource.Radar], radial: 0.5 };
  expect(ContactRows.Read({ ...view, tracks: [esm] })[0].cells[3]).toBe('−0.25');
  expect(ContactRows.Read({ ...view, tracks: [radar] })[0].cells[3]).toBe('+0.50');
});

test('PCL does not masquerade as measured receiver Doppler, and solved motion is marked estimated', () => {
  const pcl = { ...bearing, sources: [eTrackSource.Passive], pos: { x: 1000, y: 0 },
    radial: 0.75, radialAvailable: false, radialEstimated: false };
  expect(ContactRows.Read({ ...view, tracks: [pcl] })[0].cells[3]).toBe('—');
  const solved = { ...pcl, radialAvailable: true, radialEstimated: true };
  expect(ContactRows.Read({ ...view, tracks: [solved] })[0].cells[3]).toBe('~+0.75');
  const details = navContactDetails({ ...view, tracks: [solved] }, { kind: 'track', number: 1 })!;
  expect(details.fields.find(row => row.label === 'RV EST')?.value).toBe('+0.75 KM/S');
});

test('the project hint distinguishes a statement from an independent estimate under the same reply', () =>
{
    const iff = { side: eSide.Blue, prefix: eShipTypeCode.FS, pennant: 'F14',
        name: 'Juniper', shipType: eShipType.Corvette };
    const track = { ...bearing, iff, designGuess: 'Burevestnik-class corvette', designSure: true };
    expect(ContactReadout.ProjectLabel(track)).toMatchObject({ value: 'BUREVESTNIK-CLASS', title: 'Project estimate / BUREVESTNIK-CLASS' });
    const declared = { ...track, iff: { ...iff, shipClass: 'Burevestnik-class corvette' } };
    expect(ContactReadout.ProjectLabel(declared)).toMatchObject({ value: 'BUREVESTNIK-CLASS', title: 'Declared project / BUREVESTNIK-CLASS' });
});

test('a wreck displays its inferred parent project in CLS without borrowing a live type in TYP', () =>
{
    const track = { ...bearing, category: eCategory.Debris, categorySure: true, designGuess: 'Raven-class patrol ship' };
    for (const designSure of [false, true])
    {
        const card = navContactDetails({ ...view, tracks: [{ ...track, designSure }] }, { kind: 'track', number: 1 })!;
        expect(card.fields.find(row => row.label === 'TYP')?.value).toBe('DEBRIS');
        expect(card.fields.find(row => row.label === 'CLS')?.value).toBe(designSure ? 'RAVEN-CLASS' : 'RAVEN-CLASS?');
    }
});

test('a type known only from an old IFF reply is marked stale along with the name', () => {
  const lastIff = { side: eSide.Red, prefix: eShipTypeCode.FF, pennant: 'F72',
    name: 'Vigilant', shipType: eShipType.Frigate };
  const fields = (track: TrackView) => navContactDetails({ ...view, tracks: [track] },
    { kind: 'track', number: track.number })!.fields;
  const remembered = { ...bearing, iff: null, lastIff };
  expect(fields(remembered).find(row => row.label === 'TYP')).toMatchObject({ value: 'FRIGATE', stale: true });
  expect(fields({ ...remembered, classGuess: 'Corvette', classSure: false }).find(row => row.label === 'TYP'))
    .toMatchObject({ value: 'CORVETTE?', stale: false });
});
