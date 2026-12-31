import { expect, test } from 'vitest';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { add, dot, length, scale, type Vec2 } from '../../../src/sim/vec';
import { eGuidanceLaw, eThrustPhase } from '../../../src/sim/weapons/enums';
import { flightCommand, guidance, point } from '../../fixtures/guidance';
import { GuidanceFactory } from '../../../src/sim/weapons/guidance/GuidanceFactory';
import { LeadPursuit } from '../../../src/sim/weapons/guidance/LeadPursuit';
import { TorpedoCatalogue } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { TorpedoAssembly } from '../../../src/sim/weapons/catalog/TorpedoAssembly';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';
import { ContactReadout } from '../../../src/ui/ContactReadout';

const zero = { x: 0, y: 0 };
const model = TorpedoCatalogue.Get('cmd', eTubeSize.Standard);
const full = model.motor.deltaV_kms;
const snapshot = Torpedo.Launch(3, {
    type: 'cmd', size: eTubeSize.Standard, ownerId: 1, launchNumber: 1, trackNumber: 11, launched: 0,
    pos: zero, vel: zero, aim: { pos: { x: 8000, y: 0 }, vel: zero, time: 0 },
}).Snapshot();
const launch = { ...snapshot, aim: point(snapshot.aim) };

function steer(law: eGuidanceLaw, own: Vec2, target: Vec2, drift = zero, left = full, dt = 1)
{
    const round = { ...launch, vel: add(own, drift), launchVelocity: drift, deltaVLeft: left };
    return guidance(round, { ...launch.aim, vel: add(target, drift) }, dt, { ...model, law });
}

function correction(law: eGuidanceLaw, own: Vec2, target: Vec2)
{
    const turn = GuidanceFactory.Create({ law }).Request({
        Own: own, Target: target, Cruise: model.motor.cruise_kms, DeltaVLeft: full, TargetAcceleration: 0,
        Closure: own.x - target.x,
        BearingRate: (target.y - own.y) / launch.aim.pos.x,
    });
    if (!turn) throw new Error('A placed target must yield a turn');
    return turn;
}

test('each steering computer has one stable catalogue value and bridge abbreviation', () =>
{
    expect(Object.values(eGuidanceLaw).map(law => ContactReadout.Law[law]).sort())
        .toEqual(['APN', 'LP', 'PP', 'PPN', 'TPN']);
    for (const law of Object.values(eGuidanceLaw))
        expect(() => TorpedoAssembly.Validate('trial.json', 'trial', { ...model, law })).not.toThrow();
});

test('LP selects the first future intercept in the release frame, including linear and tangent cases', () =>
{
    const direction = (q: Vec2, speed: number) => LeadPursuit.LeadDirection(q, speed);
    expect(direction({ x: 0, y: 3 }, 5)).toEqual({ x: 0.8, y: 0.6 });
    // Both intersections lie in the future. The nearer one points forwards.
    expect(direction({ x: -8, y: 0 }, 5)).toEqual({ x: 1, y: 0 });
    expect(direction({ x: -5, y: 0 }, 5)).toEqual({ x: 1, y: 0 });
    expect(direction({ x: -1, y: 5 }, 5)).toEqual({ x: 0, y: 1 });
    expect(direction({ x: 5, y: 0 }, 5)).toBeNull();
    expect(direction({ x: 0, y: 6 }, 5)).toBeNull();
    expect(direction(zero, 0)).toBeNull();
    expect(direction({ x: 0, y: -3 }, 5)).toEqual({ x: 0.8, y: -0.6 });
});

