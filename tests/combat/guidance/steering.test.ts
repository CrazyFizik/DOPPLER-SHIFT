import { eRoundFormat } from '../../../src/sim/weapons/enums';
import { expect, test } from 'vitest';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eGuidanceLaw, eGuidanceMode } from '../../../src/sim/weapons/enums';
import { PurePursuit } from '../../../src/sim/weapons/guidance/PurePursuit';
import { AugmentedProportionalNavigation } from '../../../src/sim/weapons/guidance/AugmentedProportionalNavigation';
import type { RoundState } from '../../../src/sim/weapons/torpedo/RoundState';
import type { AimPoint } from '../../../src/sim/weapons/guidance/AimPoint';
import { guidance, direction, point } from '../../fixtures/guidance';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { TorpedoCatalogue, TORPEDO_TYPES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { TargetEstimate } from '../../../src/sim/weapons/guidance/TargetEstimate';
import { TorpedoAssembly } from '../../../src/sim/weapons/catalog/TorpedoAssembly';
import type { TorpedoType } from '../../../src/sim/weapons/catalog/TorpedoBlueprint';

function observe(round: RoundState, fix: AimPoint, time: number, dt: number): void
{
    const guidance = new AugmentedProportionalNavigation();
    round.aim = guidance.Observe(point(round.aim), fix, time, dt);
}

function shot(type: TorpedoType, size = eTubeSize.Standard): RoundState
{
    const model = TorpedoCatalogue.Get(type, size);
    return {
        format: eRoundFormat.Split, id: 99, ownerId: 1, launchNumber: 1, trackNumber: 2, type, size, launched: 0, closest: null,
        launchVelocity: { x: 0, y: 0 }, pos: { x: 0, y: 0 }, vel: { x: 8, y: 0 },
        mode: model.seeker.semiActive ? eGuidanceMode.SemiActive : null, seekerOn: !model.link, homing: null, burning: false,
        aim: type === 'cmd' ? { pos: { x: 8000, y: 0 }, vel: { x: 0, y: 0 }, time: 0 } : direction(),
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
        expect(Torpedo.Restore(sarh).Guidance.Law).toBe(eGuidanceLaw.TrueProportional);
        expect(Torpedo.Restore({ ...shot('dual', size), seekerOn: true, mode: eGuidanceMode.Active }).Guidance.Law).toBe(eGuidanceLaw.TrueProportional);
        expect(Torpedo.Restore(arm).Guidance.Law).toBe(eGuidanceLaw.PureProportional);
        expect(Torpedo.Restore({ ...arm, mode: eGuidanceMode.Infrared }).Guidance.Law).toBe(eGuidanceLaw.PureProportional);
        expect(Torpedo.Restore({ ...arm, mode: eGuidanceMode.AntiRadiation }).Guidance.Law).toBe(eGuidanceLaw.PureProportional);
        expect(Torpedo.Restore({ ...cmd, mode: eGuidanceMode.Command }).Guidance.Law).toBe(eGuidanceLaw.LeadPursuit);
        expect(Torpedo.Restore(cmd).Guidance.Law).toBe(eGuidanceLaw.LeadPursuit);
    }
});

test('the catalogue rejects an unknown steering law at load time', () =>
{
    const model = TorpedoCatalogue.Get('arm', eTubeSize.Standard);
    expect(() => TorpedoAssembly.Validate('trial.json', 'trial', { ...model, law: 'typo' as typeof model.law })).toThrow(/trial\.law/);
});

test('pure pursuit damps drift independently of the target bearing rate', () =>
{
    for (const rate of [-0.00025, 0.00025])
    {
        expect(new PurePursuit().Request({
            Own: { x: 8, y: 0.02 }, Target: null, Cruise: 4, DeltaVLeft: 0, Closure: 8, BearingRate: rate, TargetAcceleration: 0,
        }).y).toBeCloseTo(-0.004, 10);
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
        const turn = (rate: number) => guidance(arm, { bearing: { Angle_rad: 0, Rate_rad_s: rate } }, 1).y;
        expect(turn(0.00025)).toBeCloseTo(0.008, 10);
        expect(turn(-0.00025)).toBeCloseTo(-0.008, 10);
        expect(turn(0)).toBe(0);
    }
});

