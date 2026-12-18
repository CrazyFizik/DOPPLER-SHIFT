// Observations passed from sensors to the tracker.
// Provenance enums live in enums.ts; this payload module has type-only dependencies.
import type { Vec2 } from '../vec';
import type { Signature } from './signature';
import type { MeasuredParams } from './emission';
import type { eSpectralClass, eEmitterKind, eBearingSensor } from './enums';

/** One measured world-velocity component. A bistatic projection is not receiver radial velocity. */
export interface VelocityProjection {
  /** Unit projection axis reconstructed from measured geometry. */
  axis: Vec2;
  /** Component along the axis, km/s. */
  value: number;
  /** One-sigma component error, km/s, including illuminator-state uncertainty. */
  error: number;
}

/** A bearing measurement before association; objectId is a truth tag, never matching evidence. */
export interface BearingPlot {
  /** A ghost line's stable name: a reflected intercept of a real emitter; objectId is then null. */
  ghost?: string;
  broadcastRole?: Signature['broadcastRole'];
  kind: eBearingSensor;
  /** The object behind the plot: the truth side channel for tests and the dev view. The CMS never reads it. */
  objectId: number;
  bearing: number;
  /** Bearing error, radians. */
  err: number;
  /**
   * How long this sensor's bearing errors stay alike, s (its integration's time constant): a look
   * repeats much of the last one's error. Absent for independent looks.
   */
  correlation_s?: number;
  /** ESM: the carrier Doppler, roughly; IR: none (0). km/s, positive opening. */
  radial: number;
  origin: Vec2;
  emitter: eEmitterKind | 'plume';
  /** The intercept's or the heat source's SNR (a hand-built plot may leave it out). */
  snr?: number;
  /** ESM: the emitter's parameters as this intercept measured them. */
  params?: MeasuredParams;
  /**
   * IR: the received intensity, relative to a full Kestrel plume at the IRST's reference range
   * (SNR 1), with its measurement noise; and the spectral class as read, right or not.
   */
  intensity?: number;
  spectral?: eSpectralClass;
}
