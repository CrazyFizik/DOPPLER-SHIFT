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
 * Debris in the open sector, ring by ring out from the anchorage (km from it). Each ring gets
 * `count` fields at even bearings with a seeded jitter; radius, clutter (false plots per radar
 * frame over the whole field) and drift speed are drawn from their ranges. The inner edge of the
 * near ring keeps the anchorage clear: Burevestnik starts on a clean scope. The fields sit across
 * the routes out (the first nav mark 5,000–7,000 km, the far field toward the first zone), so a
 * hunt often runs through clutter: a place for a hunted boat to hide and a reason for MTI.
 */
export const SECTOR_DEBRIS = {
  rings: [
    { count: 1, distance_km: [2_000, 3_200], radius_km: [500, 800], clutter: [6, 10] },
    { count: 2, distance_km: [4_000, 8_500], radius_km: [800, 1_200], clutter: [8, 14] },
    { count: 1, distance_km: [10_000, 12_000], radius_km: [1_200, 1_600], clutter: [6, 10] },
  ],
  /** Bearing jitter of a field off its even share of the circle, as a share of that share. */
  jitter: 0.35,
  drift_kms: 0.03,
  /**
   * Rocks per field: one, and one more per this many per 1,000 km of radius. Each is a real echo,
   * a contact. Few fields, few rocks and thin clutter: every plot costs tracker work (n²).
   */
  asteroidsPer1000km: 0.5,
} as const;

/**
 * The open sector's start: debris fields on rings around the anchorage, rocks in them, nothing
 * that transmits. The sector should open quiet; the director fills it.
 */
export function sectorEnvironment(seed = 7): Environment {
  const random = createRng(seed);
  const between = ([low, high]: readonly [number, number]) => low + (high - low) * random();
  const fields: DebrisField[] = [];
  const turn = 2 * Math.PI * random();
  for (const ring of SECTOR_DEBRIS.rings) {
    const share = 2 * Math.PI / ring.count;
    for (let i = 0; i < ring.count; i++) {
      const bearing = turn + share * (i + SECTOR_DEBRIS.jitter * (2 * random() - 1)) + share / 2 * fields.length;
      fields.push({
        center: fromAngle(bearing, between(ring.distance_km)), radius_km: between(ring.radius_km),
        vel: fromAngle(2 * Math.PI * random(), SECTOR_DEBRIS.drift_kms * random()), clutterPerFrame: between(ring.clutter),
      });
    }
  }
  const objects: SpaceObject[] = [];
  let id = ENVIRONMENT_IDS;
  for (const field of fields) {
    const rocks = 1 + Math.floor(SECTOR_DEBRIS.asteroidsPer1000km * field.radius_km / 1_000);
    for (let i = 0; i < rocks; i++) {
      const at = fromAngle(2 * Math.PI * random(), field.radius_km * Math.sqrt(random()));
      objects.push({ id: id++, kind: eObjectKind.Asteroid, pos: add(field.center, at), vel: { ...field.vel }, rcs: 50 * 20 ** random(), ir: 0 });
    }
  }
  return { fields, objects, nextId: id };
}

export function sandboxEnvironment(seed = 7): Environment {
  const random = createRng(seed);
  const objects: SpaceObject[] = [];
  let id = ENVIRONMENT_IDS;
  FIELDS.forEach((field, index) => {
    for (let i = 0; i < ASTEROIDS_PER_FIELD[index]; i++) {
      const at = fromAngle(2 * Math.PI * random(), field.radius_km * Math.sqrt(random()));
      // Cross-sections of 50–1,000 m² (a fifth to four times a coated corvette), evenly in the logarithm.
      const rcs = 50 * 20 ** random();
      objects.push({ id: id++, kind: eObjectKind.Asteroid, pos: add(field.center, at), vel: { ...field.vel }, rcs, ir: 0 });
    }
  });
  objects.push({ id: id++, kind: eObjectKind.Beacon, pos: { x: -9_000, y: -6_000 }, vel: { x: 0, y: 0 }, rcs: 2.5, ir: 0, channel: 0 });
  objects.push({ id: id++, kind: eObjectKind.Beacon, pos: { x: 12_000, y: 9_000 }, vel: { x: 0, y: 0 }, rcs: 2.5, ir: 0, channel: 2 });
  objects.push({ id: id++, kind: eObjectKind.JammerBuoy, pos: { x: 8_000, y: -9_000 }, vel: { x: 0, y: 0 }, rcs: 2.5, ir: 0, jamming: 1 });
  return { fields: FIELDS.map((field) => ({ ...field, center: { ...field.center }, vel: { ...field.vel } })), objects, nextId: id };
}
