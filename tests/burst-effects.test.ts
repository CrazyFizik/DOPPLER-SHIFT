import { afterEach, expect, test, vi } from 'vitest';
import { ContactLabelLayout } from '../src/render/ContactLabelLayout';
import { createBridgeEffects } from '../src/ui/effects';
import { BridgeCues } from '../src/game/BridgeCues';
import { ReactorBlast } from '../src/sim/ship/encounter';
import { eRoundEnd, eWeaponSignal } from '../src/sim/weapons/enums';
import type { WeaponSignal } from '../src/sim/weapons/reports/WeaponSignals';

afterEach(() => vi.unstubAllGlobals());

const cam = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 200, heightPx: 160, followOffset: null };
const flash = (sequence: number, x = 20): WeaponSignal => ({
  kind: eWeaponSignal.Flash, sequence, time: 61, own: { weapon: sequence, result: eRoundEnd.Burst },
  pos: { x, y: 0 }, defended: false, damaged: false,
});

function fixture() {
  const frame = { setAttribute() {}, dataset: {}, classList: { remove() {}, add() {} } };
  vi.stubGlobal('document', { createElement: () => frame });
  const effects = createBridgeEffects({ append() {} } as unknown as HTMLElement);
  const feed = new BridgeCues();
  const scene = { blasts: [] as ReactorBlast[] };
  const plot = (now: number, radius?: number, layout?: ContactLabelLayout) => {
    const plates: number[][] = [];
    const circles: number[][] = [], arrows: number[][] = [], times: string[] = [];
    const ctx = {
      save() {}, restore() {}, beginPath() {}, stroke() {}, fill() {}, lineTo() {}, strokeRect() {}, closePath() {},
      moveTo(x: number, y: number) { arrows.push([x, y]); },
      arc(x: number, y: number, r: number) { circles.push([x, y, r]); },
      fillRect(x: number, y: number, w: number, h: number) { plates.push([x, y, w, h]); },
      fillText(note: string) { times.push(note); },
    } as unknown as CanvasRenderingContext2D;
    effects.drawBursts(ctx, cam, now, radius, 0, layout);
    return { circles, arrows, times, plates, cores: circles.filter(c => c[2] === 9) };
  };
  return { feed, scene, effects, plot };
}

test('only a witnessed reactor flash starts once', () => {
  const { feed, scene, effects, plot } = fixture();
  scene.blasts.push(new ReactorBlast(2, { x: -5, y: 0 }, 0, [1, 2]), new ReactorBlast(3, { x: 10, y: 0 }, 1, [3]));
  effects.ingest(feed.Read(scene, 1, [], []), 100);
  effects.ingest(feed.Read(scene, 1, [], []), 110);
  expect(plot(120).circles.map(c => c[0])).toEqual([95, 95, 95, 95]);
  expect(plot(4_300).circles).toEqual([]);
});

test('one shared effect clock across plots ignores duplicate batches and survives a closed station', () => {
  const { feed, scene, effects, plot } = fixture();
  const events = [flash(1, -5), flash(2, 10)];
  effects.ingest(feed.Read(scene, 1, events, []), 1_000);
  effects.ingest(feed.Read(scene, 1, events, []), 1_020);
  expect(plot(12_000).cores).toEqual([[95, 80, 9], [110, 80, 9]]);
  expect(plot(12_050, 50).times).toEqual(['00:01:01', '00:01:01']);
  expect(plot(12_400).cores).toEqual([]);
  effects.ingest(feed.Read(scene, 1, events, []), 13_800);
  expect(plot(13_800).circles).toEqual([]);
});

test('a different battle or bridge can reuse the same sequence without carrying old flashes', () => {
  const { feed, scene, effects, plot } = fixture();
  effects.ingest(feed.Read(scene, 1, [flash(1, -40)], []), 5);
  effects.ingest(feed.Read(scene, 2, [flash(1, 30)], []), 10);
  expect(plot(10).cores).toEqual([[130, 80, 9]]);
  effects.ingest(feed.Read({ blasts: [] }, 2, [flash(1, 20)], []), 11);
  expect(plot(11).cores).toEqual([[120, 80, 9]]);
});

test('a long batch is independent of report retention and can contain a single fire onset without a hit', () => {
  const { feed, scene, effects, plot } = fixture();
  const events = Array.from({ length: 190 }, (_, i) => flash(i + 1, 10));
  effects.ingest(feed.Read(scene, 1, events, []), 100);
  expect(plot(100).cores).toHaveLength(190);
  const next = feed.Read(scene, 1, [{ sequence: 191, kind: eWeaponSignal.Fire, time: 62 }], []);
  expect(next.fire).toBe(true);
  expect(next.flashes).toHaveLength(0);
  expect(next.hit).toBe(false);
});

test('off-screen flashes show direction on a rectangular chart and on the circular weapons scope', () => {
  const { feed, scene, effects, plot } = fixture();
  effects.ingest(feed.Read(scene, 1, [flash(1, 600)], []), 0);
  const nav = plot(0), scope = plot(20, 70);
  expect(nav.circles).toHaveLength(0);
  expect(scope.circles).toHaveLength(0);
  expect(nav.arrows[0][1]).toBe(80);
  expect(nav.arrows[0][0]).toBeGreaterThan(170);
  expect(nav.arrows[0][0]).toBeLessThan(200);
  expect(scope.arrows[0][1]).toBe(80);
  expect(scope.arrows[0][0]).toBeGreaterThan(145);
  expect(scope.arrows[0][0]).toBeLessThan(170);
});

test('a report or a lost contact cannot manufacture a located event', () => {
  const { feed, scene, effects, plot } = fixture();
  effects.ingest(feed.Read(scene, 1, [], []), 0);
  expect(plot(1).circles).toEqual([]);
});

test('a delayed timestamp has its own backing and respects an existing caption on the plot', () => {
  const { effects, feed, scene, plot } = fixture();
  effects.ingest(feed.Read(scene, 1, [flash(1, 0)], []), 10);
  const labels = new ContactLabelLayout(cam);
  labels.ReserveBox(100, 88, 95, 69);
  const frame = plot(2_600, undefined, labels);
  expect(frame.times).toEqual(['00:01:01']);
  expect(frame.plates).toHaveLength(1);
  const [x, y, width, height] = frame.plates[0];
  expect(x + width).toBeLessThan(100);
  expect(y).toBeGreaterThan(95);
  expect(y + height).toBeLessThan(160);
});
