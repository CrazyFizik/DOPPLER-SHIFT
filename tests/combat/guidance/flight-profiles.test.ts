import { direction, point } from '../../fixtures/guidance';
import { expect, test } from 'vitest';
import { at, searching } from '../../fixtures/sensors';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { eFixSource, eGuidanceMode, eGuidanceState, eNavigationPhase, eThrustPhase, eTorpedoComponent } from '../../../src/sim/weapons/enums';
import { Torpedo, type RoundInputs } from '../../../src/sim/weapons/torpedo/Torpedo';
import { RoundReadout } from '../../../src/sim/weapons/reports/RoundReadout';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import type { TorpedoType } from '../../../src/sim/weapons/catalog/TorpedoBlueprint';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';

const zero = { x: 0, y: 0 };
const quiet: RoundInputs = { signatures: [], beam: null, update: null };
const carrier = { id: 1, start: zero, end: zero, destroyed: false };
const noDraw = (): never => { throw new Error('Unexpected draw'); };

function launch(type: TorpedoType, x = 8000)
{
    return Torpedo.Launch(11, { ownerId: 1, launchNumber: 1, trackNumber: 3, type, size: eTubeSize.Standard,
        launched: 0, pos: zero, vel: zero, aim: type === 'cmd' ? { pos: { x, y: 0 }, vel: zero, time: 0 } : direction() });
}

function command(time: number, x: number, rangeHeld = true)
{
    return { ...quiet, update: { ownerId: 1, roundId: 11, trackNumber: 3, pos: { x, y: 0 }, vel: zero,
        time, observedAt: time, rangedAt: rangeHeld ? time : 0, rangeHeld } };
}

function step(round: Torpedo, time: number, dt: number, inputs = quiet)
{
    round.AdvanceFlight(time, dt);
    expect(round.Update(time, dt, inputs, { ships: [carrier], objects: [] }, noDraw)).toBeNull();
}

