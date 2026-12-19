import { expect, test, vi } from 'vitest';
import type { Camera } from '../src/render/camera';
import { drawPursuit } from '../src/render/pursuit';

const cam: Camera = { widthPx: 800, heightPx: 500, center: { x: 0, y: 0 }, kmPerPx: 10, followOffset: null };

function canvas()
{
    const arc = vi.fn();
    const fillText = vi.fn();
    const ctx = {
        arc, fillText, save() {}, restore() {}, setLineDash() {}, beginPath() {}, stroke() {}, moveTo() {}, lineTo() {},
        measureText: (text: string) => ({ width: text.length * 7 }),
    } as unknown as CanvasRenderingContext2D;
    return { ctx, arc, fillText };
}

test('PURSUE keeps the hold circle on the estimate and the marker on the approach point', () =>
{
    const { ctx, arc, fillText } = canvas();
    drawPursuit(ctx, cam, { x: 300, y: 500 }, { x: 300, y: 1500 }, 1000, true);
    expect(arc.mock.calls[0].slice(0, 3)).toEqual([430, 200, 100]);
    expect(arc.mock.calls[1].slice(0, 2)).toEqual([430, 100]);
    expect(fillText.mock.calls[0][0]).toBe('SET 1,000 km');
});

test('an offscreen approach point leaves only the visible part of the range circle at maximum zoom', () =>
{
    const { ctx, arc, fillText } = canvas();
    drawPursuit(ctx, { ...cam, kmPerPx: 0.001 }, { x: 90_000, y: 0 }, { x: 180_000, y: 0 }, 90_000, false);
    expect(fillText).not.toHaveBeenCalled();
    expect(arc).toHaveBeenCalledOnce();
    const [, , radius, start, end] = arc.mock.calls[0];
    expect(radius).toBe(90_000_000);
    expect((end - start) * radius).toBeLessThan(1000);
});

test('a close approach keeps the marker at its true position and clears the contact caption', () =>
{
    const { ctx, arc, fillText } = canvas();
    drawPursuit(ctx, cam, cam.center, { x: 20, y: 0 }, 20, false);
    expect(arc.mock.calls.at(-1)!.slice(0, 2)).toEqual([402, 250]);
    const [label, , y] = fillText.mock.calls[0];
    expect(label).toBe('HOLD 20 km');
    expect(Math.abs(y - 250)).toBeGreaterThan(35);
});
