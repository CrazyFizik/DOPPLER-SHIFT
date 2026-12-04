// The sandbox scene: two debris fields with their asteroids, two navigation beacons on radar
// channels A and C and an abandoned jammer buoy. All positions in km, velocities in km/s.
import { ENVIRONMENT_IDS, type DebrisField, type Environment, type SpaceObject } from '../sim/environment';
import { createRng } from '../sim/rng';
import { add, fromAngle } from '../sim/vec';
import { eObjectKind } from '../sim/sensors/enums';

const FIELDS: DebrisField[] = [
  { center: { x: 3_500, y: -2_500 }, radius_km: 1_500, vel: { x: 0.02, y: 0.01 }, clutterPerFrame: 25 },
  { center: { x: -5_000, y: 4_000 }, radius_km: 2_200, vel: { x: -0.03, y: 0.02 }, clutterPerFrame: 30 },
];
const ASTEROIDS_PER_FIELD = [8, 10];

/**
 * The open sector's start: one debris field well clear of the anchorage, a handful of rocks in
 * it, nothing that transmits. The sector should open quiet; the director fills it.
 */
export function sectorEnvironment(seed = 7): Environment {
  const random = createRng(seed);
  const angle = 2 * Math.PI * random();
  const field: DebrisField = { center: fromAngle(angle, 11_000), radius_km: 1_800, vel: { x: 0.01, y: -0.02 }, clutterPerFrame: 15 };
  const objects: SpaceObject[] = [];
  let id = ENVIRONMENT_IDS;
  for (let i = 0; i < 5; i++) {
    const at = fromAngle(2 * Math.PI * random(), field.radius_km * Math.sqrt(random()));
    objects.push({ id: id++, kind: eObjectKind.Asteroid, pos: add(field.center, at), vel: { ...field.vel }, rcs: 0.2 * 20 ** random(), ir: 0 });
  }
  return { fields: [field], objects, nextId: id };
}

export function sandboxEnvironment(seed = 7): Environment {
  const random = createRng(seed);
  const objects: SpaceObject[] = [];
  let id = ENVIRONMENT_IDS;
  FIELDS.forEach((field, index) => {
    for (let i = 0; i < ASTEROIDS_PER_FIELD[index]; i++) {
      const at = fromAngle(2 * Math.PI * random(), field.radius_km * Math.sqrt(random()));
      // Cross-sections from a fifth to four times a corvette's, evenly in the logarithm.
      const rcs = 0.2 * 20 ** random();
      objects.push({ id: id++, kind: eObjectKind.Asteroid, pos: add(field.center, at), vel: { ...field.vel }, rcs, ir: 0 });
    }
  });
  objects.push({ id: id++, kind: eObjectKind.Beacon, pos: { x: -9_000, y: -6_000 }, vel: { x: 0, y: 0 }, rcs: 0.05, ir: 0, channel: 0 });
  objects.push({ id: id++, kind: eObjectKind.Beacon, pos: { x: 12_000, y: 9_000 }, vel: { x: 0, y: 0 }, rcs: 0.05, ir: 0, channel: 2 });
  objects.push({ id: id++, kind: eObjectKind.JammerBuoy, pos: { x: 8_000, y: -9_000 }, vel: { x: 0, y: 0 }, rcs: 0.05, ir: 0, jamming: 0.6 });
  return { fields: FIELDS.map((field) => ({ ...field, center: { ...field.center }, vel: { ...field.vel } })), objects, nextId: id };
}
