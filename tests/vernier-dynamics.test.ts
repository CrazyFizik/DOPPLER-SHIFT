import { describe, expect, it } from 'vitest';
import { fromAngle, length } from '../src/sim/vec';
import { KESTREL, KESTREL_BLUEPRINT, vernierRatingsFromBlueprint } from '../src/sim/blueprints';
import {
  allocateAcceleration, ConstantMassVernier, directionalAcceleration, VariableMassVernier,
  type VernierRatings, type VernierState,
} from '../src/sim/flight/vernier/dynamics';

const ratings: VernierRatings = {
  thrust: 3500, exhaustVelocity: 35, dryMass: 515, propellantCapacity: 1030,
  rcsThrust: 450, rcsExhaustVelocity: 3,
  dryInertia: 1.1e9, propellantInertiaPerTonne: 1e6, maxTorque: 44_655_000, maxTurnRate: 0.21,
};
const wet: VernierState = {
  pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, heading: 0, angVel: 0, propellant: 1030,
};
const dt = 1 / 60;

describe('vernier actuator envelope', () => {
  it('has a continuous radial limit and tangent at both capsule joins', () => {
    const main = 3.5, rcs = 0.45;
    function limit(a: number) { return directionalAcceleration(fromAngle(a), 0, main, rcs); }
    expect(limit(0)).toBeCloseTo(main + rcs, 12);
    expect(limit(Math.PI / 2)).toBeCloseTo(rcs, 12);
    expect(limit(Math.PI)).toBeCloseTo(rcs, 12);
    const h = 1e-7;
    for (const join of [Math.atan2(rcs, main), Math.PI / 2]) {
      expect((limit(join) - limit(join - h)) / h).toBeCloseTo((limit(join + h) - limit(join)) / h, 2);
    }
  });

  it('recognises an axial burn at the exact requested bearing when translation verniers are unavailable', () => {
    // atan2 and the subsequent sin/cos round independently in this quadrant.
    const requested = { x: -0.5689794903532713, y: -0.9701381148724946 };
    const aligned = Math.atan2(requested.y, requested.x);
    expect(directionalAcceleration(requested, aligned, 3.5, 0)).toBe(3.5);
    expect(directionalAcceleration(requested, aligned + Math.PI / 2, 3.5, 0)).toBe(0);
    const dry = allocateAcceleration({ x: 0.4, y: -0.2 }, 0, 3.5, 0, 35, 3);
    expect(dry).toEqual({ main: 0.4, rcs: { x: 0, y: 0 } });
    const behind = allocateAcceleration({ x: -0.4, y: -0.2 }, 0, 3.5, 0, 35, 3);
    expect(behind.main).toBe(0);
  });

  it('preserves direction at saturation and minimizes propellant for the achieved vector', () => {
    for (let degrees = -180; degrees <= 180; degrees++) {
      const angle = degrees * Math.PI / 180;
      const request = fromAngle(angle, 10);
      const result = allocateAcceleration(request, 0, 3.5, 0.45, 35, 3);
      const limit = directionalAcceleration(request, 0, 3.5, 0.45);
      const target = fromAngle(angle, limit);
      expect(result.main + result.rcs.x).toBeCloseTo(target.x, 11);
      expect(result.rcs.y).toBeCloseTo(target.y, 11);
      expect(length(result.rcs)).toBeLessThanOrEqual(0.45 + 1e-14);
      expect(result.main).toBeGreaterThanOrEqual(0);
      expect(result.main).toBeLessThanOrEqual(3.5);
      const cost = result.main / 35 + length(result.rcs) / 3;
      for (const candidate of [0, result.main - 0.001, result.main + 0.001, 3.5]) {
        const residual = Math.hypot(target.x - candidate, target.y);
        if (candidate >= 0 && candidate <= 3.5 && residual <= 0.45) {
          expect(cost).toBeLessThanOrEqual(candidate / 35 + residual / 3 + 1e-12);
        }
      }
    }
    const interior = allocateAcceleration({ x: 1, y: 0.2 }, 0, 3.5, 0.45, 35, 3);
    expect(interior.rcs.x).toBeCloseTo(0.2 * 3 / Math.sqrt(35 ** 2 - 3 ** 2), 12);
  });
});

