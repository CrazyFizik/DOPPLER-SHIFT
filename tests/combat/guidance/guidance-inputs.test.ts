import { expect, test } from 'vitest';
import { fitTestRound } from '../../fixtures/roundFit';
import { RoundReadout } from '../../../src/sim/weapons/reports/RoundReadout';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eGuidanceLaw } from '../../../src/sim/weapons/enums';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { GuidanceFactory } from '../../../src/sim/weapons/guidance/GuidanceFactory';
import { flightCommand } from '../../fixtures/guidance';
import { TorpedoCatalogue } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';

const zero = { x: 0, y: 0 };
const fit = TorpedoCatalogue.Get('cmd', eTubeSize.Standard);
const state = Torpedo.Launch(4, {
    type: 'cmd', size: eTubeSize.Standard, ownerId: 1, launchNumber: 1, trackNumber: 7, launched: 0,
    pos: zero, vel: zero, aim: { pos: { x: 500, y: 0 }, vel: zero, time: 0 },
}).Snapshot();

// Keep the response below the shared acceleration limit so that saturation cannot hide the difference.
function command(law: eGuidanceLaw, range: number, closing: number, dt: number)
{
    const round = { ...state, armed: true, vel: { x: 2, y: 0.005 } };
    const radar = { Angle_rad: 0, Rate_rad_s: 0.00004, Radial_kms: -closing };
    const aim = law !== eGuidanceLaw.LeadPursuit ? { bearing: radar } : { pos: { x: range, y: 0 }, vel: { x: 2 - closing, y: 0.005 + range * radar.Rate_rad_s } };
    return flightCommand(round, aim, dt, { ...fit, law }).Acceleration;
}

test.each([1, 1 / 60])('delay, Doppler and direction are separate guidance inputs at dt=%f', dt =>
{
    for (const law of Object.values(eGuidanceLaw))
    {
        const original = command(law, 500, 1.6, dt);
        const delayed = command(law, 900, 1.6, dt);
        const shifted = command(law, 500, 1.2, dt);
        if (law === eGuidanceLaw.LeadPursuit)
        {
            expect(delayed.y).not.toBeCloseTo(original.y, 10);
            // Under CBDR, transverse cancellation depends on crossing speed (range * rate), while Doppler governs forward boost.
            expect(shifted.y).toBeCloseTo(original.y, 12);
            const cruising = command(law, 500, fit.motor.cruise_kms + 0.1, dt);
            expect(cruising.y).toBeCloseTo(original.y, 12);
            expect(shifted.x).toBeGreaterThan(cruising.x);
        }
        else
        {
            expect(delayed.y).toBeCloseTo(original.y, 12);
            if (law === eGuidanceLaw.Pursuit || law === eGuidanceLaw.PureProportional)
                expect(shifted.y).toBeCloseTo(original.y, 12);
            else
                expect(shifted.y).toBeCloseTo(original.y * 1.2 / 1.6, 12);
        }
    }
});

test('LP needs no time horizon when the two coordinate fixes already specify the same velocity', () =>
{
    const round = { ...state, armed: true, vel: { x: 2, y: 0.005 } };
    const coordinate = (range: number) => flightCommand(round, {
        pos: { x: range, y: 0 }, vel: { x: 0.4, y: 0.025 },
    }, 1, fit);
    expect(coordinate(900)).toEqual(coordinate(500));
});

test('the LP computer withholds guidance when it has only a bearing', () =>
{
    const turn = GuidanceFactory.Create(fit).Request({
        Own: { x: 1, y: 0.5 }, Target: null, Cruise: 2, DeltaVLeft: 3,
        BearingRate: 0.001, Closure: 1, TargetAcceleration: 0,
    });
    expect(turn).toBeNull();
});

test('a direct LP launch also requires a position, even if a plot marker has coordinates', () =>
{
    const aim = { time: 0, bearing: { Angle_rad: 0, Rate_rad_s: null } };
    expect(() => Torpedo.Launch(9, { ...state, aim })).toThrow(/position/);
});

test('an LP computer without a point requests neither a turn nor forward thrust from a display marker', () =>
{
    const bearing = { Angle_rad: 0, Rate_rad_s: 0.0001 };
    const round = { ...state, armed: true, vel: { x: 2, y: 0.005 } };
    const aim = { bearing };
    const direct = flightCommand(round, aim, 1, { ...fit, law: eGuidanceLaw.Pursuit });
    expect(direct.Acceleration.y).toBeLessThan(0);
    expect(flightCommand(round, aim, 1, fit).Acceleration).toEqual(zero);
    const stopped = { ...round, armed: false, vel: zero };
    expect(flightCommand(stopped, aim, 1, fit).Acceleration).toEqual(zero);
});

test.each(Object.values(eGuidanceLaw))('the %s factory returns a fresh component with its own settings', law =>
{
    const first = GuidanceFactory.Create({ law, navigationConstant: 3 });
    const second = GuidanceFactory.Create({ law, navigationConstant: 5 });
    expect(first).not.toBe(second);
    expect(first.Law).toBe(law);
    const input = {
        Own: { x: 3, y: 0.01 }, Target: { x: 1, y: 0.1 }, Cruise: 2, DeltaVLeft: 3,
        BearingRate: 0.001, Closure: 2, TargetAcceleration: 0.001,
    };
    const ratio = law === eGuidanceLaw.Pursuit || law === eGuidanceLaw.LeadPursuit ? 1 : 5 / 3;
    const a = first.Request(input);
    const b = second.Request(input);
    if (!a || !b) throw new Error('A placed target must yield a turn');
    expect(b.y).toBeCloseTo(a.y * ratio, 12);
});

test('a live round owns its law across flight ticks and restores it on a fresh computer', () =>
{
    const round = Torpedo.Restore(structuredClone(state));
    const first = round.Guidance;
    expect(first.Law).toBe(eGuidanceLaw.LeadPursuit);
    round.AdvanceFlight(0, 1);
    round.Update(0, 1, { signatures: [], beam: null, update: null }, { ships: [], objects: [] },
        () => { throw new Error('Empty scene should not draw'); });
    expect(round.Guidance).toBe(first);
    const copy = Torpedo.Restore(structuredClone(round.Snapshot()));
    expect(copy.Guidance).not.toBe(first);
    expect(copy.Guidance.Law).toBe(first.Law);
});

test('telemetry reads the installed law even when the assembly catalogue goes back to stock', () =>
{
    const restore = fitTestRound('cmd', model => ({ ...model, law: eGuidanceLaw.Pursuit }));
    let custom: Torpedo;
    try
    {
        custom = Torpedo.Restore(structuredClone(state));
    }
    finally
    {
        restore();
    }
    expect(custom.Guidance.Law).toBe(eGuidanceLaw.Pursuit);
    expect(RoundReadout.Capture(custom).law).toBe(eGuidanceLaw.Pursuit);
    expect(Torpedo.Restore(state).Guidance.Law).toBe(eGuidanceLaw.LeadPursuit);
});
