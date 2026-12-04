import { eIntegrationMethod } from './enums';

/** Explicit display order; changing it changes the numbered settings shortcuts. */
export const INTEGRATION_METHODS = [eIntegrationMethod.SemiImplicitEuler, eIntegrationMethod.BackwardEuler,
  eIntegrationMethod.VelocityVerlet, eIntegrationMethod.Rk4] as const;
export const DEFAULT_INTEGRATION_METHOD = eIntegrationMethod.SemiImplicitEuler;
export const INTEGRATION_METHOD_LABELS: Readonly<Record<eIntegrationMethod, string>> = {
  [eIntegrationMethod.SemiImplicitEuler]: 'Semi-implicit Euler', [eIntegrationMethod.BackwardEuler]: 'Backward Euler',
  [eIntegrationMethod.VelocityVerlet]: 'Velocity Verlet', [eIntegrationMethod.Rk4]: 'Runge–Kutta 4',
};

/** Mathematical coordinates and their time derivatives, with equal dimensions.
 * Each model owns their meaning; no hull state is shared by this engine. */
export interface MechanicalState {
  q: readonly number[];
  v: readonly number[];
}

export interface MechanicalEquations {
  /** q'' = a(t,q), independent of velocity. Callbacks are pure: no controller
   * updates, input mutation, or mutation of previously returned accelerations. */
  acceleration(time: number, q: readonly number[]): readonly number[];
  /** Solve a1 = a(t1, q0 + h*v0 + h²*a1). Required only for backward Euler.
   * The model supplies its algebraic endpoint solve; the engine neither iterates
   * a generic nonlinear solver nor substitutes an explicit acceleration sample. */
  backwardAcceleration?(endTime: number, q: readonly number[], v: readonly number[], dt: number): readonly number[];
}

/** Advance one smooth interval of q'=v, v'=a(t,q), returning new arrays.
 * The caller splits fuel exhaustion and other discontinuities before this call.
 * Physical actuator inputs remain held throughout every stage of the interval. */
export function integrateMechanical(state: MechanicalState, time: number, dt: number,
  equations: MechanicalEquations, method: eIntegrationMethod = DEFAULT_INTEGRATION_METHOD): MechanicalState {
  const { q, v } = state;
  if (dt === 0) {
    return { q: [...q], v: [...v] };
  }
  if (method === eIntegrationMethod.BackwardEuler) {
    if (equations.backwardAcceleration === undefined) {
      throw new Error('backwardEuler requires the model\'s backwardAcceleration endpoint resolver.');
    }
    const a1 = equations.backwardAcceleration(time + dt, q, v, dt);
    const nextV = v.map((value, i) => value + dt * a1[i]);
    return { q: q.map((value, i) => value + dt * nextV[i]), v: nextV };
  }

  const a1 = equations.acceleration(time, q);
  if (method === eIntegrationMethod.SemiImplicitEuler) {
    const nextV = v.map((value, i) => value + dt * a1[i]);
    return { q: q.map((value, i) => value + dt * nextV[i]), v: nextV };
  }
  if (method === eIntegrationMethod.VelocityVerlet) {
    const nextQ = q.map((value, i) => value + dt * v[i] + dt * dt * a1[i] / 2);
    const a2 = equations.acceleration(time + dt, nextQ);
    return { q: nextQ, v: v.map((value, i) => value + dt * (a1[i] + a2[i]) / 2) };
  }

  // Classical RK4 on the coupled first-order state (q,v). In particular, the
  // force at an intermediate stage observes that stage's orientation, not q0.
  const half = dt / 2;
  const q2 = q.map((value, i) => value + half * v[i]);
  const v2 = v.map((value, i) => value + half * a1[i]);
  const a2 = equations.acceleration(time + half, q2);
  const q3 = q.map((value, i) => value + half * v2[i]);
  const v3 = v.map((value, i) => value + half * a2[i]);
  const a3 = equations.acceleration(time + half, q3);
  const q4 = q.map((value, i) => value + dt * v3[i]);
  const v4 = v.map((value, i) => value + dt * a3[i]);
  const a4 = equations.acceleration(time + dt, q4);
  return {
    q: q.map((value, i) => value + dt * (v[i] + 2 * v2[i] + 2 * v3[i] + v4[i]) / 6),
    v: v.map((value, i) => value + dt * (a1[i] + 2 * a2[i] + 2 * a3[i] + a4[i]) / 6),
  };
}
