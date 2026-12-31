import { expect, test } from 'vitest';
import { SHIPS, type ShipBlueprint } from '../src/sim/blueprints';
import { eFlightModelId, eOrderStatus, ePilotKind } from '../src/sim/flight/enums';
import { atGoal, tolerances } from '../src/sim/flight/flightPilot';
import { halfTurnTicks } from '../src/sim/flight/installed';
import { createFlightState, flightWorldView, goToPoint, setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import { vec } from '../src/sim/vec';

function closing(model: eFlightModelId, hull: ShipBlueprint)
{
    const ship = createFlightState(model, ePilotKind.Zem, undefined, hull);
    setFlightStep(ship, 1);
    ship.s.heading = Math.PI;
    ship.s.vel = vec(1, 0);
    return ship;
}

for (const model of [eFlightModelId.M7, eFlightModelId.M8])
{
    test.each(Object.values(SHIPS))(model + ' $id uses the main drive when both GO TO plans require a return', hull =>
    {
        const ship = closing(model, hull);
        const view = ship.flight.view(ship.s);
        // Half the continuous braking distance. Even with an aligned main
        // engine and translation jets there is too little room to stop.
        const distance = 1 / (4 * view.accel);
        const goal = { pos: vec(distance, 0) };
        const near = { pos: vec(distance, 0.001) };
        const quote = ship.flight.estimate(ship.s, goal, ship.dt);
        const offset = ship.flight.estimate(ship.s, near, ship.dt);
        // A more demanding affine return all the way to the starting point
        // takes 4v/a without slew. Allow a full flip for each burn.
        const budget = Math.ceil(4 * ship.s.vel.x / view.accel) + 2 * halfTurnTicks(ship.flight, ship.s, ship.dt);
        expect(quote.ticks).toBeLessThanOrEqual(budget);
        // A metre of lateral displacement must not be needed to enable a flip.
        expect(quote.ticks).toBeLessThanOrEqual(offset.ticks + 1);
        goToPoint(ship, goal.pos);
        let furthest = 0;
        let peakMain = 0;
        for (let i = 0; i <= quote.ticks; i++)
        {
            stepFlightState(ship);
            furthest = Math.max(furthest, ship.s.pos.x);
            peakMain = Math.max(peakMain, ship.thrust);
        }
        expect(furthest).toBeGreaterThan(distance);
        expect(peakMain).toBeGreaterThan(0);
        expect(ship.s.propellant).toBeGreaterThan(0);
        expect(atGoal(ship.flight.view(ship.s), goal, ship.dt)).toBe(true);
        expect(ship.s.vel).toEqual(vec(0, 0));
        expect(flightWorldView(ship, null).status).toBe(eOrderStatus.Done);
    });

    test.each(Object.values(SHIPS))(model + ' $id retains a direct stop when the uniform approach fits', hull =>
    {
        const ship = closing(model, hull);
        const view = ship.flight.view(ship.s);
        // A known feasible SIE reference with one equal braking impulse per step.
        const ticks = Math.ceil(1 / view.accel) + 1;
        const goal = { pos: vec((ticks - 1) / 2, 0) };
        const tolerance = tolerances(view, goal, ship.dt);
        goToPoint(ship, goal.pos);
        let furthest = 0;
        for (let i = 0; i <= ticks; i++)
        {
            stepFlightState(ship);
            furthest = Math.max(furthest, ship.s.pos.x);
        }
        expect(furthest - goal.pos.x).toBeLessThanOrEqual(tolerance.pos);
        expect(ship.s.vel).toEqual(vec(0, 0));
        expect(flightWorldView(ship, null).status).toBe(eOrderStatus.Done);
    });
}
