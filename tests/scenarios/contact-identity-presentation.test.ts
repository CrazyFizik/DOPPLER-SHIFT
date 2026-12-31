import { expect, test } from 'vitest';
import { drawTracks } from '../../src/render/tracks';
import { eShipType, eShipTypeCode, eSide } from '../../src/sim/ship/enums';
import { eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { type IffReply } from '../../src/sim/ship/registry';
import { sideNames } from '../../src/sim/factions';
import { shipView, type ShipView, type TrackView } from '../../src/sim/ship/view';
import { ContactRows } from '../../src/ui/models/ContactRows';
import { eBridgeStation } from '../../src/ui/enums';
import { navContactDetails } from '../../src/ui/navContactCard';
import { wpnContactDetails } from '../../src/ui/wpnContactCard';
import { duel } from '../fixtures/sensors';

const remembered: IffReply = { side: eSide.Red, pennant: 'P102', name: 'Dawn',
  prefix: eShipTypeCode.PB, shipType: eShipType.PatrolBoat };
const inferred: IffReply = { ...remembered, pennant: 'P103', name: 'Dusk' };
const base = shipView(duel().player, null);
const selected = { kind: 'track', number: 1 } as const;
const track: TrackView = {
  number: 1, reference: 200, status: eTrackStatus.Confirmed, pos: { x: 10, y: 5 },
  vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Radar],
  errAlong: 0, errCross: 0.01, bearing: 0, origin: { x: 0, y: 0 },
  age: 0, uncertainty: 0, mature: false,
};

function mapLabels(view: ShipView): string[] {
  const labels: string[] = [];
  const ctx: Partial<CanvasRenderingContext2D> = {
    globalAlpha: 1, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {},
    rect() {}, arc() {}, closePath() {}, setLineDash() {}, stroke() {}, fill() {}, fillRect() {},
    fillText(text) { labels.push(text); },
    measureText(text) { return { width: text.length * 7 } as TextMetrics; },
  };
  drawTracks(ctx as CanvasRenderingContext2D, {
    center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 800, heightPx: 600, followOffset: null,
  }, view, selected, { echoes: false, vectors: false });
  return labels;
}

test.each([
  { name: 'current signed reply overrides conflicting old and inferred names',
    observed: { iff: remembered, lastIff: inferred, hull: inferred, hullSure: true },
    compact: 'P102', full: 'P102 Dawn', stale: false },
  { name: 'remembered reply keeps its stale marker on every surface',
    observed: { iff: null, lastIff: remembered }, compact: 'P102*', full: 'P102* Dawn', stale: true },
  { name: 'uncertain fingerprint keeps its question mark in the table too',
    observed: { hull: inferred, hullSure: false }, compact: 'P103?', full: 'P103? Dusk', stale: false },
  { name: 'firm fingerprint stays firm without conflicting evidence',
    observed: { hull: inferred, hullSure: true }, compact: 'P103', full: 'P103 Dusk', stale: false },
  { name: 'agreeing inference does not duplicate or replace the remembered claim',
    observed: { iff: null, lastIff: remembered, hull: { ...remembered }, hullSure: true },
    compact: 'P102*', full: 'P102* Dawn', stale: true },
  { name: 'firm conflicting inference is shown as a conflict, not a replacement name',
    observed: { iff: null, lastIff: remembered, hull: inferred, hullSure: true },
    compact: 'P102* / P103?', full: 'P102* / P103? / Dawn / Dusk', stale: false },
  { name: 'uncertain conflicting inference retains both observed candidates',
    observed: { iff: null, lastIff: remembered, hull: inferred, hullSure: false },
    compact: 'P102* / P103?', full: 'P102* / P103? / Dawn / Dusk', stale: false },
])('$name', ({ observed, compact, full, stale }) => {
  const contact = Object.freeze({ ...track, ...observed });
  const view = { ...base, tracks: [contact], plots: [] };
  const snapshot = structuredClone(contact);
  expect(mapLabels(view)).toContain(`T01 ${compact}`);
  expect(ContactRows.Read(view, eBridgeStation.Navigation)[0].cells[1]).toContain(compact);
  expect(ContactRows.Read(view, eBridgeStation.Weapon)[0].cells[4]).toContain(compact);
  expect(navContactDetails(view, selected)!.fields.find(field => field.label === 'NAME'))
    .toMatchObject({ value: full.toUpperCase(), stale });
  expect(wpnContactDetails(view, selected)!.fields.find(field => field.label === 'NAME'))
    .toMatchObject({ value: full.toUpperCase(), stale });
  expect(contact).toEqual(snapshot);
});

test.each([eTrackMode.Bearing, eTrackMode.Datum])('selected %s label retains the same conflicting identity', mode => {
  const contact = { ...track, mode, status: mode === eTrackMode.Datum ? eTrackStatus.Coasting : eTrackStatus.Confirmed,
    pos: mode === eTrackMode.Bearing ? null : track.pos, iff: null, lastIff: remembered, hull: inferred, hullSure: true };
  const view = { ...base, tracks: [contact], plots: [] };
  expect(mapLabels(view).some(label => label.includes('T01 P102* / P103?'))).toBe(true);
});

test('a conflict is explicit in list and card evidence without changing the classifier claim', () => {
  const contact = { ...track, iff: null, lastIff: remembered, hull: inferred, hullSure: true };
  const view = { ...base, tracks: [contact], plots: [] };
  const row = ContactRows.Read(view)[0];
  expect(row.identityConflict).toBe(true);
  expect(row.identification.toLowerCase()).toContain('conflict');
  expect(row.identification).toContain('P102* Dawn');
  expect(row.identification).toContain('P103? Dusk');
  expect(navContactDetails(view, selected)!.fields.find(field => field.label === 'NAME'))
    .toMatchObject({ title: expect.stringContaining('conflict') });
  expect(contact.hullSure).toBe(true);
  expect(contact.hull).toBe(inferred);
});

test('equal pennants from different observed navies explain the conflict in their evidence', () => {
  const contact = { ...track, iff: null, lastIff: remembered,
    hull: { ...remembered, side: eSide.Blue }, hullSure: true };
  const view = { ...base, tracks: [contact], plots: [] };
  const row = ContactRows.Read(view)[0];
  expect(row.cells[4]).toContain('P102* / P102?');
  expect(row.identification).toContain(sideNames(eSide.Red).name);
  expect(row.identification).toContain(sideNames(eSide.Blue).name);
});
