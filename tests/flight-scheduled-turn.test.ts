import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { attitudeAlignsIn, attitudeCoastTicks, attitudeStep } from '../src/sim/flight/attitude';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import { brakeAlignmentTicks } from '../src/sim/flight/installed';
import { VernierFlight } from '../src/sim/flight/installedVernier';
import { vernierBurnPlan } from '../src/sim/flight/vernier/twoBurns';
import { createFlightState, goToPoint, setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import { fromAngle, vec, wrapAngle } from '../src/sim/vec';

const radians = (degrees: number) => degrees * Math.PI / 180;

test.each([eFlightModelId.M7, eFlightModelId.M8])('%s an extended quarter turn never countersteers past the bearing', model =>
{
    const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
    const flight = helm.flight;
    if (!(flight instanceof VernierFlight)) throw new Error('Expected vernier propulsion');
    const drive = flight.propulsion;
    for (const dt of [1, 1 / 60]) for (const sign of [-1, 1])
    {
        let state = { ...helm.s, heading: sign * radians(150) };
        const target = wrapAngle(state.heading + sign * Math.PI / 2);
        const limits = { accel: drive.angularAccelNow(state.propellant), rate: drive.maxTurnRate, positionWeight: 1 };
        const steps = 2 * (1 + attitudeCoastTicks(state.heading, 0, target, 0, limits, dt));
        let reverse = 0;
        let variation = 0;
        let peak = 0;
        for (let remaining = steps; remaining > 0; remaining--)
        {
            const next = drive.step(state, { accel: vec(0, 0), targetHeading: target, spin: 0, pointingTicks: remaining }, dt).state;
            reverse += Math.max(0, -sign * wrapAngle(next.heading - state.heading));
            variation += Math.abs(next.angVel - state.angVel);
            peak = Math.max(peak, Math.abs(next.angVel));
            state = next;
        }
        expect(reverse).toBeLessThan(1e-10);
        expect(wrapAngle(state.heading - target)).toBeCloseTo(0, 10);
        expect(state.angVel).toBeCloseTo(0, 9);
        expect(variation).toBeCloseTo(2 * peak, 8);
        expect(state.propellant).toBeLessThan(helm.s.propellant);
    }
});

test.each([0.5, 1])('the first sample of a feasible ramp, coast and brake is stable under replanning with weight %s', weight =>
{
    // Construct the reference by enumerating its actual samples. The entry,
    // constant middle and required exit rates may differ in sign or magnitude.
    const limits = { accel: 0.03, rate: 0.12, positionWeight: weight };
    const dt = 0.5;
    for (const sign of [-1, 1]) for (const [initial, level, exit] of [
        [0, 0.042, 0], [0.034, 0.062, 0.011], [0.076, 0.019, 0.042],
        [-0.019, 0.028, 0.022], [0.018, 0.072, -0.016], [0.08, 0.054, 0.022],
    ])
    {
        const rates: number[] = [];
        const count = 40;
        const step = limits.accel * dt;
        for (let i = 0; i <= count; i++)
        {
            const min = Math.max(initial - i * step, exit - (count - i) * step, -limits.rate);
            const max = Math.min(initial + i * step, exit + (count - i) * step, limits.rate);
            rates.push(sign * Math.max(min, Math.min(max, level)));
        }
        let target = 0;
        for (let i = 1; i <= count; i++) target += dt * ((1 - weight) * rates[i - 1] + weight * rates[i]);
        expect(attitudeAlignsIn(0, rates[0], target, rates[count], count - 1, limits, dt)).toBe(true);
        let heading = 0;
        let spin = rates[0];
        for (let i = 1; i <= count; i++)
        {
            const tick = attitudeStep(heading, spin, target, rates[count], limits, dt, count - i);
            heading += tick.turn;
            spin = tick.angVel;
            expect(spin).toBeCloseTo(rates[i], 10);
        }
        expect(heading).toBeCloseTo(target, 12);
    }
});

for (const model of [eFlightModelId.M7, eFlightModelId.M8])
{
    test(model + ' needs no pointing delay at the start or split of an aligned two-burn brake', () =>
    {
        const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
        const flight = helm.flight;
        if (!(flight instanceof VernierFlight)) throw new Error('Expected vernier propulsion');
        const view = flight.view({ ...helm.s, heading: 0, angVel: 0 });
        // A constant brake in the planner's trapezoidal coordinates. Both
        // halves need axial thrust and use the same entry direction.
        for (const dt of [1, 1 / 60])
        {
            const ticks = 20;
            const acceleration = view.accel / 2;
            const time = ticks * dt;
            const speed = acceleration * time;
            const frame = { r: vec(-speed * time / 2, 0), w: vec(-speed, 0), u: vec(0, 0) };
            expect(acceleration).toBeGreaterThan(view.rcsAccel);
            const plan = vernierBurnPlan(view, frame, ticks, dt);
            expect(plan?.burns.map(burn => burn.slewTicks)).toEqual([0, 0]);
            for (const burn of plan!.burns) expect(burn.accel.x).toBeCloseTo(acceleration, 12);
        }
    });

    test(model + ' can use the main drive above jet authority on the first aligned departure tick', () =>
    {
        const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
        setFlightStep(helm, 1);
        helm.s.heading = 0;
        const flight = helm.flight;
        if (!(flight instanceof VernierFlight)) throw new Error('Expected vernier propulsion');
        const view = flight.view(helm.s);
        goToPoint(helm, vec(6000, 0));
        stepFlightState(helm);
        expect(helm.s.vel.x).toBeGreaterThan(view.rcsAccel);
        expect(helm.s.vel.x).toBeLessThanOrEqual(view.accel);
        expect(helm.s.angVel).toBe(0);
        expect(helm.rcsTranslation).toBe(0);
    });

    test.each([179, 181])(model + ' prices a spinning brake by its first feasible entry across %i degrees', degrees =>
    {
        const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
        const flight = helm.flight;
        if (!(flight instanceof VernierFlight)) throw new Error('Expected vernier propulsion');
        const drive = flight.propulsion;
        const cap = drive.maxTurnRate;
        const alpha = drive.angularAccelNow(helm.s.propellant);
        for (const dt of [1, 1 / 60])
        {
            // Start at the rate cap. Sum the greatest possible turn back from
            // zero exit spin, then rule out the opposite winding independently.
            const arc = radians(degrees);
            let ticks = 0;
            let area = 0;
            while (area < arc && ticks < 60 / dt)
            {
                area += Math.min(cap, ticks * alpha * dt) * dt;
                ticks++;
            }
            expect(area).toBeGreaterThanOrEqual(arc);
            let opposite = 0;
            for (let i = 1; i < ticks; i++)
            {
                opposite += Math.min(cap, -cap + i * alpha * dt, (ticks - 1 - i) * alpha * dt) * dt;
            }
            expect(opposite).toBeLessThan(2 * Math.PI - arc);
            for (const sign of [-1, 1])
            {
                let state = { ...helm.s, heading: 0, angVel: sign * cap };
                const target = wrapAngle(sign * arc);
                const quoted = brakeAlignmentTicks(flight, state, fromAngle(target), dt);
                expect(quoted).toBe(ticks);
                for (let left = quoted; left > 0; left--)
                {
                    state = drive.step(state, {
                        accel: vec(0, 0), targetHeading: target, spin: 0, pointingTicks: left,
                    }, dt).state;
                }
                expect(wrapAngle(state.heading - target)).toBeCloseTo(0, 10);
                expect(state.angVel).toBe(0);
                expect(brakeAlignmentTicks(flight, state, fromAngle(target), dt)).toBe(0);
            }
        }
    });
}
