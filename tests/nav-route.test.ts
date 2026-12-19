import { expect, test } from 'vitest';
import { eFlightModelId, eFuelFeasibility } from '../src/sim/flight/enums';
import { addRoutePoint, createFlightState, goToPoint } from '../src/sim/ship/flightState';
import { routeFuelText } from '../src/ui/hud';

test.each([eFlightModelId.M7, eFlightModelId.M8])('%s reports total propellant for a multi-leg Burevestnik route', model => {
  const flight = createFlightState(model);
  const budget = { current: eFuelFeasibility.Feasible, firstIssue: null, remainingAtEnd: 123.46 };
  goToPoint(flight, { x: 10, y: 0 });
  expect(routeFuelText(flight, budget)).toBe('');
  addRoutePoint(flight, { x: 20, y: 0 });
  expect(routeFuelText(flight, budget)).toContain('123.5 t PROP');
});
