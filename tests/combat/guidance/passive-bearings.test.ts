import { expect, test } from 'vitest';
import { at, searching } from '../../fixtures/sensors';
import type { ISignature } from '../../../src/sim/sensors/signals/Signature';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { add, fromAngle } from '../../../src/sim/vec';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { TargetEstimate } from '../../../src/sim/weapons/guidance/TargetEstimate';
import { eFixSource, eGuidanceMode } from '../../../src/sim/weapons/enums';

const empty = { ships: [], objects: [] };
const zero = { x: 0, y: 0 };
const noDraw = (): never => { throw new Error('Unexpected draw'); };
const radio = eGuidanceMode.AntiRadiation;
const heat = eGuidanceMode.Infrared;

function launch(angle = 0, vel = zero)
{
    return Torpedo.Launch(3, {
        type: 'arm', size: eTubeSize.Standard, ownerId: 1, trackNumber: 11, launchNumber: 1, launched: 0,
        pos: zero, vel, aim: { time: 0, bearing: { Angle_rad: angle, Rate_rad_s: null } },
    });
}

function look(round: Torpedo, time: number, dt: number, signatures: ISignature[])
{
    round.AdvanceFlight(time, dt);
    round.Update(time, dt, { signatures, beam: null, update: null }, empty, noDraw);
}

for (const dt of [1, 1 / 60])
{
    test.each([radio, heat])('%s cannot reveal range or velocity at the same apparent brightness, dt ' + dt, channel =>
    {
        function trial(distance: number, crossing: number)
        {
            const round = launch();
            const power = (distance / 1800) ** 2;
            const signal = channel === radio ? searching(power) : { ir: power };
            look(round, 0, dt, [at(2, distance, 0, { ...signal, vel: { x: -5, y: crossing } })]);
            expect(round.homing).toBe(2);
            expect(round.mode).toBe(channel);
            expect(round.LastSource).toBe(eFixSource.Receiver);
            look(round, dt, dt, []);
            expect(round.SourceTime).toBe(0);
            expect(round.homing).toBeNull();
            return [round.aim, round.vel, round.deltaVLeft, TargetEstimate.Project(round, 30)];
        }
        expect(trial(1800, 1)).toEqual(trial(3600, -1));
    });

    test('only successive looks on one emitter supply an angular rate, dt ' + dt, () =>
    {
        const round = launch(Math.PI - 0.001);
        function signal(tick: number, id: number, angle: number, rf = true)
        {
            round.AdvanceFlight(tick * dt, dt);
            const pos = add(round.pos, fromAngle(angle, 2000));
            const body = at(id, pos.x, pos.y, rf ? searching() : { ir: 1 });
            round.Update(tick * dt, dt, { signatures: [body], beam: null, update: null }, empty, noDraw);
            return round.aim.bearing?.Rate_rad_s;
        }
        expect(signal(0, 2, Math.PI - 0.001)).toBeNull();
        expect(signal(1, 2, -Math.PI + 0.001)).toBeCloseTo(0.002 / dt, 10);
        const restored = Torpedo.Restore(structuredClone(round.Snapshot()));
        expect(restored.aim).toEqual(round.aim);
        expect(restored.aim).not.toHaveProperty('pos');
        expect(TargetEstimate.Project(restored, 2 * dt).bearing?.Rate_rad_s).toBeNull();
        expect(signal(2, 4, -Math.PI + 0.02)).toBeNull();
        expect(signal(3, 4, -Math.PI + 0.03, false)).toBeNull();
        expect(signal(4, 4, -Math.PI + 0.04, false)).toBeCloseTo(0.01 / dt, 10);
        look(round, 5 * dt, dt, []);
        const spent = round.deltaVLeft;
        expect(round.SourceTime).toBe(4 * dt);
        expect(signal(6, 4, -Math.PI + 0.05, false)).toBeNull();
        expect(round.deltaVLeft).toBeLessThanOrEqual(spent);
    });
}

test('stale Cartesian fields and a pass flag cannot survive restoration or a receiver gap', () =>
{
    const initial = launch().Snapshot();
    const extra = { pos: { x: 600, y: 0 }, vel: { x: 0.5, y: 0 }, rangeTime: 0, radar: { Radial_kms: -3 } };
    const round = Torpedo.Restore({ ...initial, aim: { ...extra, ...initial.aim } as typeof initial.aim,
        passed: true, rangeHeld: true, rangedAt: 0, vel: { x: 4.5, y: 0 } });
    expect(round.aim).toEqual(initial.aim);
    expect(round.passed).toBe(false);
    expect(round.RangedAt).toBeNull();
    look(round, 0, 1, [at(2, 1800, 0, searching())]);
    look(round, 1, 1, [at(2, 1802, 0, searching())]);
    expect(round.vel.x).toBe(4.5);
    expect(round.aim.bearing?.Radial_kms).toBe(-4.5);
    expect(round.aim.bearing?.Rate_rad_s).toBe(0);
    look(round, 2, 1, []);
    const copy = Torpedo.Restore(structuredClone(round.Snapshot()));
    expect(copy.aim).toEqual({ time: 1, bearing: { Angle_rad: 0, Rate_rad_s: null } });
    expect(copy.Snapshot()).not.toHaveProperty('rangedAt');
    expect(copy.Snapshot()).not.toHaveProperty('rangeHeld');
    expect(copy.Snapshot()).not.toHaveProperty('passed');
    expect(TargetEstimate.Passed(copy, { x: 590, y: 0 }, 2, 1)).toBe(false);
    look(copy, 3, 1, [at(5, 1000, 0, searching())]);
    expect(copy.aim.bearing?.Rate_rad_s).toBeNull();
    expect(copy.aim).not.toHaveProperty('vel');
});

