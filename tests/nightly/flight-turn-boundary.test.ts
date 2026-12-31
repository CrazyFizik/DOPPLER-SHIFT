import { test, expect } from 'vitest';
import { SHIPS } from '../../src/sim/blueprints';
import { attitudeAlignsIn, attitudeOnBearing } from '../../src/sim/flight/attitude';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';
import { VernierFlight } from '../../src/sim/flight/installedVernier';
import { createFlightState } from '../../src/sim/ship/flightState';
import { vec } from '../../src/sim/vec';

const dt = 1 / 60;

// Independently sum the physical upper envelope. All three bearings lie
// on a saturated ramp or plateau for the rated, constant-inertia hull.
test.each([
    { ship: SHIPS.burevestnik, degrees: 175 },
    { ship: SHIPS.trader, degrees: 45 },
    { ship: SHIPS.bogatyr, degrees: 90 },
])('$ship.id M7 can stop on a binding $degrees degree slew without an extra tick', ({ ship, degrees }) =>
{
    const helm = createFlightState(eFlightModelId.M7, ePilotKind.BangBang, undefined, ship);
    const flight = helm.flight;
    if (!(flight instanceof VernierFlight)) throw new Error('Expected vernier propulsion');
    const drive = flight.propulsion;
    const cap = drive.maxTurnRate;
    const alpha = drive.angularAccelNow(helm.s.propellant);
    const limits = { rate: cap, accel: alpha, positionWeight: 1 };
    const angle = degrees * Math.PI / 180;
    // Round the physical ratings to the nearest millidegree for integer arithmetic.
    const step = BigInt(Math.round(alpha * 180_000 / Math.PI));
    const rate = BigInt(Math.round(cap * 180_000 / Math.PI)) * 60n;
    const area = BigInt(degrees) * 1000n * 3600n;
    let ticks = 1;
    let max = 0n;
    while (max < area)
    {
        ticks++;
        const next = step * BigInt(Math.floor(ticks / 2));
        max += next < rate ? next : rate;
    }
    expect(max).toBe(area);
    expect(attitudeAlignsIn(0, 0, angle, 0, ticks - 2, limits, dt)).toBe(false);
    expect(attitudeAlignsIn(0, 0, angle, 0, ticks - 1, limits, dt)).toBe(true);
    for (const sign of [-1, 1])
    {
        const target = sign * angle;
        let state = { ...helm.s, heading: 0, angVel: 0 };
        let peak = 0;
        let worstImpulse = 0;
        for (let remain = ticks; remain > 0; remain--)
        {
            const next = drive.step(state, {
                accel: vec(0, 0), targetHeading: target, spin: 0, pointingTicks: remain, dampRotation: true,
            }, dt).state;
            peak = Math.max(peak, Math.abs(next.angVel));
            worstImpulse = Math.max(worstImpulse, Math.abs(next.angVel - state.angVel));
            state = next;
        }
        expect(peak).toBeLessThanOrEqual(cap + 1e-13);
        expect(worstImpulse).toBeLessThanOrEqual(alpha * dt + 1e-13);
        expect(attitudeOnBearing(state.heading, target, limits, dt)).toBe(true);
        expect(state.angVel).toBe(0);
        expect(state.propellant).toBeLessThan(helm.s.propellant);
    }
});
