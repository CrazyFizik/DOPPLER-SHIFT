import { expect, test } from 'vitest';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eGuidanceLaw, eGuidanceMode } from '../../../src/sim/weapons/enums';
import { Steering } from '../../../src/sim/weapons/Steering';
import { guidance, guidanceLaw, type Torpedo } from '../../../src/sim/weapons/torpedo';
import { TorpedoCatalogue } from '../../../src/sim/weapons/TorpedoCatalogue';
import { TorpedoFlight } from '../../../src/sim/weapons/TorpedoFlight';
import { validateRound, type TorpedoType } from '../../../src/sim/weapons/torpedoBlueprints';

function shot(type: TorpedoType, size = eTubeSize.Standard): Torpedo
{
    const model = TorpedoCatalogue.Get(type, size);
    return {
        id: 99, ownerId: 1, launchNumber: 1, trackNumber: 2, type, size, launched: 0, closest: null,
        launchVelocity: { x: 0, y: 0 }, pos: { x: 0, y: 0 }, vel: { x: 8, y: 0 },
        mode: model.midcourse?.mode ?? null, seekerOn: !model.midcourse, homing: null, burning: false,
        aim: { pos: { x: 8000, y: 0 }, vel: { x: 0, y: 0 }, time: 0 },
        deltaVLeft: model.motor.deltaV_kms,
    };
}

test('a receiver switch or a command dropout leaves the fitted law in control', () =>
{
    for (const size of [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy])
    {
        const arm = shot('arm', size);
        const sarh = shot('sarh', size);
        const cmd = shot('cmd', size);
        expect(guidanceLaw(sarh)).toBe('augmented');
        expect(guidanceLaw({ ...sarh, seekerOn: true, mode: eGuidanceMode.Active })).toBe('augmented');
        expect(guidanceLaw(arm)).toBe(eGuidanceLaw.Proportional);
        expect(guidanceLaw({ ...arm, mode: eGuidanceMode.Infrared })).toBe(eGuidanceLaw.Proportional);
        expect(guidanceLaw({ ...arm, mode: eGuidanceMode.AntiRadiation })).toBe(eGuidanceLaw.Proportional);
        expect(guidanceLaw({ ...cmd, mode: eGuidanceMode.Command })).toBe('proportional');
        expect(guidanceLaw(cmd)).toBe('proportional');
    }
});

test('the catalogue rejects an unknown steering law at load time', () =>
{
    const model = TorpedoCatalogue.Get('arm', eTubeSize.Standard);
    expect(() => validateRound('trial.json', 'trial', { ...model, law: 'typo' as typeof model.law })).toThrow(/trial\.law/);
});

test('pure pursuit damps drift independently of the target bearing rate', () =>
{
    for (const rate of [-0.00025, 0.00025])
    {
        expect(Steering.Lateral(eGuidanceLaw.Pursuit, 0.02, 8, rate, 0)).toBeCloseTo(-0.004, 10);
    }
});

test('ARM leads a crossing on either side regardless of common drift', () =>
{
    for (const drift of [-4, 0, 4])
    {
        const arm = shot('arm');
        arm.mode = eGuidanceMode.AntiRadiation;
        arm.launchVelocity.y = drift;
        arm.vel.y = drift;
        arm.aim.vel.y = drift + 2;
        expect(guidance(arm, arm.aim, 1).y).toBeCloseTo(0.008, 10);
        arm.aim.vel.y = drift - 2;
        expect(guidance(arm, arm.aim, 1).y).toBeCloseTo(-0.008, 10);
        arm.aim.vel.y = drift;
        expect(guidance(arm, arm.aim, 1).y).toBe(0);
    }
});

test('PN leads the observed crossing, APN also responds to the observed transverse acceleration', () =>
{
    const cmd = shot('cmd');
    const sarh = shot('sarh');
    const aim = { pos: { x: 8000, y: 0 }, vel: { x: 0, y: 2 }, acceleration: { x: 0.002, y: -0.001 } };
    // 8 km/s closing, 0.00025 rad/s turn. Only the normal acceleration affects lead.
    expect(guidance(cmd, aim, 1).y).toBeCloseTo(0.008, 10);
    expect(guidance(sarh, { ...aim, acceleration: undefined }, 1).y).toBeCloseTo(0.008, 10);
    expect(guidance(sarh, aim, 1).y).toBeCloseTo(0.006, 10);
});

