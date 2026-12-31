import { designAcceleration, KESTREL, KESTREL_BLUEPRINT } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { createFlightState, stepFlightState, orderStop, setAccelLimit } from '../src/sim/ship/flightState';
import { SIM_DT } from '../src/sim/clock';
import { vec } from '../src/sim/vec';
import { ePilotKind, eFlightModelId } from '../src/sim/flight/enums';

// Full rated thrust, and the design's full-load ceiling, which binds once the tank has drained.
const LIMITS = [Infinity, designAcceleration(KESTREL_BLUEPRINT)] as const;

for (const model of [eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4] as const) {
  test.each(LIMITS.flatMap(limit => [ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive].map(pilot => [pilot, limit] as const)))(
    model + ' %s certifies STOP against its discrete equal-impulse tank budget, ceiling %s km/s²', (pilot, limit) => {
    const speed = 0.001;
    // Constant mass: one equal impulse per tick at the installed main thrust on the wet mass.
    let burns = Math.ceil(speed / (Math.min(KESTREL.maxThrust / 1000 / (KESTREL.dryMass + KESTREL.propellantCapacity), limit) * SIM_DT));
    let exactFuel = (KESTREL.dryMass + KESTREL.propellantCapacity) * speed / KESTREL.exhaustVelocity;
    let continuumFuel = exactFuel;
    if (model === eFlightModelId.M2 || model === eFlightModelId.M4) {
      // A near-empty tank: the entry acceleration is the dry drive's, or the ceiling below it.
      burns = Math.ceil(speed / (Math.min(KESTREL.maxThrust / 1000 / (KESTREL.dryMass * Math.exp(-speed / KESTREL.exhaustVelocity)), limit) * SIM_DT));
      exactFuel = KESTREL.dryMass * Math.expm1(-burns * Math.log1p(-speed / (burns * KESTREL.exhaustVelocity)));
      continuumFuel = KESTREL.dryMass * Math.expm1(speed / KESTREL.exhaustVelocity);
    }
    const budgets = [{ fuel: exactFuel, funded: true }, { fuel: exactFuel - 0.001, funded: false }];
    // Under the ceiling the schedule is three times longer, and the equal-impulse sum and the
    // continuum then differ by less than the arrival tolerance, so only full thrust separates them.
    if (continuumFuel < exactFuel && limit === Infinity) budgets.push({ fuel: continuumFuel, funded: false });
    for (const budget of budgets) {
      const ship = createFlightState(model, pilot);
      setAccelLimit(ship, limit);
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
