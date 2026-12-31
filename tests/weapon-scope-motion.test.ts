/** Our own motion on the WPN scope: courses on the rim, the velocity and TV vectors, the corner readouts. */
import { expect, test } from 'vitest';
import { Palette } from '../src/game/Palette';
import { OwnVector } from '../src/render/OwnVector';
import { ScopeBezel } from '../src/render/ScopeBezel';
import type { ShipView } from '../src/sim/ship/view';

const RADIUS = 315;
const bezel = new ScopeBezel({ x: 0, y: 0 }, RADIUS);
const WIDTH = 24;

test('the rim carries the course flown and the course ordered until the two agree', () =>
{
    const marks = (course: number | null, ordered: number | null) => bezel.Marks(course, ordered, WIDTH);
    expect(marks(null, null)).toEqual([]);
    expect(marks(326, null)).toMatchObject([{ bearing: 326, ordered: false }]);
    // A ship at rest with a fresh order has only the course to come.
    expect(marks(null, 298)).toMatchObject([{ bearing: 298, ordered: true }]);
    const apart = marks(326, 298);
    expect(apart.map(mark => mark.ordered)).toEqual([false, true]);
    expect(apart.every(mark => mark.box)).toBe(true);
    // Close together the open pointer stays and its number yields to the course flown. Across north too.
    const close = marks(359, 2);
    expect(close).toHaveLength(2);
    expect(close[0].box).not.toBeNull();
    expect(close[1].box).toBeNull();
    // On course: one pointer.
    expect(marks(359.5, 0.5)).toHaveLength(1);
});

test('a course number stands outside the rim, clear of the controls above, and replaces the printed bearing under it', () =>
{
    for (let bearing = 0; bearing < 360; bearing++)
    {
        const box = bezel.Marks(bearing, null, WIDTH)[0].box!;
        const x = Math.max(0, Math.abs(box.x) - box.w / 2);
        const y = Math.max(0, Math.abs(box.y) - box.h / 2);
        expect(Math.hypot(x, y)).toBeCloseTo(RADIUS + 2, 6);
        expect(box.y - box.h / 2).toBeGreaterThan(-RADIUS - 20);
    }
    const printed = (course: number) => bezel.Printed(bezel.Marks(course, null, WIDTH), 20).map(label => label.bearing);
    expect(printed(15)).toHaveLength(12);
    expect(printed(92)).not.toContain(90);
    expect(printed(92)).toHaveLength(11);
    // 302 would stand right above a printed 300.
    expect(printed(302)).not.toContain(300);
});

test('TV points at the ordered point with the length of its speed, and the velocity closes on it', () =>
{
    /** Pixels for one km/s. */
    const scale = 60;
    const north = Math.PI / 2;
    // The preview comes out of the turn a little off the bearing of the point.
    const target = { x: 0.6, y: Math.sqrt(16 - 0.36) };
    const tips = (velocity: { x: number; y: number }) => OwnVector.Tips(velocity, target, north, scale);
    const gap = (velocity: { x: number; y: number }) =>
    {
        const { now, target: end } = tips(velocity);
        return end && Math.hypot(end.x - now.x, end.y - now.y);
    };
    // 4 km/s, up the screen.
    expect(tips({ x: 1, y: 0 }).now.x).toBeCloseTo(60, 9);
    expect(tips({ x: 1, y: 0 }).target!.x).toBeCloseTo(0, 9);
    expect(tips({ x: 1, y: 0 }).target!.y).toBeCloseTo(-240, 9);
    expect(gap({ x: 1, y: 3 })!).toBeLessThan(gap({ x: 3, y: 0 })!);
    expect(gap({ x: 0, y: 3.99 })).toBeNull();
    // Coasting steers for no velocity.
    expect(OwnVector.Tips({ x: 1, y: 0 }, null, null, scale).target).toBeNull();
});

