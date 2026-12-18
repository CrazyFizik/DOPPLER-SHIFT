import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { eOrderStatus } from '../src/sim/flight/enums';
import { atGoal } from '../src/sim/flight/flightPilot';
import { VernierFlight } from '../src/sim/flight/installed';
import { createDefaultFlight, flightWorldView, goToPoint, setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import { length, vec } from '../src/sim/vec';

test.each(['swift', 'pike', 'ravenIIB', 'burevestnik', 'sentinel'] as const)(
  '%s completes an off-axis five-kilometre M8 order and settles at the destination', (id) => {
    const ship = createDefaultFlight(SHIPS[id]);
    setFlightStep(ship, 1);
    if (!(ship.flight instanceof VernierFlight)) throw new Error('Expected production M8 flight');
    const goal = { pos: vec(3, 4) };
    const drive = ship.flight.propulsion;
    const initialFuel = ship.s.propellant;
    const acceleration = drive.accelNow(initialFuel);
    const angularAcceleration = drive.angularAccelNow(initialFuel);
    const peakTurnRate = Math.min(Math.sqrt(Math.PI * angularAcceleration), drive.maxTurnRate);
    const halfTurn = Math.PI / peakTurnRate + peakTurnRate / angularAcceleration;
    const idealTransfer = 2 * Math.sqrt(length(goal.pos) / acceleration);
    // Full-load rest-to-rest translation plus three half turns, with a fourfold allowance
    // for allocation, braking and terminal corrections. This is a liveness bound, not a race.
    const deadline = Math.ceil(4 * (idealTransfer + 3 * halfTurn) + 60);
    goToPoint(ship, goal.pos);

    let elapsed = 0;
    while (elapsed < deadline) {
      stepFlightState(ship);
      elapsed++;
      if (flightWorldView(ship, null).status === eOrderStatus.Done && ship.s.angVel === 0) break;
    }
    const diagnostic = `${id} after ${elapsed}/${deadline}s: ${JSON.stringify(ship.s)}`;
    expect(flightWorldView(ship, null).status, diagnostic).toBe(eOrderStatus.Done);
    expect(atGoal(ship.flight.view(ship.s), goal, 1), diagnostic).toBe(true);
    expect(ship.s.angVel, diagnostic).toBe(0);
    expect(ship.s.propellant).toBeGreaterThan(0);
    expect(ship.s.propellant).toBeLessThan(initialFuel);

    // A DONE indication must survive continued physical integration without renewed drift.
    for (let second = 0; second < 30; second++) stepFlightState(ship);
    expect(flightWorldView(ship, null).status).toBe(eOrderStatus.Done);
    expect(atGoal(ship.flight.view(ship.s), goal, 1)).toBe(true);
    expect(ship.s.angVel).toBe(0);
  },
);