test('a restored IR fix cannot inherit Doppler or a stale close indication', () =>
{
    const round = launch();
    look(round, 0, 1, [at(2, 90, 0, { ir: 1 })]);
    look(round, 1, 1, [at(2, 90, 0, { ir: 1 })]);
    expect(round.mode).toBe(heat);
    const saved = round.Snapshot();
    const bearing = { ...saved.aim.bearing!, Radial_kms: -70 };
    const copy = Torpedo.Restore({ ...saved, aim: { ...saved.aim, bearing } as typeof saved.aim });
    expect(copy.aim).toStrictEqual(round.aim);
    const late = Torpedo.Restore({ ...saved, completedAt: 2, aim: { time: 1, bearing, close: true } });
    expect(late.aim).toStrictEqual({ time: 1, bearing: { Angle_rad: 0, Rate_rad_s: null } });
});

test('a cold infrared look cannot measure the direction of a co-located object', () =>
{
    const round = launch();
    look(round, 0, 1, [at(2, 0, 0, { ir: 1 })]);
    expect(round.homing).toBeNull();
    expect(round.LastSource).toBe(eFixSource.Cue);
});

test('flying through the old 20,000 km search limit cannot start a sprint, reverse the round or prove a pass', () =>
{
    const initial = launch().Snapshot();
    const round = Torpedo.Restore({
        ...initial, vel: { x: 5, y: 0 }, armed: true,
        pos: { x: 19_990, y: 0 },
    });
    for (let time = 1; time <= 5; time++) look(round, time, 1, []);
    expect(round.pos.x).toBeGreaterThan(20_000);
    expect(round.vel).toEqual({ x: 5, y: 0 });
    expect(round.deltaVLeft).toBe(initial.deltaVLeft);
    expect(round.passed).toBe(false);
    expect(round.Outcome).toBeNull();
});

test('ARM declares MISS only when an actively tracked bearing sweeps behind without Δv to reverse, not on silence', () =>
{
    // The round moves east while its antenna points west, within the launch sector.
    const initial = launch(Math.PI - 0.05).Snapshot();
    const rear = {
        ...initial, armed: true, vel: { x: 5, y: 0 }, launchVelocity: zero, deltaVLeft: 2,
        pos: { x: 500, y: 0 }, homing: 2,
    };
    // Emitter silent -> Memory/Search (never MISS so autonomous reacquisition remains possible).
    const silent = Torpedo.Restore(rear);
    silent.AdvanceFlight(1, 1);
    expect(silent.Update(1, 1, { signatures: [], beam: null, update: null }, empty, noDraw)).toBeNull();
    expect(silent.Outcome).toBeNull();

    // Active emitter tracked in the rear hemisphere (angle = pi, along = -5 < 0, deltaVLeft = 2 < 5) -> MISS.
    const tracked = Torpedo.Restore(rear);
    tracked.AdvanceFlight(1, 1);
    const outcome = tracked.Update(1, 1, { signatures: [at(2, 100, 0, searching())], beam: null, update: null }, empty, noDraw);
    expect(outcome?.kind).toBe('miss');
});

test.each([1, 1 / 60])('ARM follows a fast pass by slewing on consecutive bearings, dt %f', dt =>
{
    const round = launch();
    const deg = Math.PI / 180;
    // After 1 s the bearing turns 12 degrees per second, beyond a single 7.5 degree field at 1 Hz.
    for (let i = 0; i <= 3 / dt; i++)
    {
        const time = i * dt;
        const angle = 6 * Math.min(time, 1) + 12 * Math.max(0, time - 1);
        round.AdvanceFlight(time, dt);
        const pos = add(round.pos, fromAngle(angle * deg, 1000));
        const input = { signatures: [at(2, pos.x, pos.y, searching())], beam: null, update: null };
        expect(round.Update(time, dt, input, empty, noDraw)).toBeNull();
        expect(round.homing).toBe(2);
        if (i > 0) expect(round.aim.bearing?.Rate_rad_s).toBeCloseTo((time <= 1 ? 6 : 12) * deg, 9);
    }
});
