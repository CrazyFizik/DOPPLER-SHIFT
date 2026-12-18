// Receiver-relative DRFM geometry. These are waveform estimates, never physical objects.
// Range advance and bearing spoof are the existing gameplay abstraction; received energy must
// still be calculated on the real source's radio path, never amplified by a fake short range.
import { add, angleOf, fromAngle, length, sub, wrapAngle, type Vec2 } from '../vec';
import { MarkerMotion } from './MarkerMotion';
import type { DrfmGhost, Signature } from './signature';

export function drfmGeometry(range: number, bearing: number, ghost: DrfmGhost): { range: number; bearing: number } | null {
  const apparentRange = range + ghost.range_km;
  return apparentRange > 0 ? { range: apparentRange, bearing: wrapAngle(bearing + ghost.bearing) } : null;
}

/** The apparent position and Doppler velocity supplied to one observer by a live repeater. */
export function drfmAim(from: Vec2, source: Signature, marker: DrfmGhost): { pos: Vec2; vel: Vec2 } | null {
  const ghost = MarkerMotion.Sample(marker, source.markerMotion);
  if (!ghost) return null;
  const offset = sub(source.pos, from);
  const echo = drfmGeometry(length(offset), angleOf(offset), ghost);
  if (!echo) return null;
  return { pos: add(from, fromAngle(echo.bearing, echo.range)),
    vel: add(source.vel, fromAngle(echo.bearing, ghost.radial_kms)) };
}
