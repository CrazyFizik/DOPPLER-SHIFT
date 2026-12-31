import { expect, test } from 'vitest';
import { duel, placedRound } from '../../fixtures/weapons';
import { at } from '../../fixtures/sensors';
import { createRng } from '../../../src/sim/rng';
import { eSpectralClass } from '../../../src/sim/sensors/enums';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import type { ISignature } from '../../../src/sim/sensors/signals/Signature';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { TorpedoCatalogue } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';

const origin = { x: 0, y: 0 };

function sample(dt: number, speed: number, lateral: number, lastFraction?: number, radar = false)
{
    const { encounter, player } = duel(12000);
    const type = radar ? 'dual' : 'cmd';
    const model = TorpedoCatalogue.Get(type, eTubeSize.Standard);
    const cap = model.motor.accel_kms2 * dt;
    const left = lastFraction === undefined ? model.motor.deltaV_kms : cap * lastFraction;
    const round = placedRound(encounter, player.id, { x: 1000, y: 0 }, left, {
        type, seekerOn: radar, mode: radar ? eGuidanceMode.Active : eGuidanceMode.Command,
        launchVelocity: origin, armed: true, vel: { x: speed, y: 0 },
        aim: { pos: { x: 9000, y: 0 }, vel: { x: 0, y: lateral }, time: 0 },
    });
    const initial = round.deltaVLeft;
    encounter.Step(dt);
    const source = encounter.snapshot.find(x => x.id === round.id)!;
    const duty = (initial - round.deltaVLeft) / cap;
    expect(source.ir).toBeCloseTo(model.ir * duty, 10);
    expect(round.Throttle).toBeCloseTo(duty, 10);
    expect(round.burning).toBe(duty > 0);
    expect(source.throttle).toBe(round.Throttle);
    expect(source.irClass).toBe(duty > 0 ? eSpectralClass.Chemical : null);
    expect(source.rcs).toBe(model.rcs);
    return { source, round, encounter, duty };
}

for (const dt of [1, 1 / 60])
{
    test('full burn, coast and transverse correction use the delivered throttle, dt ' + dt, () =>
    {
        expect(sample(dt, 0, 0).duty).toBeCloseTo(1, 10);
        const idle = sample(dt, 6, 0);
        expect(idle.duty).toBe(0);
        expect(idle.source.ir).toBe(0);
        expect(idle.source.transmissions).toHaveLength(0);
        // Use a reachable crossing. With no lead solution LP pursues the present point straight ahead.
        const small = sample(dt, 6, 0.001);
        expect(small.duty).toBeGreaterThan(0);
        expect(small.duty).toBeLessThan(0.01);
        expect(small.source.transmissions).toHaveLength(0);
        const reverse = sample(dt, 6, -0.001);
        expect(reverse.source.ir).toBeCloseTo(small.source.ir, 10);
        const copy = Torpedo.Restore(structuredClone(small.round.Snapshot()));
        expect(copy.Throttle).toBe(small.round.Throttle);
    });

    test('a correction too small to debit the tank leaves no plume, dt ' + dt, () =>
    {
        const { round, source, duty } = sample(dt, 6, Number.EPSILON);
        expect(duty).toBe(0);
        expect(round.burning).toBe(false);
        expect(source.ir).toBe(0);
        expect(source.irClass).toBeNull();
    });

    test('a partial plume drops out of an IR look before a full burn, dt ' + dt, () =>
    {
        const observer = at(2, 0, 0);
        const full = sample(dt, 0, 0).source;
        const quarter = sample(dt, 6, 1, 0.25).source;
        const reach = Detection.IrstReach_km(full.ir);
        function look(source: ISignature, distance: number)
        {
            // Place both signals on the same ray with the same noise and no integration history.
            return Irst.Receive(observer, [{ ...source, pos: { x: distance, y: 0 } }], 1, createRng(1));
        }
        // A quarter of the output halves the reference reach. Sample between the two ranges and inside both.
        expect(Detection.IrstReach_km(quarter.ir)).toBeCloseTo(reach / 2, 8);
        expect(look(full, 0.75 * reach)).toHaveLength(1);
        expect(look(quarter, 0.75 * reach)).toHaveLength(0);
        expect(look(quarter, 0.25 * reach)).toHaveLength(1);
    });

    test('a coasting active radar still emits without a plume, dt ' + dt, () =>
    {
        const { source } = sample(dt, 6, 0, undefined, true);
        expect(source.ir).toBe(0);
        expect(source.radar).not.toBeNull();
        expect(source.transmissions).toHaveLength(1);
    });

    test('the tank clips a turn on the last partial burn and the next tick stays dark, dt ' + dt, () =>
    {
        const { round, encounter, duty } = sample(dt, 6, 1, 0.25);
        expect(duty).toBeCloseTo(0.25, 10);
        expect(round.deltaVLeft).toBe(0);
        expect(round.burning).toBe(true);
        const exhausted = round.dryAt;
        encounter.Step(dt);
        expect(round.Throttle).toBe(0);
        expect(round.dryAt).toBe(exhausted);
        expect(encounter.snapshot.find(s => s.id === round.id)?.ir).toBe(0);
    });
}

test('saved motor state validates fractional thrust and accepts an old binary flag', () =>
{
    const state = sample(1, 6, 0.01).round.Snapshot();
    for (const throttle of [-0.01, NaN, Infinity, 1.01, 0])
        expect(() => Torpedo.Restore({ ...state, throttle })).toThrow(/throttle|burn state/);
    expect(Torpedo.Restore({ ...state, throttle: undefined }).Throttle).toBe(1);
    expect(Torpedo.Restore({ ...state, throttle: undefined, burning: false }).Throttle).toBe(0);
});
