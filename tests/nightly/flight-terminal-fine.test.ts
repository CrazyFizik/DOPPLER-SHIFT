import { expect, test } from 'vitest';
import { SHIPS } from '../../src/sim/blueprints';
import { eFlightModelId, eOrderStatus, ePilotKind } from '../../src/sim/flight/enums';
import { atGoal, tolerances } from '../../src/sim/flight/flightPilot';
import {
    addRoutePoint, cloneHelm, createFlightState, flightWorldView, goToPoint, setFlightStep, stepFlightState,
} from '../../src/sim/ship/flightState';
import { length, sub, vec } from '../../src/sim/vec';

// A sub-milliradian transverse error on the penultimate sample can require
// another complete slew when that sample is integrated at the wrong bearing.
const flights = [
    {
        model: eFlightModelId.M5, heading: -152.39009326323867, fuel: 0.8499949754215776,
        velocity: vec(-0.0477730231359601, -0.1552674111444503),
        via: vec(-3362.389683679226, -3346.1829547164352), end: vec(-1081.2588570053845, -2689.3021973576665),
    },
    {
        model: eFlightModelId.M6, heading: -131.5554473362863, fuel: 0.7488967091776431,
        velocity: vec(0.47317776363343, 0.4530799079220742),
        via: vec(286.3099507037824, 1401.858901537377), end: vec(-975.6075276205935, 2362.313327908312),
    },
];

test.each(flights)('$model meets the rest condition on entering the fine-step endpoint window', sample =>
{
    const helm = createFlightState(sample.model, ePilotKind.BangBang, undefined, SHIPS.bogatyr);
    const dt = 1 / 60;
    setFlightStep(helm, dt);
    helm.s.heading = sample.heading / (180 / Math.PI);
    helm.s.vel = sample.velocity;
    helm.s.propellant *= sample.fuel;
    const goal = { pos: sample.end };
    goToPoint(helm, sample.via);
    addRoutePoint(helm, goal.pos);
    let copy = null;
    for (let i = 0; i < 10_000 / dt; i++)
    {
        stepFlightState(helm);
        if (helm.route!.index !== 1) continue;
        const view = helm.flight.view(helm.s);
        const tol = tolerances(view, goal, dt);
        if (length(sub(view.pos, goal.pos)) > tol.pos) continue;
        if (length(view.vel) > tol.vel)
        {
            copy = cloneHelm(helm);
            continue;
        }
        expect(length(view.vel)).toBe(0);
        expect(atGoal(view, goal, dt)).toBe(true);
        if (copy && copy.tick + 1 === helm.tick)
        {
            stepFlightState(copy);
            expect(copy.s).toEqual(helm.s);
        }
        stepFlightState(helm);
        expect(flightWorldView(helm, null).status).toBe(eOrderStatus.Done);
        return;
    }
    throw new Error('The terminal window was never reached');
});
