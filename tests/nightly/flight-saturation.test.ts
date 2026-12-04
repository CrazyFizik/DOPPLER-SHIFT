import { expect, test } from 'vitest';
import { createFlight } from '../../src/sim/flight/installed';
import { KESTREL } from '../../src/sim/blueprints';
import { SIM_DT } from '../../src/sim/clock';
import type { HullState } from '../../src/sim/flight/hull';
import type { Goal } from '../../src/sim/flight/flightPilot';
import { createRng } from '../../src/sim/rng';
import { add, scale, vec } from '../../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

// A pilot that plans within its hull never asks for more than the hull delivers. The hull reports
// any shortfall (`saturation`), so a planning error cannot hide behind a silent clamp to 100 %.
// M7/M8 ZEM/ZEV is the known exception: its vector law is not planned against the verniers'
// capsule (navigation-algorithms.md, D5), so it is left out until that pilot is replaced.
const pairs: [eFlightModelId, ePilotKind][] = [
  [eFlightModelId.M1, ePilotKind.Zem], [eFlightModelId.M1, ePilotKind.BangBang], [eFlightModelId.M2, ePilotKind.Zem], [eFlightModelId.M2, ePilotKind.BangBang],
  [eFlightModelId.M3, ePilotKind.Zem], [eFlightModelId.M3, ePilotKind.BangBang], [eFlightModelId.M4, ePilotKind.Zem], [eFlightModelId.M4, ePilotKind.BangBang],
  [eFlightModelId.M5, ePilotKind.Zem], [eFlightModelId.M5, ePilotKind.BangBang], [eFlightModelId.M6, ePilotKind.Zem], [eFlightModelId.M6, ePilotKind.BangBang],
  [eFlightModelId.M7, ePilotKind.BangBang], [eFlightModelId.M8, ePilotKind.BangBang],
];

function orders(n: number, seed: number) {
  const rng = createRng(seed);
  const r = (k: number): number => (rng() - 0.5) * 2 * k;
  return Array.from({ length: n }, (_, i) => {
    const goal: Goal = { pos: vec(r(300), r(300)), vel: vec(0, 0) };
    if (i % 3 === 1) goal.arrive = vec(r(0.4), r(0.4));
    if (i % 3 === 2) goal.vel = goal.arrive = vec(r(0.2), r(0.2));
    const s: HullState = { pos: vec(r(50), r(50)), vel: vec(r(0.5), r(0.5)), heading: r(Math.PI), propellant: KESTREL.propellantCapacity, angVel: 0 };
    return { s, goal };
  });
}

test.each(pairs)('%s with %s never asks for more than the hull delivers', (model, kind) => {
  for (const { s: start, goal } of orders(4, 13)) {
    const flight = createFlight(model, kind);
    const q = goal.vel ?? vec(0, 0);
    let s = start;
    let peakSaturation = 0;
    let firstSaturation: { tick: number; value: number } | null = null;
    for (let k = 0; k < 200_000; k++) {
      const result = flight.step(s, { ...goal, pos: add(goal.pos, scale(q, k * SIM_DT)) }, SIM_DT);
      if (flight.pilot.arrived) break;
      const saturation = result.saturation ?? 0;
      peakSaturation = Math.max(peakSaturation, saturation);
      if (!Object.is(saturation, 0) && firstSaturation === null) firstSaturation = { tick: k, value: saturation };
      s = result.state;
    }
    // Inspect every tick, but avoid constructing a Vitest assertion on every simulation step.
    // The first mismatch also catches invalid negative or NaN readings that a peak could hide.
    expect({ peakSaturation, firstSaturation }).toEqual({ peakSaturation: 0, firstSaturation: null });
    expect(flight.pilot.arrived).toBe(true);
  }
});