test('PN leads the observed crossing, APN also responds to the observed transverse acceleration', () =>
{
    const arm = shot('arm');
    const sarh = shot('sarh');
    const aim = { pos: { x: 8000, y: 0 }, vel: { x: 0, y: 2 }, acceleration: { x: 0.002, y: -0.001 } };
    // 8 km/s closing, 0.00025 rad/s turn. Only the normal acceleration affects lead.
    expect(guidance(arm, aim, 1).y).toBeCloseTo(0.008, 10);
    expect(guidance(sarh, { ...aim, acceleration: undefined }, 1).y).toBeCloseTo(0.008, 10);
    expect(guidance(sarh, aim, 1).y).toBeCloseTo(0.008, 10);
    const spare = { ...TorpedoCatalogue.ForRound(sarh), law: eGuidanceLaw.Augmented };
    expect(guidance(sarh, aim, 1, spare).y).toBeCloseTo(0.006, 10);
});

test('PN starts forward from rest while LP immediately cancels crossing velocity on a pure crossing', () =>
{
    for (const size of [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy])
    {
        for (const type of TORPEDO_TYPES)
        {
            const round = shot(type, size);
            const { motor } = TorpedoCatalogue.ForRound(round);
            const aim = { pos: { x: 8000, y: 0 }, vel: { x: 0, y: 1 } };
            round.vel.x = 0;
            const turn = guidance(round, aim, 1);
            if (type === 'cmd')
            {
                expect(turn.y).toBeGreaterThan(0);
                expect(turn.x).toBeGreaterThanOrEqual(0);
            }
            else
            {
                expect(turn.y).toBeCloseTo(0, 10);
                expect(turn.x).toBeGreaterThan(0);
            }
            expect(Math.hypot(turn.x, turn.y)).toBeCloseTo(motor.accel_kms2, 10);
            expect(round.vel.x).toBe(0);
        }
    }
});

test('a navigation constant must be finite and positive', () =>
{
    const model = TorpedoCatalogue.Get('sarh', eTubeSize.Standard);
    for (const navigationConstant of [-0.1, 0, NaN, Infinity])
    {
        expect(() => TorpedoAssembly.Validate('trial.json', 'trial', { ...model, navigationConstant })).toThrow(/trial\.navigationConstant/);
    }
});

test.each([1, 1 / 60])('APN learns from successive fixes and drops the correction on a stale fix at dt=%f', dt =>
{
    const trial = shot('cmd');
    for (let i = 0; i <= Math.round(60 / dt); i++)
    {
        const time = i * dt;
        observe(trial, { pos: point(trial.aim).pos, vel: { x: 0, y: time * 0.001 } }, time, dt);
    }
    const current = TargetEstimate.Project(trial, 60);
    expect(current.acceleration?.y).toBeCloseTo(0.001, 4);
    const stale = TargetEstimate.Project(trial, 60 + dt);
    expect(stale.acceleration).toBeUndefined();
    expect(stale.vel?.y).toBeCloseTo(0.06);
    observe(trial, { pos: point(trial.aim).pos, vel: { x: 0, y: -1 } }, 60 + 2 * dt, dt);
    expect(trial.aim.acceleration).toBeUndefined();
});

test('within a continuous series APN smooths the same reported velocity jump on real and virtual echoes', () =>
{
    const real = shot('cmd');
    const ghost = shot('cmd');
    ghost.trackNumber++;
    for (const round of [real, ghost])
    {
        observe(round, point(round.aim), 0, 1);
    }
    const echo = { pos: { x: 8010, y: 10 }, vel: { x: 0, y: 0.2 } };
    for (const round of [real, ghost]) observe(round, echo, 1, 1);
    expect(ghost.aim.pos).toEqual(echo.pos);
    expect(ghost.aim.acceleration).toBeDefined();
    expect(ghost.aim.acceleration).toEqual(real.aim.acceleration);
    const jump = ghost.aim.acceleration!.y;
    expect(jump).toBeGreaterThan(0);
    expect(jump).toBeLessThan(0.2);
    for (let s = 2; s <= 41; s++) observe(ghost, echo, s, 1);
    expect(Math.abs(ghost.aim.acceleration!.y)).toBeLessThan(jump / 100);
});