test('LP cancels transverse velocity onto CBDR and falls back to pursuit when unreachable', () =>
{
    const own = { x: 4, y: 0 };
    const q = { x: -1, y: 2.4 };
    const turn = steer(eGuidanceLaw.LeadPursuit, own, q);
    expect(turn.x).toBeCloseTo(0, 12);
    expect(turn.y).toBeCloseTo(model.motor.accel_kms2, 12);
    const onLead = correction(eGuidanceLaw.LeadPursuit, { x: 3.2, y: 2.4 }, q);
    expect(length(onLead)).toBeCloseTo(0, 12);
    // Inbound crossing at rest: immediately cancels transverse velocity without waiting for boost.
    const inbound = correction(eGuidanceLaw.LeadPursuit, zero, { x: -3, y: 2 });
    expect(inbound.x).toBe(0);
    expect(inbound.y).toBeCloseTo(2 / WEAPON_TUNING.guidance.pursuitTime_s, 12);
    // Tangent case (forward == 0): still turns to match target crossing speed.
    const tangent = correction(eGuidanceLaw.LeadPursuit, { x: 0, y: 1 }, { x: -1, y: 5 });
    expect(tangent.y).toBeGreaterThan(0);
    const crossing = { x: 4, y: 0.1 };
    const unreachable = { x: 0, y: 9 };
    const remaining = full - length(crossing);
    expect(steer(eGuidanceLaw.LeadPursuit, crossing, unreachable, zero, remaining))
        .toEqual(steer(eGuidanceLaw.Pursuit, crossing, unreachable, zero, remaining));
});

test('LP converts cruise closure into the launch frame before testing intercept feasibility', () =>
{
    const cruise = model.motor.cruise_kms;
    const q = { x: 1.5, y: 4 };
    const reference = { x: q.x + cruise, y: q.y };
    // Matching crossing speed (own.y == q.y) yields zero steering request while boost builds closure.
    expect(length(correction(eGuidanceLaw.LeadPursuit, { x: 0, y: q.y }, q))).toBeCloseTo(0, 12);
    expect(length(correction(eGuidanceLaw.LeadPursuit, reference, q))).toBeCloseTo(0, 12);
    const own = { x: 3, y: 0 };
    const cbdr = correction(eGuidanceLaw.LeadPursuit, own, q);
    expect(cbdr.x).toBe(0);
    expect(cbdr.y).toBeCloseTo(q.y / WEAPON_TUNING.guidance.pursuitTime_s, 12);
    const late = steer(eGuidanceLaw.LeadPursuit, own, q, zero, 0.5);
    expect(late).toEqual(steer(eGuidanceLaw.Pursuit, own, q, zero, 0.5));
});

test.each([1, 1 / 60])('a steady crossing cannot flip LP back to pursuit during boost, dt %f', dt =>
{
    const target = { x: 1.5, y: 4 };
    const round = { ...launch, vel: zero };
    const law = eGuidanceLaw.LeadPursuit;
    let turns = 0;
    for (let i = 0; i < Math.round(180 / dt); i++)
    {
        const aim = { pos: add(launch.aim.pos, scale(target, i * dt)), vel: target };
        const command = guidance(round, aim, dt, { ...model, law });
        // With a steady solution on the left, a reversal would waste the opening burn.
        if (command.y < -1e-9) turns++;
        const change = scale(command, dt);
        round.deltaVLeft -= length(change);
        round.vel = add(round.vel, change);
        round.pos = add(round.pos, scale(round.vel, dt));
    }
    expect(turns).toBe(0);
    expect(round.vel.y).toBeGreaterThan(0);
    expect(round.deltaVLeft).toBeGreaterThan(0);
});

test.each([1, 1 / 60])('PPN counts a longitudinal turn component toward cruise before requesting boost, dt %f', dt =>
{
    const cruise = model.motor.cruise_kms;
    const limit = model.motor.accel_kms2;
    const ppn = { ...model, law: eGuidanceLaw.PureProportional };
    // Positive own.y with positive bearing rate gives turn.x < 0 (braking along LOS).
    const own = { x: cruise, y: 1 };
    const target = { x: 0, y: 1 + 0.002 * launch.aim.pos.x };
    const turn = correction(eGuidanceLaw.PureProportional, own, target);
    expect(turn.x).toBeLessThan(0);
    expect(length(turn)).toBeLessThan(limit);
    const command = flightCommand({ ...launch, armed: true, vel: own }, { ...launch.aim, vel: target }, dt, ppn);
    expect(command.Phase).toBe(eThrustPhase.Boost);
    expect(command.Acceleration.x).toBeCloseTo(0, 12);
    expect(command.Acceleration.y).toBeCloseTo(turn.y, 12);
    // Negative own.y with positive bearing rate gives turn.x > 0: steering alone covers a tiny deficit.
    const aidedOwn = { x: cruise - limit * dt / 100, y: -1 };
    const aidedTarget = { x: 0, y: -1 + 0.002 * launch.aim.pos.x };
    const forward = correction(eGuidanceLaw.PureProportional, aidedOwn, aidedTarget);
    expect(aidedOwn.x + forward.x * dt).toBeGreaterThan(cruise);
    const aided = flightCommand({ ...launch, armed: true, vel: aidedOwn }, { ...launch.aim, vel: aidedTarget }, dt, ppn);
    expect(aided.Phase).toBe(eThrustPhase.Coast);
    expect(aided.Acceleration).toEqual(forward);
});

