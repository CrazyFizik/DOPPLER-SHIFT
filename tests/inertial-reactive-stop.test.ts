import { expect, test } from 'vitest';
import { createFlightState, flightWorldView, stepFlightState, orderStop, setAccelLimit } from '../src/sim/ship/flightState';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { brakingSpeed, rocketBrakingDistance, tryRocketBrake } from '../src/sim/flight/rocketBrake';
import { length, sub, vec } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

test('STOP distinguishes an integer impulse count from a genuinely longer burn', () =>
{
  // A 12 MN engine on 1222 t takes exactly 6110 ticks to shed 1 km/s at 60 Hz.
  const dt = 1 / 60;
  for (const [speed, ticks] of [[1 - 1e-10, 6110], [1, 6110], [1 + 1e-10, 6111]])
  {
    const distance = rocketBrakingDistance(speed, 12 / 1222, 182, 0, dt);
    expect(distance).toBeCloseTo(speed * dt * (ticks - 1) / 2, 12);
  }
});

test('the inverse stopping curve recovers the speed of a kick, slew and full brake', () =>
{
  for (const dt of [1, 1 / 60])
  {
    const accel = 0.004;
    const impulse = accel * dt;
    for (const dark of [0, 1, Math.round(245 / dt)])
    {
      for (const count of [0.00001, 0.5, 1, 1.25, 5, 78.99, 79, 79.01])
      {
        const entry = count * impulse;
        let distance = entry * (1 + dark) * dt;
        for (let v = entry; v > 0; )
        {
          v = Math.max(0, v - impulse);
          distance += v * dt;
        }
        expect(brakingSpeed(distance, accel, dt, dark) / entry).toBeCloseTo(1, 12);
      }
    }
    expect(brakingSpeed(0, accel, dt)).toBe(0);
    expect(brakingSpeed(1, 0, dt)).toBe(0);
    expect(brakingSpeed(1, accel, dt, Infinity)).toBe(0);
  }
});

test('a short funded brake can throttle below a nozzle capable of emptying the tank in one tick', () => {
  const ve = 1, speed = 0.1;
  const accel = 2 * ve / SIM_DT;
  const view = { pos: vec(0, 0), vel: vec(speed, 0), accel, exhaustVelocity: ve, availableDeltaV: 1 };
  const goal = { pos: vec(rocketBrakingDistance(speed, accel, ve, 0, SIM_DT), 0) };
  const brake = tryRocketBrake(view, goal, SIM_DT);
  expect(brake?.ticks).toBe(1);
  expect(brake!.accel.x * SIM_DT).toBeCloseTo(-speed, 14);
});

test.each([eFlightModelId.M5, eFlightModelId.M6] as const)(
  '%s closed-loop pilot arrives at its one-metre-per-second STOP marker on the last funded tick',
  model => {
    const ship = createFlightState(model, ePilotKind.Reactive);
    setAccelLimit(ship, Infinity); // The equal-impulse count below uses the full rated thrust.
    const speed = 0.001;
    ship.s.vel = vec(speed, 0);
    ship.s.heading = Math.PI;
    const impulse = speed / KESTREL.exhaustVelocity;
    const thrustImpulse = KESTREL.maxThrust / 1000 * SIM_DT;
    let ticks = Math.ceil(speed * (KESTREL.dryMass + KESTREL.propellantCapacity) / thrustImpulse);
    if (model === eFlightModelId.M5) {
      ship.s.propellant = (KESTREL.dryMass + KESTREL.propellantCapacity) * impulse;
    } else {
      // Equal SIE impulses leave m_N = m_0 (1 - speed / (N Ve))^N.
      ticks = Math.ceil(speed * KESTREL.dryMass * Math.exp(impulse) / thrustImpulse);
      ship.s.propellant = KESTREL.dryMass * Math.expm1(-ticks * Math.log1p(-impulse / ticks));
      while (speed * (KESTREL.dryMass + ship.s.propellant) > ticks * thrustImpulse) {
        ticks++;
        ship.s.propellant = KESTREL.dryMass * Math.expm1(-ticks * Math.log1p(-impulse / ticks));
      }
    }
    orderStop(ship);
    const goal = { pos: ship.route!.points[0] };
    expect(ship.flight.estimate(ship.s, goal, SIM_DT).ticks).toBe(ticks);
    for (let i = 0; i < ticks; i++) {
      stepFlightState(ship, SIM_DT);
    }
    // Empty to rounding: the funded tank is computed from the wet mass.
    expect(ship.s.propellant).toBeLessThan(1e-12);
    expect(length(sub(ship.s.pos, goal.pos))).toBeLessThan(1e-15);
    expect(length(ship.s.vel)).toBeLessThan(1e-15);
    // The UI observes arrival at the beginning of the next step.
    stepFlightState(ship, SIM_DT);
    expect(flightWorldView(ship).status).toBe('done');
  },
);
