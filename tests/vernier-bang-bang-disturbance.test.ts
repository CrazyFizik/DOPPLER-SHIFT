import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { eFlightModelId, eOrderStatus, ePilotKind } from '../src/sim/flight/enums';
import { atGoal } from '../src/sim/flight/flightPilot';
import { VernierFlight } from '../src/sim/flight/installedVernier';
import { addRoutePoint, cloneHelm, createFlightState, flightWorldView, goToPoint, setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import { length, sub, vec } from '../src/sim/vec';

const via = vec(2549.2492813939034, -3870.4734387621093);
const destination = vec(4481.327904295986, -5643.791510271177);

function departure(model: eFlightModelId)
{
    const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.herald);
    setFlightStep(helm, 1);
    helm.s.heading = -103.6055620573461 / (180 / Math.PI);
    helm.s.vel = vec(0.3701238101348281, -0.42886735242791474);
    helm.s.propellant *= 0.8853344068862498;
    goToPoint(helm, via);
    addRoutePoint(helm, destination);
    for (let i = 0; i < 5; i++) stepFlightState(helm);
    return helm;
}

for (const model of [eFlightModelId.M7, eFlightModelId.M8])
{
    test(model + ' prices a new transfer with the main drive after a missed one-tick stop', () =>
    {
        const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.herald);
        const flight = helm.flight;
        if (!(flight instanceof VernierFlight)) throw new Error('Expected vernier propulsion');
        const goal = { pos: vec(0, 0) };
        const half = flight.propulsion.accelNow(helm.s.propellant) / 2;
        const entry = flight.view({ ...helm.s, heading: 0, vel: vec(-half, 0) });
        // Exercise the stand-alone pilot with no actuator continuity record.
        const request = flight.pilot.steer(entry, goal, 1);
        expect(request.accel.x).toBeCloseTo(entry.accel / 2, 12);
        expect(flight.pilot.ticksLeft).toBe(0);
        const displaced = flight.view({ ...helm.s, pos: vec(-600, 0), vel: vec(0.2, -0.1) });
        const quote = flight.pilot.estimate(displaced, goal, 1);
        expect(Number.isFinite(quote.ticks)).toBe(true);
        flight.pilot.steer(displaced, goal, 1);
        expect(flight.pilot.ticksLeft).toBeLessThanOrEqual(quote.ticks);
    });

    test.each([0.002, 0.2])(model + ' renews a disrupted transfer after an unannounced %s km/s along x', change =>
    {
        const helm = departure(model);
        const elapsed = helm.tick;
        const initialFuel = helm.s.propellant;
        const goal = helm.route!.legOrder!.goal;
        const forecast = cloneHelm(helm);
        const control = cloneHelm(helm);
        // Mutate the measured velocity in place, as well as applying it to an independent copy.
        helm.s.vel.x += change;
        helm.s.vel.y -= change / 2;
        forecast.s.vel = { ...helm.s.vel };
        const reference = helm.flight.estimate(helm.s, goal, helm.dt);
        expect(Number.isFinite(reference.ticks)).toBe(true);
        stepFlightState(helm);
        stepFlightState(forecast);
        stepFlightState(control);
        expect(helm.s).toEqual(forecast.s);
        expect(helm.route!.legOrder!.goal).toEqual(goal);
        expect(helm.s.vel).not.toEqual(control.s.vel);

        let crossed = false;
        // The first full-authority estimate gives the scale of this two-leg trip.
        const horizon = elapsed + 4 * reference.ticks;
        let longest = 0;
        while (helm.tick < horizon && flightWorldView(helm, null).status !== eOrderStatus.Done)
        {
            if (!crossed && atGoal(helm.flight.view(helm.s), goal, helm.dt)) crossed = true;
            longest = Math.max(longest, helm.flight.pilot.ticksLeft);
            stepFlightState(helm);
        }
        expect(longest).toBeLessThan(horizon);
        expect(crossed).toBe(true);
        expect(helm.route!.index).toBe(1);
        expect(flightWorldView(helm, null).status).toBe(eOrderStatus.Done);
        expect(length(sub(helm.s.pos, destination))).toBeLessThan(0.001);
        expect(helm.s.vel).toEqual(vec(0, 0));
        expect(helm.s.angVel).toBe(0);
        expect(helm.s.propellant).toBeGreaterThan(0);
        expect(helm.s.propellant).toBeLessThan(initialFuel);
    });
}