test('the scope draws the velocity solid, TV dashed to its end and a closing line only between two courses', () =>
{
    const lines = (vel: { x: number; y: number }, target: { x: number; y: number } | null, ordered: number | null) =>
    {
        const drawn: { dash: number[]; ink: string; length: number }[] = [];
        let dash: number[] = [], from = { x: 0, y: 0 }, size = 0;
        const ctx = { strokeStyle: '', lineWidth: 0, save() {}, restore() {}, translate() {}, beginPath() {}, setLineDash(value: number[]) { dash = value; },
            moveTo(x: number, y: number) { from = { x, y }; }, lineTo(x: number, y: number) { size = Math.hypot(x - from.x, y - from.y); },
            stroke() { drawn.push({ dash, ink: this.strokeStyle, length: Math.round(size) }); } };
        OwnVector.Draw(ctx as unknown as CanvasRenderingContext2D, { x: 0, y: 0 }, 480, { vel }, { ordered, target, cruise: 4, deltaV: 100 });
        return drawn;
    };
    const north = Math.PI / 2;
    const solid = { dash: [], ink: Palette.Bright };
    // The cruise speed, 4 km/s here, reaches half the radius: 240 of 480 px.
    const [tv, closing, velocity] = lines({ x: 3, y: 0 }, { x: 0, y: 4 }, north);
    expect(tv).toMatchObject({ ink: Palette.Teal, length: 240 });
    expect(tv.dash).not.toEqual([]);
    expect(closing).toMatchObject({ ink: Palette.Bright, length: 300 });
    expect(velocity).toMatchObject({ ...solid, length: 180 });
    // Speeding up along the course: the rest of TV shows ahead of the velocity.
    expect(lines({ x: 0, y: 1 }, { x: 0, y: 4 }, north).map(line => line.length)).toEqual([240, 60, 12]);
    // On speed, coasting and braking to a stop: our own velocity alone, with its tick.
    for (const [target, order] of [[{ x: 0, y: 2 }, north], [null, null]] as const)
    {
        expect(lines({ x: 0, y: 2 }, target, order)).toEqual([{ ...solid, length: 120 }, { ...solid, length: 12 }]);
    }
    expect(lines({ x: 0, y: 2 }, { x: 0, y: 0 }, null).filter(line => line.length > 0)).toHaveLength(2);
});

test('a click sets the velocity whose vector ends under the pointer', () =>
{
    const radius = 480;
    // The first ring east: half the cruise speed. The middle ring: all of it. Screen y points down.
    expect(OwnVector.Pick(120, 0, radius).x).toBeCloseTo(0.5, 9);
    expect(OwnVector.Pick(0, -240, radius).y).toBeCloseTo(1, 9);
    // Beyond the middle ring the course follows the pointer and the speed stays at cruise.
    const rim = OwnVector.Pick(300, 300, radius);
    expect(Math.hypot(rim.x, rim.y)).toBeCloseTo(1, 9);
    expect(rim.y).toBeCloseTo(-rim.x, 9);
    // Our own symbol is a stop.
    expect(OwnVector.Pick(4, 4, radius)).toEqual({ x: 0, y: 0 });
    // What was picked is what the scope draws.
    const cruise = 4.2;
    const pick = OwnVector.Pick(-90, 60, radius);
    const { target } = OwnVector.Tips({ x: 0, y: 0 }, { x: pick.x * cruise, y: pick.y * cruise }, null, radius / 2 / cruise);
    expect(target!.x).toBeCloseTo(-90, 9);
    expect(target!.y).toBeCloseTo(60, 9);
});

test('the scope writes the course on its lit box, the speed at left and the delta-v at right in the colour of the tank', () =>
{
    const draw = (propellant: number) =>
    {
        const written: Record<string, { ink: string; under: string; align: string }> = {};
        const state = { fillStyle: '', textAlign: '' };
        const kept: (typeof state)[] = [];
        let box = '';
        const ctx = Object.assign(state, {
            save() { kept.push({ fillStyle: state.fillStyle, textAlign: state.textAlign }); }, restore() { Object.assign(state, kept.pop()); },
            translate() {}, rotate() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {},
            measureText: () => ({ width: WIDTH }), fillRect() { box = state.fillStyle; },
            fillText(text: string) { written[text] = { ink: state.fillStyle, under: box, align: state.textAlign }; box = ''; },
        });
        const view = { own: { pos: { x: 0, y: 0 }, vel: { x: 3, y: 0 }, propellant }, propellantCapacity: 100 } as unknown as ShipView;
        bezel.Draw(ctx as unknown as CanvasRenderingContext2D, view, { ordered: Math.PI / 2, target: null, cruise: 4, deltaV: 185.72 }, 800, 700);
        return written;
    };
    const full = draw(90);
    expect(full['090']).toMatchObject({ ink: Palette.Ground, under: Palette.Bright });
    expect(full['000']).toMatchObject({ ink: Palette.Teal, under: '' });
    expect(full['3.000']).toMatchObject({ ink: Palette.Bright, align: 'left' });
    expect(full['185.7']).toMatchObject({ ink: Palette.Bright, align: 'right' });
    expect(draw(49)['185.7'].ink).toBe(Palette.Amber);
    expect(draw(0)['185.7'].ink).toBe(Palette.Red);
});
