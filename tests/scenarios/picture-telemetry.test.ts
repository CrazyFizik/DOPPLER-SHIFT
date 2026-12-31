import { describe, expect, test } from 'vitest';
import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { advanceSectorFrame, createSectorRun } from '../../src/game/sector';
import type { SpaceShip } from '../../src/sim/ship/spaceShip';
import { shipView } from '../../src/sim/ship/view';
import { PictureTelemetry, type ITelemetry } from '../fixtures/PictureTelemetry';
import { Scene } from '../sensors/contact/scene';

// Scenes played at ×60 and watched as the player sees them, frame by frame: does a mark jump, tremble, blink or
// mislead. A frame is one second of the game and a sixtieth of a real one. The plot shows 12,000 km in 500 px.

const PixelScale_km = 24;

/** The bridge of one ship: what its plot shows this frame. Nothing smooths the marks between the model and the eye. */
class Bridge
{
    private readonly _watch = new PictureTelemetry(PixelScale_km);

    public constructor(private readonly _own: SpaceShip, private readonly _ships: () => readonly SpaceShip[]) {}

    public Frame(time: number): void
    {
        const { tracks } = shipView(this._own, null, time);
        const rows = tracks.map(track => ({ ...track, mode: track.mode!, key: this._own.sensors.contacts.RecordByNumber(track.number)!.key }));
        this._watch.Sample(time, rows, key => this._ships().find(ship => ship.id === key)?.helm.s.pos);
    }

    public get Result(): ITelemetry { return this._watch.Result; }
}

function play(scene: Scene, seconds: number, orders: Readonly<Record<number, () => void>> = {}): ITelemetry
{
    const bridge = new Bridge(scene.Own, () => scene.Encounter.ships);
    for (let i = 0; i < seconds; i++)
    {
        orders[scene.Time]?.();
        scene.Run(1);
        bridge.Frame(scene.Time);
    }
    return bridge.Result;
}

/** A calm and honest picture. The bounds are what a player notices, with some room above what the scenes give. */
function expectCalm(seen: ITelemetry, step_px = 6, shakes = 0): void
{
    // A mark moves by a few pixels in a frame, never back and forth.
    expect(seen.LargestStep).toBeLessThan(step_px);
    expect(seen.Shakes).toBeLessThanOrEqual(shakes);
    // No mode is left and taken up again within a real second, no number goes away and returns.
    expect(seen.Flickers).toBe(0);
    expect(seen.Gaps).toBe(0);
    // What has been learned stays, and the ellipse covers the ship.
    expect(seen.Retractions).toBe(0);
    expect(seen.Misleading).toBeLessThan(0.01);
    // The mark is two deviations off along one axis or the other.
    expect(seen.Honesty).toBeLessThan(CmsTuning.ErrorSigmas);
    expect(seen.Honesty).toBeGreaterThan(0.5 * CmsTuning.ErrorSigmas);
}

/** The same with every ship under one number. */
function expectShips(seen: ITelemetry, ships: number, step_px?: number, shakes?: number): void
{
    expectCalm(seen, step_px, shakes);
    expect(seen.Numbers).toBe(ships);
    expect(seen.MostRows).toBe(ships);
    // Acquiring and tracking, and a few changes on the way.
    expect(seen.ModeChanges).toBeLessThanOrEqual(3 * ships);
}

const drift = { x: -0.4, y: 1.5 };

describe('what the player sees', () =>
{
    test('a crossing ship under every set', () =>
    {
        const scene = new Scene([{ Pos: { x: 8_000, y: 0 }, Vel: drift, Ship: 'pike' }], 11);
        scene.Order({ kind: 'radar', on: true });
        expectShips(play(scene, 1_800), 1);
    });

    test('a pass five hundred kilometres off at three kilometres a second', () =>
    {
        const scene = new Scene([{ Pos: { x: 500, y: -2_700 }, Vel: { x: 0, y: 3 }, Ship: 'pike' }], 11);
        scene.Order({ kind: 'radar', on: true });
        expectShips(play(scene, 1_800), 1);
    });

    test('three ships in formation', () =>
    {
        const scene = new Scene([{ Pos: { x: 6_000, y: 0 }, Vel: drift, Ship: 'pike' }, { Pos: { x: 6_150, y: 80 }, Vel: drift, Ship: 'pike' },
            { Pos: { x: 5_900, y: -120 }, Vel: drift, Ship: 'swift' }], 11);
        scene.Order({ kind: 'radar', on: true });
        // Ships 2 & 3 share ship 1's IRST cell and open on radar alone at 2*E_max (~110 px), contracting smoothly at ~7 px/frame.
        expectShips(play(scene, 1_800), 3, 8);
    });

    test('a radar that goes silent for eight minutes and comes back', () =>
    {
        // Eight minutes of 1 g silence stays inside E_max(6,000 km) (~1,319 km); reacquisition steps once onto the ship.
        const scene = new Scene([{ Pos: { x: 6_000, y: 0 }, Vel: drift, Ship: 'pike' }], 11);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        expectShips(play(scene, 1_800, { 600: () => scene.Order({ kind: 'radar', on: false }), 1_080: () => scene.Order({ kind: 'radar', on: true }) }), 1, 85);
    });

    test('a ship at the edge of the radar’s reach, where a look is worth a third', () =>
    {
        const scene = new Scene([{ Pos: { x: 12_500, y: 0 }, Vel: { x: -0.6, y: 0.4 }, Ship: 'pike' }], 11);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        // Rim contacts open at 2*E_max (~228 px) and a 3-miss fadeout before scan 2 can expand and contract once.
        expectShips(play(scene, 3_600), 1, 45, 2);
    });

    test('a quarter of an hour of a live sector', () =>
    {
        const run = createSectorRun(undefined, 7);
        const { player, encounter } = run.duel;
        player.ApplyOrder({ kind: 'radar', on: true });
        const bridge = new Bridge(player, () => encounter.ships);
        for (let time = 1; time <= 900; time++)
        {
            advanceSectorFrame(run, 1);
            bridge.Frame(time);
        }
        // A line turns once when a second set sees its source.
        expectCalm(bridge.Result, 12);
    });
});