test('exact Euclidean thrust-disk projection uses full motor authority with steering priority', () =>
{
    const limit = model.motor.accel_kms2;
    const law = eGuidanceLaw.PureProportional;
    // Choose own = (0.6, ±0.8) and rate so |turn| = 0.5 * limit: turn = (∓0.4, 0.3) * limit.
    const rate = (0.5 * limit) / WEAPON_TUNING.guidance.navigationConstant;
    for (const sign of [-1, 1])
    {
        const own = { x: 0.6, y: sign * 0.8 };
        const target = { x: 0, y: own.y + rate * launch.aim.pos.x };
        const turn = correction(law, own, target);
        expect(Math.sign(turn.x)).toBe(-sign);
        const actual = steer(law, own, target);
        expect(actual.y).toBeCloseTo(turn.y, 12);
        expect(actual.x).toBeCloseTo(Math.sqrt(limit * limit - turn.y * turn.y), 12);
        expect(length(actual)).toBeCloseTo(limit, 12);
    }
});

test('PPN and TPN turn about different axes and have no artificial low-speed floor', () =>
{
    const own = { x: 4, y: 2 };
    const q = { x: 3.9, y: 3 };
    const rate = (q.y - own.y) / launch.aim.pos.x;
    const gain = WEAPON_TUNING.guidance.navigationConstant * rate;
    const ppn = correction(eGuidanceLaw.PureProportional, own, q);
    const tpn = correction(eGuidanceLaw.TrueProportional, own, q);
    expect(ppn.x).toBeCloseTo(-gain * own.y, 12);
    expect(ppn.y).toBeCloseTo(gain * own.x, 12);
    expect(dot(ppn, own)).toBeCloseTo(0, 12);
    expect(tpn.x).toBe(0);
    expect(tpn.y).toBeCloseTo(gain * 0.1, 12);
    expect(steer(eGuidanceLaw.TrueProportional, own, q).y).toBeCloseTo(gain * 0.1, 12);
    expect(length(correction(eGuidanceLaw.TrueProportional, own, { x: 5, y: 3 }))).toBe(0);
    expect(length(correction(eGuidanceLaw.PureProportional, zero, q))).toBe(0);
});

test.each(Object.values(eGuidanceLaw))('%s respects common drift, a cold bearing and the combined thrust limit', law =>
{
    const own = { x: 1, y: 0.7 };
    const target = { x: 0, y: 2 };
    const turn = steer(law, own, target);
    const shifted = steer(law, own, target, { x: -15, y: 10 });
    expect(shifted.x).toBeCloseTo(turn.x, 12);
    expect(shifted.y).toBeCloseTo(turn.y, 12);
    const bearing = { Angle_rad: 0, Rate_rad_s: 0.001 };
    const look = (x: number) => guidance({ ...launch, pos: { x, y: 5 }, vel: own }, { bearing }, 1, { ...model, law });
    expect(look(1)).toEqual(look(10000));
    for (const dt of [1, 1 / 60])
    {
        const budget = model.motor.accel_kms2 * dt / 2;
        const withThrust = steer(law, own, target, zero, budget, dt);
        expect(length(withThrust)).toBeLessThanOrEqual(model.motor.accel_kms2 + 1e-12);
        expect(length(scale(withThrust, dt))).toBeLessThanOrEqual(budget + 1e-12);
    }
});