for (const dt of [1, 1 / 60])
{
    test('the launch, receiver, fuse and drive follow independent events, dt ' + dt, () =>
    {
        const round = launch('dual', 400);
        expect(round.armed).toBe(false);
        expect(round.NavigationPhase).toBe(eNavigationPhase.Initial);
        expect(round.ThrustPhase).toBe(eThrustPhase.Coast);
        const radar = { ...quiet, signatures: [at(2, 400, 0)] };
        step(round, 0, dt, radar);
        expect(round.SeekerState).toBe(eGuidanceState.Track);
        expect(round.NavigationPhase).toBe(eNavigationPhase.Initial);
        expect(round.deltaVLeft).toBe(TORPEDOES.dual.motor.deltaV_kms);
        step(round, dt, dt, radar);
        expect(round.armed).toBe(false);
        expect(round.ThrustPhase).toBe(eThrustPhase.Boost);
        const clear = Torpedo.Restore({ ...round.Snapshot(), pos: { x: 150, y: 0 } });
        step(clear, 2 * dt, dt, radar);
        expect(clear.armed).toBe(true);
        expect(clear.NavigationPhase).toBe(eNavigationPhase.Terminal);
        expect(clear.ThrustPhase).toBe(eThrustPhase.Boost);
        expect(clear.LastSource).toBe(eFixSource.Receiver);
        step(clear, 3 * dt, dt, { ...quiet, update: { ownerId: 1, roundId: 11, trackNumber: 3,
            angle: 0, time: 3 * dt, observedAt: 3 * dt } });
        expect(clear.SeekerState).toBe(eGuidanceState.Memory);
        expect(clear.GuidanceState).toBe(eGuidanceState.Track);
        expect(clear.LastSource).toBe(eFixSource.Ship);
        expect(clear.NavigationPhase).toBe(eNavigationPhase.Terminal);
        expect(clear.ThrustPhase).toBe(eThrustPhase.Sprint);
        expect(clear.armed).toBe(true);
    });

    test('an open search cannot start a sprint but a fresh local bearing can, dt ' + dt, () =>
    {
        const search = Torpedo.Restore({ ...launch('sarh', 800).Snapshot(), armed: true });
        step(search, dt, dt);
        expect(search.SeekerState).toBe(eGuidanceState.Search);
        expect(search.NavigationPhase).toBe(eNavigationPhase.Midcourse);
        const passive = Torpedo.Restore({ ...launch('arm').Snapshot(), armed: true });
        step(passive, dt, dt, { ...quiet, signatures: [at(2, 100, 0, searching())] });
        expect(passive.SeekerState).toBe(eGuidanceState.Track);
        expect(passive.RangedAt).toBeNull();
        expect(passive.NavigationPhase).toBe(eNavigationPhase.Terminal);
    });

    test('close at zero closure waits, then a new local fix can start the burn, dt ' + dt, () =>
    {
        const signal = { ...quiet, signatures: [at(2, 100, 0)] };
        const round = Torpedo.Restore({ ...launch('dual').Snapshot(), armed: true });
        step(round, 0, dt, signal);
        expect(round.homing).toBe(2);
        expect(round.aim.bearing?.Radial_kms).toBeCloseTo(0);
        expect(round.NavigationPhase).toBe(eNavigationPhase.Midcourse);
        const copy = Torpedo.Restore(structuredClone(round.Snapshot()));
        for (const current of [round, copy])
        {
            step(current, dt, dt, signal);
            expect(current.NavigationPhase).toBe(eNavigationPhase.Terminal);
            expect(current.ThrustPhase).toBe(eThrustPhase.Boost);
        }
        expect(round.Snapshot()).toEqual(copy.Snapshot());
    });

    test('a failed motor, failed computer or empty tank prevents commitment, dt ' + dt, () =>
    {
        const state = { ...launch('dual').Snapshot(), armed: true, vel: { x: 4, y: 0 } };
        for (const fault of [{ FailedComponents: [eTorpedoComponent.Motor] },
            { FailedComponents: [eTorpedoComponent.Computer] }, { deltaVLeft: 0, dryAt: 0 }])
        {
            const round = Torpedo.Restore({ ...state, ...fault });
            const signal = { ...quiet, signatures: [at(2, 100, 0)] };
            step(round, 0, dt, signal);
            step(round, dt, dt, signal);
            expect(round.homing).toBe(2);
            expect(round.NavigationPhase).toBe(eNavigationPhase.Midcourse);
            expect(round.burning).toBe(false);
        }
    });

    test('loss holds the last terminal direction even through a new ship cue and a clipped last tick, dt ' + dt, () =>
    {
        const spec = TORPEDOES.dual;
        const tick = spec.motor.accel_kms2 * dt;
        const left = 2.5 * tick;
        const speed = spec.motor.cruise_kms;
        const state = { ...launch('dual').Snapshot(), armed: true, deltaVLeft: left, vel: { x: speed, y: 0 } };
        const round = Torpedo.Restore(state);
        // Only a radio signature is present. The physical fuse scene is empty.
        step(round, 0, dt, { ...quiet, signatures: [at(2, spec.fuse.proximity_km + speed * dt, 0)] });
        expect(round.NavigationPhase).toBe(eNavigationPhase.Terminal);
        expect(round.deltaVLeft).toBe(left);
        step(round, dt, dt, { ...quiet, update: { ownerId: 1, roundId: 11, trackNumber: 3,
            angle: Math.PI / 2, time: dt, observedAt: dt } });
        expect(round.LastSource).toBe(eFixSource.Ship);
        const copy = Torpedo.Restore(structuredClone(round.Snapshot()));
        for (const current of [round, copy])
        {
            step(current, 2 * dt, dt);
            expect(current.deltaVLeft).toBeCloseTo(0.5 * tick, 12);
            step(current, 3 * dt, dt);
            expect(current.Throttle).toBeCloseTo(0.5, 10);
            expect(current.ThrustPhase).toBe(eThrustPhase.Sprint);
            expect(current.vel.x).toBeCloseTo(speed + left, 12);
            expect(current.vel.y).toBe(0);
            expect(current.deltaVLeft).toBe(0);
            step(current, 4 * dt, dt);
            expect(current.ThrustPhase).toBe(eThrustPhase.Coast);
            expect(current.NavigationPhase).toBe(eNavigationPhase.Terminal);
            expect(current.burning).toBe(false);
        }
        expect(round.Snapshot()).toEqual(copy.Snapshot());
    });

    test('a CMD point exactly on the round cannot cancel a committed burn, dt ' + dt, () =>
    {
        const state = launch('cmd').Snapshot();
        const round = Torpedo.Restore({ ...state, armed: true, terminalBearing_rad: Math.PI / 2,
            guidanceState: eGuidanceState.Track, lastSource: eFixSource.Ship, held: true,
            aim: { pos: zero, vel: zero, time: 0 }, rangedAt: 0, rangeHeld: true });
        round.AdvanceFlight(dt, dt);
        expect(round.ThrustPhase).toBe(eThrustPhase.Sprint);
        expect(round.vel.x).toBeCloseTo(0, 12);
        expect(round.vel.y).toBeCloseTo(dt * TORPEDOES.cmd.motor.accel_kms2, 12);
    });

    test('CMD stays committed through the loss of range and coasts when dry, dt ' + dt, () =>
    {
        const x = WEAPON_TUNING.guidance.pastCheck_km / 2;
        const seed = launch('cmd', x).Snapshot();
        const pass = Torpedo.Restore({ ...seed, armed: true, vel: { x: 5, y: 0 }, deltaVLeft: 2 });
        step(pass, dt, dt, command(dt, x));
        expect(pass.HasSeeker).toBe(false);
        expect(pass.NavigationPhase).toBe(eNavigationPhase.Terminal);
        step(pass, 2 * dt, dt, command(2 * dt, x));
        expect(pass.ThrustPhase).toBe(eThrustPhase.Sprint);
        const snapshot = pass.Snapshot();
        const saved = Torpedo.Restore(structuredClone(snapshot));
        expect(RoundReadout.Capture(saved)).toEqual(RoundReadout.Capture(pass));
        for (const current of [pass, saved])
        {
            step(current, 3 * dt, dt, command(3 * dt, x, false));
            expect(current.NavigationPhase).toBe(eNavigationPhase.Terminal);
            expect(current.ThrustPhase).toBe(eThrustPhase.Sprint);
            step(current, 4 * dt, dt, command(4 * dt, x, false));
            expect(current.ThrustPhase).toBe(eThrustPhase.Sprint);
            expect(current.burning).toBe(true);
        }
        expect(saved.Snapshot()).toEqual(pass.Snapshot());
        const dry = Torpedo.Restore({ ...snapshot, deltaVLeft: 0, dryAt: 2 * dt });
        step(dry, 3 * dt, dt, command(3 * dt, x));
        expect(dry.ThrustPhase).toBe(eThrustPhase.Coast);
        expect(dry.NavigationPhase).toBe(eNavigationPhase.Terminal);
        expect(dry.armed).toBe(true);
    });

    test('a saturated correction has no spare boost and ignores the previous drive label, dt ' + dt, () =>
    {
        const state = launch('cmd').Snapshot();
        const outputs = Object.values(eThrustPhase).map(thrustPhase =>
        {
            const round = Torpedo.Restore({ ...state, thrustPhase, armed: true, vel: { x: 1, y: 0 },
                deltaVLeft: state.deltaVLeft - 1, aim: { ...point(state.aim), vel: { x: 0, y: 3 } } });
            step(round, dt, dt, command(dt, 8000));
            expect(round.Throttle).toBeCloseTo(1, 12);
            expect(round.ThrustPhase).toBe(eThrustPhase.Coast);
            expect(round.vel.y).toBeGreaterThan(0);
            return round.Snapshot();
        });
        for (const snapshot of outputs) expect(snapshot).toEqual(outputs[0]);
    });

    test('a course correction can burn during forward coast and boost can resume, dt ' + dt, () =>
    {
        const shot = launch('cmd');
        const round = Torpedo.Restore({ ...shot.Snapshot(), armed: true, vel: { x: 5, y: 0 }, deltaVLeft: shot.deltaVLeft - 5 });
        const turn = command(dt, 8000);
        turn.update.vel = { x: 0, y: 0.1 };
        step(round, dt, dt, turn);
        expect(round.burning).toBe(false);
        const running = command(2 * dt, 8000);
        // Match the round's forward speed so closure falls below any fitted cruise reference.
        running.update.vel = { x: round.vel.x, y: 0 };
        step(round, 2 * dt, dt, running);
        expect(round.ThrustPhase).toBe(eThrustPhase.Coast);
        expect(round.burning).toBe(true);
        expect(round.vel.y).toBeGreaterThan(0);
        step(round, 3 * dt, dt, command(3 * dt, 8000));
        expect(round.ThrustPhase).toBe(eThrustPhase.Boost);
        expect(round.NavigationPhase).toBe(eNavigationPhase.Midcourse);
        expect(round.mode).toBe(eGuidanceMode.Command);
    });
}

test('invalid propulsion history cannot enter a restored flight', () =>
{
    expect(() => Torpedo.Restore({ ...launch('cmd').Snapshot(), thrustPhase: 'bad' as eThrustPhase })).toThrow(/phase/i);
});
