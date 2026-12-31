import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import { atGoal } from '../src/sim/flight/flightPilot';
import { PILOT_KINDS } from '../src/sim/flight/installed';
import {
    cloneHelm, createFlightState, goToPoint, orderRendezvous, setFlightEffectiveness,
    setFlightStep, stepFlightState,
} from '../src/sim/ship/flightState';
import { vec } from '../src/sim/vec';

const models = [eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8] as const;

function opportunity(model: typeof models[number], pilot: ePilotKind, dt: number, moving: boolean, spinSign: number, offset = 0)
{
    const helm = createFlightState(model, pilot, undefined, SHIPS.burevestnik);
    setFlightStep(helm, dt);
    setFlightEffectiveness(helm, 1, 0);
    const drive = helm.flight.propulsion;
    if (!('maxTurnRate' in drive)) throw new Error('Expected an axial ship');
    const spin = spinSign * drive.maxTurnRate / 2;
    const speed = drive.accelNow(helm.s.propellant) * dt / 2;
    const wait = 10;
    // At entry to tick 11 the nose passes +x. A half-throttle impulse then
    // matches the endpoint velocity before SIE drifts at that same velocity.
    const x = -wait * dt * speed;
    const vel = vec(moving ? speed : 0, 0);
    helm.s.heading = -wait * spin * dt + offset;
    helm.s.angVel = spin;
    helm.s.vel = vec(moving ? 0 : -speed, 0);
    if (moving) orderRendezvous(helm, vec(x, 0), vel);
    else goToPoint(helm, vec(x, 0));
    const fuel = helm.s.propellant;
    for (let i = 0; i < wait; i++) stepFlightState(helm);
    expect(helm.s.propellant).toBe(fuel);
    return { helm, spin, speed, vel, x, wait };
}

for (const model of models)
{
    test.each(PILOT_KINDS)(model + ' %s can capture a point on a passive spin without resetting the order', pilot =>
    {
        for (const dt of [1, 1 / 60]) for (const moving of [false, true]) for (const sign of [-1, 1])
        {
            const { helm, spin, vel, x, wait } = opportunity(model, pilot, dt, moving, sign);
            const point = (tick: number) => ({ pos: vec(x + tick * dt * vel.x, 0), vel });
            const copy = cloneHelm(helm);
            const quote = helm.flight.estimate(helm.s, point(wait), dt);
            stepFlightState(helm);
            stepFlightState(copy);
            expect(helm.s).toEqual(copy.s);
            expect(helm.thrust).toBeCloseTo(0.5, 10);
            expect(helm.s.angVel).toBe(spin);
            expect(atGoal(helm.flight.view(helm.s), point(wait + 1), dt)).toBe(true);
            expect(quote.ticks).toBe(1);
            const fuel = helm.s.propellant;
            stepFlightState(helm);
            expect(helm.s.propellant).toBe(fuel);
        }
    });

    test.each([ePilotKind.Zem, ePilotKind.BangBang])(model + ' %s cannot certify a pulse on the wrong bearing', pilot =>
    {
        const { helm, x } = opportunity(model, pilot, 1, false, 1, Math.PI / 360);
        const goal = { pos: vec(x, 0) };
        expect(helm.flight.estimate(helm.s, goal, 1).ticks).not.toBe(1);
        stepFlightState(helm);
        expect(atGoal(helm.flight.view(helm.s), goal, 1)).toBe(false);
    });
}
