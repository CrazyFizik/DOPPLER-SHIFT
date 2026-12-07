import { expect, test } from 'vitest';
import { contact, fixture } from '../../fixtures/hunter';
import { shipView } from '../../../src/sim/ship/view';
import { transmitting } from '../../../src/sim/ai/weaponChoice';
import { updateTracker } from '../../../src/sim/sensors/tracker';
import { eBearingSensor, eEmitterKind, eTrackSource } from '../../../src/sim/sensors/enums';
import { drawTracks } from '../../../src/render/tracks';

function plotLabels(view: ReturnType<typeof shipView>): string[] {
  const labels: string[] = [];
  const canvas = new Proxy({ globalAlpha: 1, fillText: (text: string) => labels.push(text) }, {
    get: (object, key) => Reflect.get(object, key) ?? (() => {}),
  }) as unknown as CanvasRenderingContext2D;
  drawTracks(canvas, { center: { x: 0, y: 0 }, kmPerPx: 10, widthPx: 800, heightPx: 600, followOffset: null },
    view, null, { echoes: false, vectors: false });
  return labels;
}

test.each([false, true])('equipment does not refresh a remembered jammer, with measured parameters=%s', parameters => {
  const { ship } = fixture();
  const track = contact(1, {});
  ship.sensors.tracker.tracks = [track];
  const report = (emitter: eEmitterKind) => ({ kind: eBearingSensor.Esm, objectId: track.key,
    bearing: 0, err: .001, radial: 0, origin: ship.helm.s.pos, emitter,
    ...(parameters ? { params: { carrier_GHz: 1, prf_kHz: 0, pulse_us: 0, sigma: .1 } } : {}) });
  updateTracker(ship.sensors.tracker, [], [report(eEmitterKind.Jammer)], 0, ship.helm.s.pos);
  expect(transmitting(shipView(ship, undefined, 0).tracks[0])).toBe(true);
  expect(plotLabels(shipView(ship, undefined, 0))).toContain('T01 JAM');
  updateTracker(ship.sensors.tracker, [], [report(eEmitterKind.Equipment)], 100, ship.helm.s.pos);
  expect(track.emitter).toBe(eEmitterKind.Jammer); // Recognition memory survives switching off.
  expect(shipView(ship, undefined, 100).tracks[0].sources).toContain(eTrackSource.Esm);
  expect(transmitting(shipView(ship, undefined, 100).tracks[0])).toBe(false);
  expect(plotLabels(shipView(ship, undefined, 100))).toContain('T01');
  expect(plotLabels(shipView(ship, undefined, 100)).some(label => label.includes('JAM'))).toBe(false);
  if (parameters) expect(track.emitters?.some(emitter => emitter.kind === eEmitterKind.Jammer)).toBe(true);
  updateTracker(ship.sensors.tracker, [], [report(eEmitterKind.Equipment)], 1801, ship.helm.s.pos);
  expect(track.emitter).toBe(eEmitterKind.Equipment);
  expect(transmitting(shipView(ship, undefined, 1801).tracks[0])).toBe(false);
});