test('early steering uses the fitted cruise reference without giving the motor extra thrust or speed', () =>
{
    for (const size of [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy])
    {
        const sarh = shot('sarh', size);
        const cmd = shot('cmd', size);
        const arm = shot('arm', size);
        const { motor } = TorpedoCatalogue.ForRound(sarh);
        const aim = { pos: { x: 8000, y: 0 }, vel: { x: 0, y: 1 } };
        sarh.vel.x = cmd.vel.x = arm.vel.x = 0;
        const turn = guidance(sarh, aim, 1);
        expect(turn.y).toBeCloseTo(4 * motor.cruise_kms / 8000, 10);
        expect(guidance(cmd, aim, 1).y).toBeCloseTo(4 * 0.5 / 8000, 10);
        expect(guidance(arm, aim, 1).y).toBeCloseTo(4 * 0.5 / 8000, 10);
        expect(turn.x).toBeGreaterThan(0);
        expect(Math.hypot(turn.x, turn.y)).toBeCloseTo(motor.accel_kms2, 10);
        expect(sarh.vel.x).toBe(0);
    }
});

test('the minimum turn reference is a finite share of cruise speed', () =>
{
    const model = TorpedoCatalogue.Get('sarh', eTubeSize.Standard);
    for (const turnFloorFraction of [-0.1, 1.1, NaN])
    {
        expect(() => validateRound('trial.json', 'trial', { ...model, turnFloorFraction })).toThrow(/trial\.turnFloorFraction/);
    }
});

test.each([1, 1 / 60])('APN learns from successive fixes and drops the correction on a stale fix at dt=%f', dt =>
{
    const sarh = shot('sarh');
    for (let i = 0; i <= Math.round(60 / dt); i++)
    {
        const time = i * dt;
        TorpedoFlight.Observe(sarh, { pos: sarh.aim.pos, vel: { x: 0, y: time * 0.001 } }, time, dt);
    }
    const current = TorpedoFlight.Estimate(sarh, 60);
    expect(current.acceleration?.y).toBeCloseTo(0.001, 4);
    const stale = TorpedoFlight.Estimate(sarh, 60 + dt);
    expect(stale.acceleration).toBeUndefined();
    expect(stale.vel.y).toBeCloseTo(0.06);
    TorpedoFlight.Observe(sarh, { pos: sarh.aim.pos, vel: { x: 0, y: -1 } }, 60 + 2 * dt, dt);
    expect(sarh.aim.acceleration).toBeUndefined();
});

test('APN follows a false echo and smooths the same velocity jump on any receiver or track', () =>
{
    const real = shot('sarh');
    const ghost = shot('sarh');
    for (const round of [real, ghost])
    {
        round.seekerOn = true;
        round.homing = 7;
        TorpedoFlight.Observe(round, round.aim, 0, 1);
    }
    ghost.trackNumber++;
    ghost.mode = eGuidanceMode.Active;
    ghost.homing = null;
    ghost.virtualHoming = 8;
    const echo = { pos: { x: 8010, y: 10 }, vel: { x: 0, y: 0.2 } };
    for (const round of [real, ghost]) TorpedoFlight.Observe(round, echo, 1, 1);
    expect(ghost.aim.pos).toEqual(echo.pos);
    expect(ghost.aim.acceleration).toBeDefined();
    expect(ghost.aim.acceleration).toEqual(real.aim.acceleration);
    const jump = ghost.aim.acceleration!.y;
    expect(jump).toBeGreaterThan(0);
    expect(jump).toBeLessThan(0.2);
    for (let s = 2; s <= 41; s++) TorpedoFlight.Observe(ghost, echo, s, 1);
    expect(Math.abs(ghost.aim.acceleration!.y)).toBeLessThan(jump / 100);
});
