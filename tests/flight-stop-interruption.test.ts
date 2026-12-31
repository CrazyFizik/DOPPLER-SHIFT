import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { eFlightModelId, eOrderStatus } from '../src/sim/flight/enums';
import { atGoal } from '../src/sim/flight/flightPilot';
import { PILOT_KINDS } from '../src/sim/flight/installed';
import {
    cloneHelm, createFlightState, flightWorldView, goToPoint, orderStop, setFlightStep, stepFlightState,
    type FlightState,
} from '../src/sim/ship/flightState';
import { vec } from '../src/sim/vec';

function advance(helm: FlightState, steps: number): void
{
    for (let i = 0; i < steps; i++) stepFlightState(helm);
}

for (const model of Object.values(eFlightModelId))
{
    test.each(PILOT_KINDS)(model + ' %s accepts cancellation of the velocity but keeps a plotted destination', pilot =>
    {
        const helm = createFlightState(model, pilot, undefined, SHIPS.burevestnik);
        setFlightStep(helm, 1);
        helm.s.pos = vec(1000, -500);
        helm.s.vel = vec(2, 0);
        helm.s.heading = Math.PI;
        orderStop(helm);
        advance(helm, 10);
        const plotted = cloneHelm(helm);
        const point = helm.route?.points[0] ?? vec(helm.s.pos.x + 200, helm.s.pos.y);
        goToPoint(plotted, { ...point });

        // An external impulse cancels all remaining velocity in place.
        // No drive setting or order changes. Only GO TO still has work.
        const position = { ...helm.s.pos };
        const fuel = helm.s.propellant;
        expect(helm.s.vel.x).toBeGreaterThan(0);
        helm.s.vel.x = 0;
        helm.s.vel.y = 0;
        plotted.s.vel = vec(0, 0);
        advance(helm, 120);
        expect(helm.s.pos).toEqual(position);
        expect(helm.s.vel).toEqual(vec(0, 0));
        expect(helm.s.propellant).toBe(fuel);
        expect(flightWorldView(helm, null).status).toBe(eOrderStatus.Done);

        advance(plotted, 800);
        expect(plotted.route?.points[0]).toEqual(point);
        expect(atGoal(plotted.flight.view(plotted.s), { pos: point }, plotted.dt)).toBe(true);
        expect(plotted.s.vel).toEqual(vec(0, 0));
        expect(flightWorldView(plotted, null).status).toBe(eOrderStatus.Done);
    });

    test.each(PILOT_KINDS)(model + ' %s resumes a disrupted STOP from the delivered state', pilot =>
    {
        const helm = createFlightState(model, pilot, undefined, SHIPS.burevestnik);
        setFlightStep(helm, 1);
        helm.s.heading = Math.PI;
        helm.s.vel = vec(2, 0);
        orderStop(helm);
        advance(helm, 10);
        const unaffected = cloneHelm(helm);
        const oldPoint = unaffected.route?.points[0];
        helm.s.vel.y += 0.5;
        const replotted = cloneHelm(helm);
        orderStop(replotted);

        stepFlightState(helm);
        stepFlightState(replotted);
        expect(helm.route?.points).toEqual(replotted.route?.points);
        expect(helm.route?.brake).toEqual(replotted.route?.brake);
        expect(helm.s).toEqual(replotted.s);
        advance(helm, 800);
        advance(replotted, 800);
        expect(helm.s).toEqual(replotted.s);
        expect(helm.s.vel).toEqual(vec(0, 0));
        expect(flightWorldView(helm, null).status).toBe(eOrderStatus.Done);
        advance(unaffected, 800);
        if (oldPoint) expect(unaffected.s.pos.x).toBeCloseTo(oldPoint.x, 6);
        expect(unaffected.s.pos.y).toBeCloseTo(0, 6);
    });
}
