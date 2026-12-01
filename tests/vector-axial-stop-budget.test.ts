import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { createFlightState, stepFlightState, orderStop } from '../src/sim/ship/flightState';
import { SIM_DT } from '../src/sim/clock';
import { vec } from '../src/sim/vec';

for (const model of ['m1', 'm2', 'm3', 'm4'] as const) {
  test.each(['zem', 'bangBang', 'reactive'] as const)(model + ' %s certifies STOP against its discrete equal-impulse tank budget', pilot => {
    const speed = 0.001;
    // Constant mass: one equal impulse per tick at full thrust, 3,500 kN on the wet mass.
    let burns = Math.ceil(speed / (3.5 / (KESTREL.dryMass + KESTREL.propellantCapacity) * SIM_DT));
    let exactFuel = (KESTREL.dryMass + KESTREL.propellantCapacity) * speed / 35;
    let continuumFuel = exactFuel;
    if (model === 'm2' || model === 'm4') {
      burns = 9;
      exactFuel = 515 * Math.expm1(-burns * Math.log1p(-speed / (burns * 35)));
      continuumFuel = 515 * Math.expm1(speed / 35);
    }
    const budgets = [{ fuel: exactFuel, funded: true }, { fuel: exactFuel - 0.001, funded: false }];
    if (continuumFuel < exactFuel) budgets.push({ fuel: continuumFuel, funded: false });
    for (const budget of budgets) {
      const ship = createFlightState(model, pilot);
      ship.s.vel = vec(speed, 0);
      ship.s.heading = Math.PI;
      ship.s.propellant = budget.fuel;
      orderStop(ship);
      const goal = { pos: ship.route!.points[0] };
      const quote = ship.flight.estimate(ship.s, goal, SIM_DT);
      expect(quote.deltaV).toBe(speed);
      if (budget.funded) {
        expect(quote.ticks).toBe(burns);
      } else {
        expect(quote.ticks).toBe(Infinity);
      }
      stepFlightState(ship, SIM_DT);
      // Lack of a certified ETA must not turn off best-effort braking.
      expect(ship.thrust).toBeGreaterThan(0);
      if (budget.funded) {
        expect(ship.flight.pilot.ticksLeft).toBe(burns - 1);
      } else {
        expect(ship.flight.pilot.ticksLeft).toBe(0);
      }
    }
  });
}
