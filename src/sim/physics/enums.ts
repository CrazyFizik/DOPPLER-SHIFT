// Numerical integration choices shared by all physical models.
// Dependency-free definitions. Stable values and usage guide: ../../ENUMS.md.

/** Numerical step used by every physical model. Values are stable SETTINGS and Flight Lab identifiers. */
export enum eIntegrationMethod {
  /** Update velocity, then position; the game default and the calibrated navigation target. */
  SemiImplicitEuler = 'semiImplicitEuler',
  /** Implicit endpoint acceleration; requires the model's algebraic endpoint resolver. */
  BackwardEuler = 'backwardEuler',
  /** Position from start acceleration; velocity from averaged endpoint accelerations. Experimental for pilots. */
  VelocityVerlet = 'velocityVerlet',
  /** Classical four-stage Runge–Kutta on position and velocity. Experimental for pilot calibration. */
  Rk4 = 'rk4',
}
