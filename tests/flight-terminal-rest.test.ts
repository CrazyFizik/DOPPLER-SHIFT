import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { eFlightModelId, eOrderStatus, ePilotKind } from '../src/sim/flight/enums';
import { atGoal, tolerances } from '../src/sim/flight/flightPilot';
import { PILOT_KINDS } from '../src/sim/flight/installed';
import {
    addRoutePoint, createFlightState, flightWorldView, goToPoint, setFlightEffectiveness,
    setFlightStep, stepFlightState,
} from '../src/sim/ship/flightState';
import { length, sub, vec } from '../src/sim/vec';

for (const model of [eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8])
{
    test.each(PILOT_KINDS)(model + ' %s waits for available angular damping at a final stop', pilot =>
    {
        const helm = createFlightState(model, pilot);
        const dt = 1 / 60;
        setFlightStep(helm, dt);
        const drive = helm.flight.propulsion;
        if (!('angularAccelNow' in drive)) throw new Error('Expected inertial steering');
        helm.s.angVel = 3.5 * drive.angularAccelNow(helm.s.propellant) * dt;
        goToPoint(helm, helm.s.pos);
        stepFlightState(helm);
        expect(helm.s.angVel).toBeGreaterThan(0);
        expect(flightWorldView(helm, null).status).toBe(eOrderStatus.Active);
        for (let i = 0; i < 4; i++) stepFlightState(helm);
        expect(helm.s.angVel).toBe(0);
        expect(flightWorldView(helm, null).status).toBe(eOrderStatus.Done);
    });

    test(model + ' does not wait for torque a disabled actuator cannot supply', () =>
    {
        const helm = createFlightState(model, ePilotKind.BangBang);
        setFlightEffectiveness(helm, 1, 0);
        helm.s.angVel = 0.01;
        goToPoint(helm, helm.s.pos);
        stepFlightState(helm);
        expect(helm.s.angVel).toBe(0.01);
        expect(flightWorldView(helm, null).status).toBe(eOrderStatus.Done);
    });
}

test.each([eFlightModelId.M3, eFlightModelId.M4])('%s comes to rest on the final burn of a right-angle transfer', model =>
{
    const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.sentinel);
    setFlightStep(helm, 1);
    helm.s.heading = Math.PI / 2;
    const goal = { pos: vec(2800, 2800) };
    goToPoint(helm, vec(2800, 0));
    addRoutePoint(helm, goal.pos);
    for (let i = 0; i < 6000; i++)
    {
        stepFlightState(helm);
        if (helm.route!.index !== 1) continue;
        const view = helm.flight.view(helm.s);
        const tol = tolerances(view, goal, 1);
        if (length(sub(view.pos, goal.pos)) > tol.pos || length(view.vel) > tol.vel) continue;
        expect(length(view.vel)).toBe(0);
        expect(atGoal(view, goal, 1)).toBe(true);
        const heading = helm.s.heading;
        const fuel = helm.s.propellant;
        for (let tick = 0; tick < 10; tick++) stepFlightState(helm);
        expect(helm.s.heading).toBe(heading);
        expect(helm.s.propellant).toBe(fuel);
        expect(flightWorldView(helm, null).status).toBe(eOrderStatus.Done);
        return;
    }
    throw new Error('Failed to enter the terminal window');
});
