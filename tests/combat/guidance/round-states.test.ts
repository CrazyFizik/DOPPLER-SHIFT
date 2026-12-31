import { direction, point } from '../../fixtures/guidance';
import { expect, test, vi } from 'vitest';
import { fitTestRound } from '../../fixtures/roundFit';
import { at, searching } from '../../fixtures/sensors';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eDisarmReason, eFixSource, eGuidanceLaw, eGuidanceMode, eGuidanceState, eRoundEnd, eTorpedoComponent } from '../../../src/sim/weapons/enums';
import { RoundReadout } from '../../../src/sim/weapons/reports/RoundReadout';
import { ProximityFuse } from '../../../src/sim/weapons/torpedo/ProximityFuse';
import { PropellantTank } from '../../../src/sim/weapons/torpedo/PropellantTank';
import { Torpedo, type RoundInputs } from '../../../src/sim/weapons/torpedo/Torpedo';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';
import { TORPEDOES, TORPEDO_TYPES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import type { TorpedoType } from '../../../src/sim/weapons/catalog/TorpedoBlueprint';

const zero = { x: 0, y: 0 };
const empty = { ships: [], objects: [] };
const quiet: RoundInputs = { signatures: [], beam: null, update: null };
const noDraw = (): never => { throw new Error('Unexpected draw'); };

function launch(type: TorpedoType, distance = 5000)
{
    return Torpedo.Launch(4, {
        ownerId: 1, launchNumber: 1, trackNumber: 11, trackReference: 21, type, size: eTubeSize.Standard,
        launched: 0, pos: zero, vel: zero, aim: type === 'cmd' ? { pos: { x: distance, y: 0 }, vel: zero, time: 0 } : direction(),
    });
}

function packet(round: Torpedo, time: number, observedAt = time, speed = 0): RoundInputs
{
    const address = { ownerId: round.ownerId, roundId: round.id, trackNumber: round.trackNumber,
        trackReference: round.trackReference, time, observedAt };
    if (round.type === 'sarh' || round.type === 'dual') return { ...quiet, update: { ...address, angle: 0 } };
    return { ...quiet, update: { ...address, pos: { x: 5000, y: 0 }, vel: { x: 0, y: speed }, rangedAt: observedAt, rangeHeld: true } };
}

function step(round: Torpedo, time: number, dt: number, input = quiet)
{
    round.AdvanceFlight(time, dt);
    return round.Update(time, dt, input, empty, noDraw);
}

for (const dt of [1, 1 / 60])
{
    test.each(TORPEDO_TYPES)('%s departs even if the target supplies all closure, dt ' + dt, type =>
    {
        const { motor, warhead } = TORPEDOES[type];
        const distance = 8000;
        const drift = { x: 12, y: -3 };
        const round = Torpedo.Launch(4, {
            ownerId: 1, launchNumber: 1, trackNumber: 11, trackReference: 21, type, size: eTubeSize.Standard,
            launched: 0, pos: zero, vel: drift, aim: type === 'cmd' ? { pos: { x: distance, y: 0 }, vel: { x: 7, y: -3 }, time: 0 } : direction(),
        });
        const atTime = (t: number) => ({ x: drift.x * t, y: drift.y * t });
        const clearance = ProximityFuse.ArmingRange(warhead.fragmentRadius_km);
        // A slower approach can reach cruise before clearance. The remaining distance is a coast.
        const atFullThrust = Math.sqrt(2 * clearance / motor.accel_kms2);
        const toCruise = motor.cruise_kms / motor.accel_kms2;
        const clearTime = atFullThrust <= toCruise ? atFullThrust : clearance / motor.cruise_kms + toCruise / 2;
        const limit = Math.ceil(clearTime / dt);
        let tick = 0;
        function fly()
        {
            const time = tick * dt;
            const carrier = { id: 1, start: atTime(Math.max(0, time - dt)), end: atTime(time), destroyed: false };
            round.AdvanceFlight(time, dt);
            const inbound = at(2, distance + 7 * time, -3 * time,
                { ...searching(), rcs: 1e8, aspectDependent: false, vel: { x: 7, y: -3 } });
            const beam = type === 'sarh' ? { from: carrier.end, bearing: 0, halfWidth: 0.1, illuminated: inbound.id,
                transmitter: RadarBlueprints.FireControl.fcr200Ku, effectiveness: 1 } : null;
            round.Update(time, dt, { ...quiet, beam, signatures: [inbound] }, { ships: [carrier], objects: [] }, noDraw);
            if (type !== 'cmd') expect(round.homing).toBe(inbound.id);
            tick++;
            return round.pos.x - carrier.end.x;
        }
        expect(fly()).toBe(0);
        expect(round.armed).toBe(false);
        expect(round.deltaVLeft).toBe(motor.deltaV_kms);
        let separation = 0;
        let coastedSafe = false;
        while (!round.armed && tick <= limit)
        {
            separation = fly();
            if (separation < clearance - 1e-8) expect(round.armed).toBe(false);
            if (!round.armed && !round.burning) coastedSafe = true;
        }
        expect(round.armed).toBe(true);
        expect(separation).toBeGreaterThanOrEqual(clearance - 1e-8);
        if (toCruise < atFullThrust)
        {
            expect(round.vel.x - drift.x).toBeCloseTo(motor.cruise_kms, 10);
            expect(coastedSafe).toBe(true);
        }
        else expect(round.vel.x - drift.x).toBeLessThan(motor.cruise_kms);
        expect(round.vel.x - drift.x).toBeCloseTo(motor.deltaV_kms - round.deltaVLeft, 8);
        const left = round.deltaVLeft;
        fly();
        expect(round.deltaVLeft).toBeCloseTo(left, 8);
    });

    test('common drift cannot keep a round burning at cruise, dt ' + dt, () =>
    {
        const motor = TORPEDOES.cmd.motor;
        const drift = { x: 50, y: 0 };
        const velocity = { x: drift.x + motor.cruise_kms, y: 0 };
        const shot = launch('cmd', 8000).Snapshot();
        for (const armed of [false, true])
        {
            const round = Torpedo.Restore({ ...shot, armed, vel: velocity, launchVelocity: drift,
                aim: { ...point(shot.aim), vel: drift }, deltaVLeft: motor.deltaV_kms - motor.cruise_kms });
            const left = round.deltaVLeft;
            round.AdvanceFlight(dt, dt);
            expect(round.vel).toEqual(velocity);
            expect(round.deltaVLeft).toBe(left);
            expect(round.burning).toBe(false);
        }
    });

    test('following the round with the carrier cannot force endless departure thrust, dt ' + dt, () =>
    {
        const motor = TORPEDOES.cmd.motor;
        const state = launch('cmd', 8000).Snapshot();
        const round = Torpedo.Restore({ ...state, vel: { x: motor.cruise_kms, y: 0 },
            deltaVLeft: motor.deltaV_kms - motor.cruise_kms, armed: false });
        const owner = { id: 1, start: zero, end: { x: motor.cruise_kms * dt, y: 0 }, destroyed: false };
        round.AdvanceFlight(dt, dt);
        round.Update(dt, dt, quiet, { ships: [owner], objects: [] }, noDraw);
        expect(round.armed).toBe(false);
        expect(round.burning).toBe(false);
    });

    test('a dry round coasts for ten minutes from depletion and can burst on its last step, dt ' + dt, () =>
    {
        const dryAt = 172;
        const expiry = dryAt + 600;
        const round = Torpedo.Restore({ ...launch('cmd').Snapshot(), dryAt, deltaVLeft: 0, armed: true,
            completedAt: expiry - 2 * dt, vel: { x: 1, y: 0 } });
        expect(step(round, expiry - dt, dt)).toBeNull();
        expect(round.dryAt).toBe(dryAt);
        const crossing = Torpedo.Restore(round.Snapshot());
        expect(step(round, expiry, dt)).toMatchObject({ kind: eRoundEnd.Expired, reason: eDisarmReason.Fuel });

        const target = { x: crossing.pos.x + TORPEDOES.cmd.fuse.proximity_km + dt / 2, y: 0 };
        const scene = { ...empty, ships: [{ id: 2, start: target, end: target, destroyed: false }] };
        crossing.AdvanceFlight(expiry, dt);
        const result = crossing.Update(expiry, dt, quiet, scene, noDraw);
        expect(result?.kind).toBe(eRoundEnd.Burst);
        expect(result?.time).toBeCloseTo(expiry - dt / 2, 9);
    });

    test('a passive track can be acquired, lost and restored while the receiver stays open, dt ' + dt, () =>
    {
        const round = launch('arm');
        const look = { ...quiet, signatures: [at(2, 1000, 0, searching())] };
        step(round, 0, dt);
        expect(round.GuidanceState).toBe(eGuidanceState.Search);
        expect(round.seekerOn).toBe(true);
        expect(round.armed).not.toBe(true);
        step(round, dt, dt, look);
        expect(round.GuidanceState).toBe(eGuidanceState.Track);
        expect(round.armed).toBe(true);
        step(round, 2 * dt, dt);
        expect(round.GuidanceState).toBe(eGuidanceState.Memory);
        expect(round.SourceTime).toBe(dt);
        const copy = Torpedo.Restore(structuredClone(round.Snapshot()));
        expect(copy.GuidanceState).toBe(eGuidanceState.Memory);
        step(copy, 3 * dt, dt, look);
        expect(copy.GuidanceState).toBe(eGuidanceState.Track);
        expect(copy.aim.bearing?.Rate_rad_s).toBeNull();
        expect(copy.seekerOn && copy.armed).toBe(true);
        expect(copy.Outcome).toBeNull();
    });

    test('the ship can support a searching receiver or a command round across scheduled samples, dt ' + dt, () =>
    {
        for (const type of ['cmd', 'sarh'] as const)
        {
            const round = launch(type);
            step(round, 0, dt, packet(round, 0));
            expect(round.GuidanceState).toBe(eGuidanceState.Track);
            expect(round.seekerOn).toBe(type === 'sarh');
            expect(round.HasSeeker).toBe(type === 'sarh');
            step(round, dt, dt, packet(round, dt, 0));
            expect(round.SourceTime).toBe(0);
            expect(round.LastShipUpdate).toBe(dt);
            expect(round.GuidanceState).toBe(eGuidanceState.Track);
            expect(round.aim.acceleration).toBeUndefined();
            step(round, 2 * dt, dt);
            expect(round.GuidanceState).toBe(eGuidanceState.Memory);
            step(round, 3 * dt, dt, packet(round, 3 * dt, 0));
            expect(round.GuidanceState).toBe(eGuidanceState.Memory);
            step(round, 4 * dt, dt, packet(round, 4 * dt));
            expect(round.GuidanceState).toBe(eGuidanceState.Track);
            expect(round.SourceTime).toBe(4 * dt);
            expect(round.aim.acceleration).toBeUndefined();
            step(round, 5 * dt, dt, packet(round, 5 * dt, dt));
            expect(round.SourceTime).toBe(4 * dt);
            expect(round.GuidanceState).toBe(eGuidanceState.Memory);
        }
    });

    test('APN uses the ship observation interval while the link keeps projecting, dt ' + dt, ({ onTestFinished }) =>
    {
        onTestFinished(fitTestRound('cmd', fit => ({ ...fit, law: eGuidanceLaw.Augmented })));
        let round = launch('cmd');
        const acceleration = 0.002;
        const tau = WEAPON_TUNING.guidance.accelerationTau_s;
        const rate = Math.round(1 / dt);
        // The ship observes at 0, 2 and 5 seconds, with the last observation delivered one second late.
        for (let tick = 0; tick <= 7 * rate; tick++)
        {
            const time = tick / rate;
            const observed = time >= 6 ? 5 : time >= 2 ? 2 : 0;
            step(round, time, dt, packet(round, time, observed, acceleration * observed));
            expect(round.SourceTime).toBe(observed);
            expect(round.aim.time).toBe(time);
            if (observed === 0) expect(round.aim.acceleration).toBeUndefined();
            else expect(round.aim.acceleration?.y).toBeCloseTo(acceleration * -Math.expm1(-observed / tau), 12);
            if (tick === 4 * rate) round = Torpedo.Restore(structuredClone(round.Snapshot()));
        }
        step(round, 7 + dt, dt);
        expect(round.GuidanceState).toBe(eGuidanceState.Memory);
        expect(round.aim.acceleration).toBeUndefined();
        step(round, 7 + 2 * dt, dt, packet(round, 7 + 2 * dt, 7, -1));
        expect(round.GuidanceState).toBe(eGuidanceState.Track);
        expect(round.aim.acceleration).toBeUndefined();
    });

    test('radar gets rate only from successive local bearings on one source, dt ' + dt, () =>
    {
        const round = launch('dual');
        const radar = (id: number, speed: number) => ({ ...quiet, signatures: [at(id, 400, 0, { vel: { x: 0, y: speed } })] });
        step(round, 0, dt, packet(round, 0));
        step(round, dt, dt, packet(round, dt, dt, dt));
        expect(round.aim.bearing?.Rate_rad_s).toBeNull();
        round.FollowEcho(round.ownerId, { From: { number: 11, reference: 21 }, To: { number: 12, reference: 22 } });
        step(round, 2 * dt, dt, packet(round, 2 * dt, 2 * dt, -1));
        expect(round.aim.acceleration).toBeUndefined();
        step(round, 3 * dt, dt, { ...radar(2, 2), update: packet(round, 3 * dt).update });
        expect(round.seekerOn).toBe(true);
        expect(round.mode).toBe(eGuidanceMode.Active);
        expect(round.LastSource).toBe(eFixSource.Receiver);
        expect(round.aim.acceleration).toBeUndefined();
        step(round, 4 * dt, dt, radar(2, 2 + dt));
        expect(round.aim.bearing?.Rate_rad_s).toBe(0);
        expect(round.aim).not.toHaveProperty('vel');
        step(round, 5 * dt, dt, radar(3, -2));
        expect(round.homing).toBe(3);
        expect(round.aim.bearing?.Rate_rad_s).toBeNull();
        expect(round.aim.acceleration).toBeUndefined();
        step(round, 6 * dt, dt);
        expect(round.GuidanceState).toBe(eGuidanceState.Memory);
        step(round, 7 * dt, dt, radar(3, 2));
        expect(round.aim.bearing?.Rate_rad_s).toBeNull();
        expect(round.aim.acceleration).toBeUndefined();
    });

    test.each(TORPEDO_TYPES)('%s draws once on the last turn and bursts once, dt ' + dt, type =>
    {
        const initial = launch(type).Snapshot();
        const remaining = TORPEDOES[type].motor.accel_kms2 * dt / 2;
        const round = Torpedo.Restore({ ...initial, armed: true, deltaVLeft: remaining,
            pos: { x: -10, y: 0 }, vel: { x: 20 / dt, y: 1 },
            ...(type === 'cmd' ? { aim: { pos: zero, vel: zero, time: 0 } }
                : { homing: 2, held: true, lastSource: eFixSource.Receiver, guidanceState: eGuidanceState.Track,
                    aim: { time: 0, bearing: { Angle_rad: 0, Rate_rad_s: -0.1, Radial_kms: -20 / dt } } }) });
        const scene = { ...empty, ships: [{ id: 2, start: zero, end: zero, destroyed: false }] };
        const debit = vi.spyOn(PropellantTank.prototype, 'Draw');
        try
        {
            round.AdvanceFlight(dt, dt);
            expect(round.deltaVLeft).toBe(0);
            expect(round.dryAt).toBe(dt);
            expect(round.burning).toBe(true);
            const result = round.Update(dt, dt, quiet, scene, noDraw);
            expect(result?.kind).toBe(eRoundEnd.Burst);
            // The clipped burn is spread over the interval. The burst stops it during the turn.
            const fraction = result!.fraction;
            expect(fraction).toBeGreaterThan(0);
            expect(fraction).toBeLessThan(1);
            expect(Math.hypot(round.vel.x - 20 / dt, round.vel.y - 1)).toBeCloseTo(remaining * fraction, 11);
            expect(round.deltaVLeft).toBeCloseTo(remaining * (1 - fraction), 11);
            expect(round.dryAt).toBeUndefined();
            expect(round.ClaimBurst()).toBe(result);
            expect(round.ClaimBurst()).toBeNull();
            expect(round.Intercept(round.id, dt)).toBeNull();
            expect(() => round.AdvanceFlight(2 * dt, dt)).toThrow();
            expect(debit).toHaveBeenCalledTimes(1);
            expect(round.Outcome).toBe(result);
        }
        finally { debit.mockRestore(); }
    });

    test.each(TORPEDO_TYPES)('%s has the same four-hour limit while searching, dt ' + dt, type =>
    {
        const launched = 73 * dt;
        const expiry = launched + 14_400;
        const state = launch(type, 100_000).Snapshot();
        const round = Torpedo.Restore({ ...state, launched, aim: { ...state.aim, time: launched },
            completedAt: expiry - 2 * dt });
        expect(step(round, expiry - dt, dt)).toBeNull();
        const restored = Torpedo.Restore(round.Snapshot());
        expect(step(restored, expiry, dt)).toMatchObject({
            kind: eRoundEnd.Expired, reason: eDisarmReason.Lifetime, time: expiry,
        });
        expect(restored.deltaVLeft).toBeGreaterThan(0);
    });

    test('a new command cannot reset the launch deadline, dt ' + dt, () =>
    {
        const round = launch('cmd');
        const end = 14_400;
        expect(step(round, end - dt, dt, packet(round, end - dt))).toBeNull();
        expect(step(round, end, dt, packet(round, end))).toMatchObject({
            kind: eRoundEnd.Expired, reason: eDisarmReason.Lifetime,
        });
        expect(round.SourceTime).toBe(end);
    });

    test('the earlier of depletion and launch deadlines controls removal, dt ' + dt, () =>
    {
        const limit = 14_400;
        for (const offset of [-dt, 0, dt])
        {
            const dryAt = limit - 600 + offset;
            const end = Math.min(limit, dryAt + 600);
            const round = Torpedo.Restore({ ...launch('cmd').Snapshot(), dryAt, deltaVLeft: 0,
                completedAt: end - 2 * dt, armed: true, vel: { x: 1, y: 0 } });
            expect(step(round, end - dt, dt)).toBeNull();
            expect(step(round, end, dt)).toMatchObject({
                kind: eRoundEnd.Expired, reason: offset <= 0 ? eDisarmReason.Fuel : eDisarmReason.Lifetime,
            });
        }
    });
}

test('predictions leave the observation clock untouched and memory uses the launch deadline', () =>
{
    const round = launch('cmd');
    step(round, 0, 1, packet(round, 0));
    expect(step(round, 1800, 1, packet(round, 1800, 0))).toBeNull();
    expect(round.SourceTime).toBe(0);
    expect(step(round, 14_399, 1)).toBeNull();
    expect(round.GuidanceState).toBe(eGuidanceState.Memory);
    expect(step(round, 14_400, 1)).toMatchObject({ kind: eRoundEnd.Expired, reason: eDisarmReason.Lifetime });
});

for (const dt of [1, 1 / 60])
{
    test('a SARH with a failed head retains the beam-fed ship channel across a restore, dt ' + dt, () =>
    {
        const blind = Torpedo.Restore({ ...launch('sarh').Snapshot(), FailedComponents: [eTorpedoComponent.Seeker] });
        step(blind, dt, dt, packet(blind, dt));
        expect(blind.GuidanceState).toBe(eGuidanceState.Track);
        expect(blind.mode).toBe(eGuidanceMode.SemiActive);
        expect(blind.NeedsBeam).toBe(false);
        const copy = Torpedo.Restore(blind.Snapshot());
        expect(RoundReadout.Capture(copy)).toEqual(RoundReadout.Capture(blind));
        expect(RoundReadout.Capture(copy).needsIllumination).toBe(true);
        for (const round of [copy, blind])
        {
            step(round, 2 * dt, dt);
            expect(round.GuidanceState).toBe(eGuidanceState.Memory);
            expect(round.mode).toBeNull();
            step(round, 3 * dt, dt, packet(round, 3 * dt));
            expect(round.GuidanceState).toBe(eGuidanceState.Track);
            expect(round.seekerOn).toBe(false);
        }
        expect(copy.Snapshot()).toEqual(blind.Snapshot());
    });

    test('a beam is useful while one guidance path and the computer still work, dt ' + dt, () =>
    {
        const { Computer, Link, Seeker } = eTorpedoComponent;
        for (const faults of [[Seeker], [Link], [Link, Seeker], [Computer]])
        {
            const round = Torpedo.Restore({ ...launch('sarh').Snapshot(), FailedComponents: faults });
            step(round, dt, dt, packet(round, dt));
            const usable = !faults.includes(Computer) && faults.length === 1;
            expect(RoundReadout.Capture(round).needsIllumination).toBe(usable);
        }
    });
}