describe('M7 and M8', () => {
  for (const Model of [ConstantMassVernier, VariableMassVernier]) {
    it(Model.name + ' arrests existing spin when the commanded slew rate is zero', () => {
      const model = new Model({ ...ratings, maxTurnRate: 0 });
      const initial = { ...wet, angVel: 0.1 };
      const next = model.step(initial, { accel: { x: 0, y: 0 }, dampRotation: true }, dt);
      const expectedAngularAcceleration = ratings.maxTorque / (2 * (ratings.dryInertia
        + ratings.propellantCapacity * ratings.propellantInertiaPerTonne));
      expect(next.state.angVel).toBeCloseTo(initial.angVel - expectedAngularAcceleration * dt, 14);
      expect(next.state.heading).toBeCloseTo(initial.angVel * dt - expectedAngularAcceleration * dt * dt, 14);
      expect(next.rcsTorque).toBeCloseTo(-0.5, 14);
      expect(next.fuelUsed.rcsRotation).toBeCloseTo(ratings.rcsThrust * dt / (2000 * ratings.rcsExhaustVelocity), 14);
      expect(next.state.vel).toEqual(initial.vel);
    });
  }

  it('feeds every actuator from the entire blueprint propellant capacity', () => {
    const derived = vernierRatingsFromBlueprint(KESTREL_BLUEPRINT);
    expect(derived.propellantCapacity).toBe(KESTREL_BLUEPRINT.propellant.capacity_t);
    expect(derived.propellantCapacity).toBe(KESTREL.propellantCapacity);
  });

  it('keeps the M7 wet mass and inertia while the same fuel use increases M8 authority', () => {
    const m7 = new ConstantMassVernier(ratings), m8 = new VariableMassVernier(ratings);
    expect(m8.massOf(1030)).toBe(m7.massOf(1030));
    expect(m8.inertiaOf(1030)).toBe(m7.inertiaOf(1030));
    for (const remaining of [1000, 500, 10]) {
      expect(m7.massOf(remaining)).toBe(1545);
      expect(m8.massOf(remaining)).toBe(515 + remaining);
      expect(m8.inertiaOf(remaining)).toBe(ratings.dryInertia + remaining * ratings.propellantInertiaPerTonne);
      expect(m8.accelNow(remaining)).toBeGreaterThan(m7.accelNow(remaining));
      expect(m8.rcsAccelNow(remaining)).toBeGreaterThan(m7.rcsAccelNow(remaining));
      expect(m8.angularAccelNow(remaining)).toBeGreaterThan(m7.angularAccelNow(remaining));
    }
  });

  for (const model of [new ConstantMassVernier(ratings), new VariableMassVernier(ratings)]) {
    it(model.constructor.name + ' exposes the two installed half-bank limits at each tank level', () => {
      for (const fuel of [1030, 500, 1]) {
        expect(model.rcsAccelNow(fuel)).toBeCloseTo(ratings.rcsThrust / (2 * 1000 * model.massOf(fuel)), 14);
        expect(model.angularAccelNow(fuel)).toBeCloseTo(ratings.maxTorque / (2 * model.inertiaOf(fuel)), 14);
      }
    });

    it(model.constructor.name + ' damps spin on request using only the torque jets through zero rate', () => {
      const initial = { ...wet, angVel: -0.07, vel: { x: 0.1, y: -0.3 } };
      const command = { accel: { x: 0, y: 0 }, dampRotation: true };
      let state = initial;
      const first = model.step(initial, command, dt);
      expect(first.rcsTorque).toBeCloseTo(0.5, 12);
      // M8 gets lighter, so the initial angular acceleration bounds the braking time.
      const brakingTicks = Math.ceil(Math.abs(initial.angVel) / (model.angularAccelNow(initial.propellant) * dt));
      for (let tick = 0; tick < brakingTicks; tick++) {
        const next = model.step(state, command, dt);
        expect(next.throttle).toBe(0);
        expect(next.rcsTranslation).toBe(0);
        expect(next.fuelUsed.main).toBe(0);
        expect(next.fuelUsed.rcsTranslation).toBe(0);
        expect(next.fuelUsed.rcsRotation).toBeGreaterThan(0);
        expect(next.state.vel).toEqual(initial.vel);
        expect(next.state.angVel).toBeGreaterThanOrEqual(state.angVel);
        expect(next.state.angVel).toBeLessThanOrEqual(Number.EPSILON * model.angularAccelNow(state.propellant) * dt);
        state = next.state;
      }
      // The physical kernel applies the commanded torque, without overwriting
      // its result with the controller's intended terminal rate. The final
      // inverse-torque round trip can leave one rounding at a tick's rate change.
      const rateRoundoff = Number.EPSILON * model.angularAccelNow(state.propellant) * dt;
      expect(Math.abs(state.angVel)).toBeLessThanOrEqual(rateRoundoff);
      expect(state.propellant).toBeLessThan(initial.propellant);
      const still = model.step(state, command, dt);
      expect(still.state.heading).toBe(state.heading);
      expect(still.state.propellant).toBe(state.propellant);
    });

    it(model.constructor.name + ' delivers only the angular impulse funded by the last hydrogen', () => {
      const fuel = model.rcsFullFlow * dt / 4;
      const state = { ...wet, angVel: 0.1, propellant: fuel };
      const command = { accel: { x: 0, y: 0 }, dampRotation: true };
      const next = model.step(state, command, dt);
      expect(next.rcsTorque).toBeCloseTo(-0.25, 12);
      expect(next.state.propellant).toBe(0);
      const expectedRate = state.angVel - model.angularAccelNow(fuel) * dt / 2;
      expect(next.state.angVel).toBeCloseTo(expectedRate, 13);
      const powered = dt / 2;
      const headingAtCutoff = expectedRate * powered;
      expect(next.state.heading).toBeCloseTo(headingAtCutoff + expectedRate * (dt - powered), 13);
      const dry = model.step(next.state, command, dt);
      expect(dry.rcsTorque).toBe(0);
      expect(dry.state.angVel).toBe(next.state.angVel);
      expect(dry.state.heading).toBeCloseTo(next.state.heading + expectedRate * dt, 13);
    });

    it(model.constructor.name + ' can spend the last hydrogen sideways without stranding a spin', () => {
      const command = { accel: { x: 0, y: 1 }, dampRotation: true };
      let state = { ...wet, propellant: model.rcsFullFlow * dt * 8 };
      const rateRoundoff = Number.EPSILON * model.angularAccelNow(state.propellant) * dt;
      const initial = model.step(state, command, dt);
      expect(initial.rcsTranslation).toBeGreaterThan(0);
      expect(initial.rcsTorque).toBeGreaterThan(0);
      state = initial.state;
      for (let tick = 0; tick < 18; tick++) {
        state = model.step(state, command, dt).state;
      }
      // A representable torque round-trip residual can reserve a correspondingly
      // tiny amount of fuel; neither resource nor spin is snapped to zero.
      expect(state.propellant).toBeLessThanOrEqual(Number.EPSILON * model.rcsFullFlow * dt);
      // Preserve the physical result of the last funded impulse, including its
      // arithmetic residual; navigation must not overwrite a dry body's spin.
      expect(Math.abs(state.angVel)).toBeLessThanOrEqual(rateRoundoff);
      expect(state.vel.y).toBeGreaterThan(0);

      const lastPulse = { ...wet, propellant: model.rcsFullFlow * dt / 4 };
      const sideways = model.step(lastPulse, command, dt);
      expect(sideways.state.angVel).toBe(0);
      expect(sideways.rcsTranslation).toBeCloseTo(0.25, 4);
      expect(sideways.state.propellant).toBe(0);
    });

    it(model.constructor.name + ' starts a small sideways or astern correction and turns towards it on the first tick', () => {
      for (const accel of [{ x: 0, y: 0.0001 }, { x: -0.0001, y: 0 }]) {
        const burn = model.step(wet, { accel }, dt);
        expect(burn.state.vel.x).toBeCloseTo(accel.x * dt, 15);
        expect(burn.state.vel.y).toBeCloseTo(accel.y * dt, 15);
        expect(Math.abs(burn.state.heading)).toBeGreaterThan(0);
        expect(Math.abs(burn.rcsTorque)).toBeGreaterThan(0);
        expect(burn.fuelUsed.main).toBe(0);
        expect(burn.state.propellant).toBeLessThan(wet.propellant);
      }
    });

    it(model.constructor.name + ' can saturate both independent RCS halves in the same tick', () => {
      const burn = model.step(wet, { accel: { x: 0, y: 1 } }, dt);
      expect(burn.rcsTorque).toBeGreaterThan(0);
      expect(burn.rcsTorque).toBeLessThanOrEqual(0.5);
      expect(burn.rcsTorque).toBeGreaterThan(0.49);
      expect(burn.rcsTranslation).toBeGreaterThan(0.49999);
      expect(burn.rcsTranslation).toBeLessThanOrEqual(0.5 + 1e-12);
      expect(Math.abs(burn.rcsTorque) + burn.rcsTranslation).toBeLessThanOrEqual(1 + 1e-12);
      expect(wet.propellant - burn.state.propellant).toBeCloseTo(
        (Math.abs(burn.rcsTorque) + burn.rcsTranslation) * model.rcsFullFlow * dt, 12);
      expect(burn.state.angVel).toBeGreaterThan(0);
      expect(burn.state.vel.y).toBeGreaterThan(0);
      expect(length(burn.rcsVector)).toBeCloseTo(burn.rcsTranslation, 13);
      expect(burn.rcsVector.y).toBeGreaterThan(0);
    });

    it(model.constructor.name + ' funds spin arrest before the main drive can consume its last hydrogen', () => {
      const fuel = model.rcsFullFlow * dt * 2;
      const alpha = model.angularAccelNow(fuel);
      let state = { ...wet, angVel: alpha * dt, propellant: fuel };
      const command = { accel: { x: 1, y: 0.01 }, dampRotation: true };
      for (let i = 0; i < 10; i++) {
        state = model.step(state, command, dt).state;
      }
      expect(state.propellant).toBe(0);
      expect(state.angVel).toBe(0);
      expect(state.vel.x).toBeGreaterThan(0);
    });

    it(model.constructor.name + ' cuts both engines together partway through a tick and coasts dry', () => {
      const mainFlow = ratings.thrust / (1000 * ratings.exhaustVelocity);
      const jetFlow = model.rcsFullFlow / 2;
      const totalFlow = mainFlow + jetFlow;
      const propellant = totalFlow * dt / 4;
      const initial = { ...wet, propellant };
      const initialMass = model.massOf(propellant);
      // A cutoff splits the numerical interval. Euler kicks at entry mass,
      // drifts with the new velocity to depletion, then coasts dry.
      const powered = propellant / totalFlow;
      const acceleration = (ratings.thrust + ratings.rcsThrust / 2) / (1000 * initialMass);
      const dv = acceleration * powered;
      const dx = dv * dt;
      const burn = model.step(initial, { accel: { x: 1, y: 0 } }, dt);
      expect(burn.state.propellant).toBe(0);
      expect(burn.fuelUsed.main).toBeCloseTo(propellant * mainFlow / totalFlow, 15);
      expect(burn.fuelUsed.rcsTranslation).toBeCloseTo(propellant * jetFlow / totalFlow, 15);
      expect(burn.fuelUsed.rcsRotation).toBe(0);
      expect(burn.state.vel.x).toBeCloseTo(dv, 14);
      expect(burn.state.pos.x).toBeCloseTo(dx, 14);
      expect(burn.throttle).toBeCloseTo(0.25, 12);
      expect(burn.rcsTranslation).toBeCloseTo(0.125, 12);
      const drift = model.step(burn.state, { accel: { x: 1, y: 1 } }, dt);
      expect(drift.state.vel).toEqual(burn.state.vel);
      expect(drift.state.pos.x).toBeCloseTo(dx + dv * dt, 14);
      expect(drift.fuelUsed).toEqual({ main: 0, rcsTranslation: 0, rcsRotation: 0 });
    });

    it(model.constructor.name + ' uses main thrust, lateral thrust and torque together throughout an oblique slew', () => {
      const accel = fromAngle(Math.PI / 4, 1);
      let state = wet;
      for (let i = 0; i < 60; i++) {
        const burn = model.step(state, { accel }, dt);
        expect(burn.throttle).toBeGreaterThan(0);
        expect(burn.rcsTranslation).toBeGreaterThan(0);
        expect(burn.rcsTorque).toBeGreaterThan(0);
        const fuel = burn.fuelUsed;
        const total = fuel.main + fuel.rcsTranslation + fuel.rcsRotation;
        expect(total).toBeCloseTo(state.propellant - burn.state.propellant, 12);
        expect(fuel.main).toBeCloseTo(burn.throttle * dt * ratings.thrust / (1000 * ratings.exhaustVelocity), 15);
        expect(fuel.rcsTranslation).toBeCloseTo(burn.rcsTranslation * dt * model.rcsFullFlow, 15);
        expect(fuel.rcsRotation).toBeCloseTo(Math.abs(burn.rcsTorque) * dt * model.rcsFullFlow, 15);
        const dx = burn.state.vel.x - state.vel.x;
        const dy = burn.state.vel.y - state.vel.y;
        expect(dy).toBeCloseTo(dx, 14);
        state = burn.state;
      }
    });

    it(model.constructor.name + ' uses at most the translation half when the rotation jets are idle', () => {
      const burn = model.step(wet, { accel: { x: 1, y: 0 } }, dt);
      expect(burn.rcsTorque).toBe(0);
      expect(burn.throttle).toBeGreaterThan(0.99999);
      expect(burn.rcsTranslation).toBeGreaterThan(0.49999);
      expect(burn.rcsTranslation).toBeLessThanOrEqual(0.5 + 1e-12);
      const maxForward = (ratings.thrust + ratings.rcsThrust / 2) / (model.massOf(wet.propellant) * 1000);
      expect(burn.state.vel.x / dt).toBeCloseTo(maxForward, 14);
      const dry = { ...wet, propellant: 0, angVel: 0.1 };
      const lateral = model.step(dry, { accel: { x: 0, y: 1 } }, dt);
      expect(lateral.rcsTranslation).toBe(0);
      expect(lateral.rcsTorque).toBe(0);
      expect(lateral.state.angVel).toBe(dry.angVel);
    });

    it(model.constructor.name + ' keeps the verniers available after they have consumed over 45 tonnes', () => {
      let state = wet;
      let rcsUsed = 0, mainUsed = 0;
      const command = { accel: { x: 1, y: 0 } };
      for (let tick = 0; tick < 601 / dt; tick++) {
        const step = model.step(state, command, dt);
        rcsUsed += step.fuelUsed.rcsTranslation;
        mainUsed += step.fuelUsed.main;
        state = step.state;
      }
      expect(rcsUsed).toBeGreaterThan(45);
      expect(mainUsed + rcsUsed).toBeCloseTo(wet.propellant - state.propellant, 7);
      const sideways = model.step(state, { accel: { x: 0, y: 1 } }, dt);
      expect(sideways.fuelUsed.rcsTranslation).toBeGreaterThan(0);
      expect(sideways.fuelUsed.rcsRotation).toBeGreaterThan(0);
    });

    it(model.constructor.name + ' settles the nose and stops spending RCS on a straight main-drive burn', () => {
      let state = { ...wet, heading: Math.PI / 2 };
      const command = { accel: { x: 0.0002, y: 0 } };
      for (let tick = 0; tick < 60 / dt; tick++) {
        state = model.step(state, command, dt).state;
      }
      let vernierFuel = 0;
      for (let tick = 0; tick < 10 / dt; tick++) {
        const burn = model.step(state, command, dt);
        expect(Math.abs(burn.rcsTorque)).toBeLessThan(1e-9);
        vernierFuel += burn.fuelUsed.rcsRotation + burn.fuelUsed.rcsTranslation;
        state = burn.state;
      }
      expect(vernierFuel).toBeCloseTo(0, 10);
      expect(Math.abs(state.angVel)).toBeLessThan(1e-12);
    });
  }
});
