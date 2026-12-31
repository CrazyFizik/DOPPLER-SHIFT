// The space around the ships: asteroids and debris fields that radars see as clutter, fixed
// emitters (navigation beacons on radar channels, an abandoned jammer buoy), and the chaff
// clouds and flares that ships drop. Plain data, advanced in the encounter's tick.
import { add, scale, type Vec2 } from './vec';
import type { ActiveAsteroid } from './ActiveAsteroid';
import { eObjectKind } from './sensors/enums';
import { SensorTuning } from './sensors/SensorTuning';
import type { IChartEntry } from './sensors/picture/ChartedIdentity';

export interface DebrisField {
  center: Vec2;
  radius_km: number;
  vel: Vec2;
  /** Clutter plots it throws into a radar frame looking at it. */
  clutterPerFrame: number;
}

export interface SpaceObject {
  id: number;
  /** The reflector released with this flare. The two coast independently after ejection. */
  readonly reflectorId?: number;
  /** A fragment can retain evidence of its parent design in a close profile. */
  readonly originProject?: string;
  /** Optional public chart entry supplied by the scenario. A physical kind alone publishes nothing. */
  readonly chart?: IChartEntry;
  /** `debris`: a large fragment of a destroyed ship, tracked by radar like a rock. */
  kind: Exclude<eObjectKind, eObjectKind.Ship | eObjectKind.Torpedo>;
  pos: Vec2;
  vel: Vec2;
  /** Radar cross-section, m². */
  rcs: number;
  /** Infrared relative to a full main-drive plume. */
  ir: number;
  /** A radar beacon's channel, 0–3. */
  channel?: number;
  /** A jammer buoy's noise transmitter (SensorTuning.buoyJammer) at this share of its power, 0–1. */
  jamming?: number;
  /**
   * A large body's radius, km: it shadows every line of sight and every
   * radio link that crosses it. Absent on everything too small to hide a ship.
   */
  radius_km?: number;
  /** Game time a decoy (flare or chaff) disappears, s. */
  expires?: number;
  /** A decoy's strength at release: a flare's infrared, chaff's radar cross-section. */
  initial?: number;
  born?: number;
}

export interface Environment {
  /** The scenario's optional particle episode. Its diffuse cloud has no collision body. */
  activity?: ActiveAsteroid;
  fields: DebrisField[];
  objects: SpaceObject[];
  nextId: number;
}

/** A chaff cloud's share of its peak cross-section at `age_s`: bloom, then dispersal (SensorTuning.chaff). */
export function chaffEnvelope(age_s: number): number {
  const { bloom_s, dispersal_s } = SensorTuning.chaff;
  const age = Math.max(0, age_s);
  return (1 - Math.exp(-age / bloom_s)) * Math.exp(-age / dispersal_s);
}

/** Object ids of the environment start here, well above ship ids. */
export const ENVIRONMENT_IDS = 1000;

export function stepEnvironment(environment: Environment, time: number, dt: number): void {
  for (const field of environment.fields) field.center = add(field.center, scale(field.vel, dt));
  environment.objects = environment.objects.filter((object) => object.expires === undefined || object.expires > time);
  for (const object of environment.objects) {
    object.pos = add(object.pos, scale(object.vel, dt));
    if (object.expires !== undefined && object.born !== undefined && object.initial !== undefined) {
      // A decoy fades from release: chaff's radar return blooms and disperses, a flare's heat burns down.
      if (object.kind === eObjectKind.Chaff) object.rcs = object.initial * chaffEnvelope(time - object.born);
      else object.ir = object.initial * (object.expires - time) / (object.expires - object.born);
    }
  }
  environment.activity?.Advance(environment, time);
}

/** The objects large enough to shadow: those with a radius. */
export function largeBodies(environment: Environment): SpaceObject[] {
  const bodies: SpaceObject[] = [];
  for (const object of environment.objects) if (object.radius_km !== undefined) bodies.push(object);
  return bodies;
}

/**
 * Omit both endpoints when the source or the reflector is itself a large body.
 */
export function shadowed(bodies: readonly SpaceObject[], a: Vec2, b: Vec2, except = -1, otherEnd = -1): boolean {
  if (bodies.length === 0) return false;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  // Only a disc overlapping the path's bounding box can cast a shadow.
  const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
  const bottom = Math.min(a.y, b.y), top = Math.max(a.y, b.y);
  for (const body of bodies) {
    if (body.id === except || body.id === otherEnd) continue;
    const r = body.radius_km!;
    if (body.pos.x + r < left || body.pos.x - r > right || body.pos.y + r < bottom || body.pos.y - r > top) continue;
    const t = length2 > 0 ? Math.max(0, Math.min(1, ((body.pos.x - a.x) * dx + (body.pos.y - a.y) * dy) / length2)) : 0;
    const ex = a.x + t * dx - body.pos.x;
    const ey = a.y + t * dy - body.pos.y;
    if (ex * ex + ey * ey < r * r) return true;
  }
  return false;
}

/** The two legs of a bounce are independent of direct line of sight. */
export function reflectionBlocked(bodies: readonly SpaceObject[], source: Pick<SpaceObject, 'id' | 'pos'>,
  reflector: SpaceObject, receiver: Vec2): boolean {
  return shadowed(bodies, source.pos, reflector.pos, source.id, reflector.id)
    || shadowed(bodies, reflector.pos, receiver, reflector.id);
}

/** The debris field a position lies in, if any. */
export function fieldAt(environment: Environment, pos: Vec2): DebrisField | null {
  for (const field of environment.fields) {
    if (Math.hypot(pos.x - field.center.x, pos.y - field.center.y) <= field.radius_km) return field;
  }
  return null;
}

/**
 * A field's clutter-to-noise ratio in one radar resolution cell at `range_km`,
 * derived from the clutter plots the field throws: its area holds N cells of the radar's range
 * resolution by beam width, and exponential clutter crosses the detection threshold T in each with
 * exp(−T / (1 + C/N)), so `clutterPerFrame` = N·exp(−T / (1 + C/N)). No clutter or fewer cells
 * than plots: none or the cells saturate, and C/N is 0 or the threshold itself.
 */
export function clutterToNoise(field: DebrisField, range_km: number, rangeResolution_km: number, beam_rad: number, threshold: number): number {
  if (field.clutterPerFrame <= 0) return 0;
  const cells = Math.PI * field.radius_km * field.radius_km / (rangeResolution_km * Math.max(range_km, rangeResolution_km) * beam_rad);
  if (cells <= field.clutterPerFrame) return threshold;
  return Math.max(0, threshold / Math.log(cells / field.clutterPerFrame) - 1);
}

/** The debris field a bearing from `from` crosses, if any: its clutter speed sets the MTI notch. */
export function fieldOnBearing(environment: Environment, from: Vec2, bearing: number): DebrisField | null {
  for (const field of environment.fields) {
    const dx = field.center.x - from.x;
    const dy = field.center.y - from.y;
    const distance = Math.hypot(dx, dy);
    if (distance <= field.radius_km) return field;
    const halfWidth = Math.asin(field.radius_km / distance);
    const off = Math.atan2(Math.sin(bearing - Math.atan2(dy, dx)), Math.cos(bearing - Math.atan2(dy, dx)));
    if (Math.abs(off) <= halfWidth) return field;
  }
  return null;
}
