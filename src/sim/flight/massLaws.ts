/** Mass in tonnes, exhaust and ship velocity in km/s. */
export interface MassLaw {
  massOf(propellant: number): number;
  burnFuel(initialMass: number, deltaV: number): number;
  burnDeltaV(initialMass: number, fuel: number): number;
  deltaVLeft(propellant: number): number;
  /** Fraction w in powered displacement = burn duration × delta-v × w, relative to coasting. */
  burnPositionWeight(deltaV: number): number;
}

/** Fixed wet inertia for the research hulls. Expelling fuel still supplies impulse at Ve per unit mass. */
export class ConstantMassLaw implements MassLaw {
  constructor(private readonly mass: number, private readonly exhaustVelocity: number) {}

  massOf(_propellant: number): number {
    return this.mass;
  }

  burnFuel(initialMass: number, deltaV: number): number {
    return initialMass * deltaV / this.exhaustVelocity;
  }

  burnDeltaV(initialMass: number, fuel: number): number {
    return this.exhaustVelocity * fuel / initialMass;
  }

  deltaVLeft(propellant: number): number {
    return this.burnDeltaV(this.mass, propellant);
  }

  burnPositionWeight(_deltaV: number): number {
    return 0.5;
  }
}

/** Ideal constant-exhaust-speed rocket in vacuum. Changing mass determines the velocity gain and
 * distance during a finite burn. log1p/expm1 retain precision for small propellant losses. */
export class RocketMassLaw implements MassLaw {
  constructor(private readonly dryMass: number, private readonly exhaustVelocity: number) {}

  massOf(propellant: number): number {
    return this.dryMass + propellant;
  }

  burnFuel(initialMass: number, deltaV: number): number {
    return -initialMass * Math.expm1(-deltaV / this.exhaustVelocity);
  }

  burnDeltaV(initialMass: number, fuel: number): number {
    return -this.exhaustVelocity * Math.log1p(-fuel / initialMass);
  }

  deltaVLeft(propellant: number): number {
    return this.exhaustVelocity * Math.log1p(propellant / this.dryMass);
  }

  burnPositionWeight(deltaV: number): number {
    return rocketBurnPositionWeight(deltaV / this.exhaustVelocity);
  }
}

/** Velocity impulse allowed by full nozzle flow over a tick, before the finite tank limit.
 * When the nozzle could expel the entire initial mass in dt, fuel sets the limit. */
export function flowLimitedDeltaV(accel: number, dt: number, exhaust?: number): number {
  if (exhaust === undefined) {
    return accel * dt;
  }
  const fraction = accel * dt / exhaust;
  if (fraction >= 1) {
    return Infinity;
  }
  return -exhaust * Math.log1p(-fraction);
}

/** Integrating Ve ln(m0 / m(t)) for constant flow gives w = 1/z - 1/(exp(z) - 1), z = delta-v/Ve. */
export function rocketBurnPositionWeight(z: number): number {
  if (z < 0) {
    return 1 - rocketBurnPositionWeight(-z);
  }
  // The expansion starts 1/2 - z/12 + z³/720. Ordinary flight ticks are small
  // enough that adding the first omitted term already rounds back to the linear term.
  const linear = 0.5 - z / 12;
  if (linear + z * z * z / 720 === linear) {
    return linear;
  }
  const expMinusOne = Math.expm1(z);
  if (expMinusOne >= 2 * z) {
    // The second reciprocal is at most half the first, so subtraction is well-conditioned.
    return 1 / z - 1 / expMinusOne;
  }

  // w(z) = (z / expm1(z)) * (1/2! + z/3! + z^2/4! + ...).
  // Terms are positive. Stop when the next addition rounds back to the same double.
  let term = 0.5;
  let sum = term;
  for (let factorial = 3; ; factorial++) {
    term *= z / factorial;
    const next = sum + term;
    if (!(next > sum)) {
      return (z / expMinusOne) * sum;
    }
    sum = next;
  }
}
