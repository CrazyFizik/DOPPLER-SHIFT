import { afterEach, expect, test, vi } from 'vitest';
import { createBridgeEffects } from '../src/ui/effects';
import { ReactorBlast } from '../src/sim/ship/encounter';
import { duel, placedRound } from './fixtures/weapons';

afterEach(() => vi.unstubAllGlobals());

test('a frame shows each witnessed reactor flash once and excludes unwitnessed flashes', () =>
{
    vi.stubGlobal('document', { createElement: () => ({ setAttribute() {} }) });
    const effects = createBridgeEffects({ append() {} } as unknown as HTMLElement);
    const blasts = [
        new ReactorBlast(2, { x: -5, y: 0 }, 0, [1, 2]),
        new ReactorBlast(3, { x: 10, y: 0 }, 1, [3]),
    ];
    effects.blasts(blasts, 1, 100);
    effects.blasts(blasts, 1, 110);
    const centres: number[] = [];
    const ctx = {
        save() {}, restore() {}, beginPath() {}, stroke() {}, fill() {},
        arc(x: number) { centres.push(x); },
    } as unknown as CanvasRenderingContext2D;
    effects.drawBursts(ctx, { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 100, heightPx: 100, followOffset: null }, 120);
    // Three rings and one core at the witnessed point.
    expect(centres).toEqual([45, 45, 45, 45]);
});

test('the plot draws the actual burst point even when a round ends between render frames', () => {
  vi.stubGlobal('document', { createElement: () => ({ setAttribute() {} }) });
  const effects = createBridgeEffects({ append() {} } as unknown as HTMLElement);
  const { encounter, player } = duel();
  const round = placedRound(encounter, player.id, { x: -20, y: 0 }, 0);
  // A render frame saw this round before its final simulation step.
  effects.torpedoes([round], player.id, 0);
  const detonations = [
    { id: round.id, ownerId: player.id, homing: null, pos: { x: -5, y: 0 }, time: 0.375 },
    // This round launched and burst between frames; it never entered the renderer's cache.
    { id: round.id + 1, ownerId: player.id, homing: null, pos: { x: 10, y: 0 }, time: 0.5 },
    // An unseen enemy engagement must stay unseen.
    { id: round.id + 2, ownerId: 22, homing: 33, pos: { x: 20, y: 0 }, time: 0.5 },
  ];
  effects.torpedoes([], player.id, 1_000, [], detonations);
  effects.torpedoes([], player.id, 1_010, [], detonations);
  const circles: number[][] = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, stroke() {}, fill() {}, moveTo() {}, lineTo() {}, strokeRect() {},
    arc(x: number, y: number, radius: number) { circles.push([x, y, radius]); },
  } as unknown as CanvasRenderingContext2D;
  effects.drawBursts(ctx, { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 100, heightPx: 100, followOffset: null }, 1_010);
  // Each flash is one 9 px circle. Repeated frames must not duplicate either event.
  expect(circles.filter(circle => circle[2] === 9)).toEqual([[45, 50, 9], [60, 50, 9]]);
});
