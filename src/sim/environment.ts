// The space around the ships: asteroids and debris fields that radars see as clutter, fixed
// emitters (navigation beacons on radar channels, an abandoned jammer buoy), and the chaff
// clouds and flares that ships drop. Plain data, advanced in the encounter's tick.
import { add, scale, type Vec2 } from './vec';
import { eObjectKind } from './sensors/enums';

export interface DebrisField {
  center: Vec2;
  radius_km: number;
  vel: Vec2;
  /** Clutter plots it throws into a radar frame looking at it. */
  clutterPerFrame: number;
}

export interface SpaceObject {
  id: number;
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
  /** A jammer buoy's noise transmitter (SENSOR_TUNING.buoyJammer) at this share of its power, 0–1. */
  jamming?: number;
  /** Game time a decoy (flare or chaff) disappears, s. */
  expires?: number;
  /** A decoy's strength at release: a flare's infrared, chaff's radar cross-section. */
  initial?: number;
  born?: number;
}

export interface Environment {
  fields: DebrisField[];
  objects: SpaceObject[];
  nextId: number;
}

/** Object ids of the environment start here, well above ship ids. */
export const ENVIRONMENT_IDS = 1000;

export function stepEnvironment(environment: Environment, time: number, dt: number): void {
  for (const field of environment.fields) field.center = add(field.center, scale(field.vel, dt));
  environment.objects = environment.objects.filter((object) => object.expires === undefined || object.expires > time);
  for (const object of environment.objects) {
    object.pos = add(object.pos, scale(object.vel, dt));
    if (object.expires !== undefined && object.born !== undefined && object.initial !== undefined) {
      // A decoy fades from release: a flare's heat, chaff's radar return.
      const left = (object.expires - time) / (object.expires - object.born);
      if (object.kind === eObjectKind.Chaff) object.rcs = object.initial * left;
      else object.ir = object.initial * left;
    }
  }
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
