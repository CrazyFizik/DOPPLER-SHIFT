// The sandbox scene: two debris fields with their asteroids and an abandoned jammer buoy; in the
// sector, one navigation beacon at every charted station. All positions in km, velocities in km/s.
import { ENVIRONMENT_IDS, type DebrisField, type Environment, type SpaceObject } from '../sim/environment';
import { ActiveAsteroid } from '../sim/ActiveAsteroid';
import { LARGE_BODIES, LargeBodies, type BodySizeClass } from '../sim/LargeBodies';
import { createRng } from '../sim/rng';
import { bodyIntensity } from '../sim/ship/thermalSignature';
import { add, fromAngle, type Vec2 } from '../sim/vec';
import { eCategory, eObjectKind } from '../sim/sensors/enums';
import type { eSide } from '../sim/ship/enums';

const FIELDS: DebrisField[] = [
  { center: { x: 3_500, y: -2_500 }, radius_km: 1_500, vel: { x: 0.02, y: 0.01 }, clutterPerFrame: 25 },
  { center: { x: -5_000, y: 4_000 }, radius_km: 2_200, vel: { x: -0.03, y: 0.02 }, clutterPerFrame: 30 },
];

/**
 * One five-minute episode on the first rock. Scenario values for the play test: fragments of 100 m²
 * on radar and 10 km² of dust, which glows at the rock's temperature. The fitted 3–5 µm IRST sees
 * such a cloud only within some 230 km; a long-wave set, from some 9,000 km.
 */
export const EJECTION = { Start_s: 600, Lifetime_s: 300, Speed_kms: 0.1, Area_m2: 100, DustArea_m2: 1e7 } as const;

function activity(body: SpaceObject): ActiveAsteroid {
  return new ActiveAsteroid(body, { ...EJECTION, Bearing_rad: Math.atan2(-body.pos.y, -body.pos.x) });
}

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
} as const;

export { LARGE_BODIES } from '../sim/LargeBodies';

/** The size classes a mask keeps in play. */
export function classesInPlay(mask: number = LARGE_BODIES.classMask): BodySizeClass[] {
  return LargeBodies.InPlay(mask);
}

const CLASSES_IN_PLAY = classesInPlay();
const SHARE_IN_PLAY = CLASSES_IN_PLAY.reduce((sum, sizeClass) => sum + sizeClass.share, 0);

/** A diameter, km: a class by its share, then a size inside it by its slope (inverse CDF). */
export function largeBodyDiameter(random: () => number): number {
  let pick = random() * SHARE_IN_PLAY;
  const classes = CLASSES_IN_PLAY;
  let chosen: BodySizeClass = classes[classes.length - 1];
  for (const sizeClass of classes) {
    if (pick < sizeClass.share) {
      chosen = sizeClass;
      break;
    }
    pick -= sizeClass.share;
  }
  const k = 1 - chosen.slope;
  const low = chosen.from_km ** k;
  return (low + random() * (chosen.to_km ** k - low)) ** (1 / k);
}

/** One field's large bodies, drifting with it. */
function fieldBodies(field: DebrisField, firstId: number, random: () => number): SpaceObject[] {
  const count = Math.max(1, Math.round(LARGE_BODIES.per1000km * field.radius_km / 1_000));
  const bodies: SpaceObject[] = [];
  for (let i = 0; i < count; i++) {
    const at = fromAngle(2 * Math.PI * random(), field.radius_km * Math.sqrt(random()));
    const diameter = largeBodyDiameter(random);
    bodies.push({
      id: firstId + i, kind: eObjectKind.Asteroid, pos: add(field.center, at), vel: { ...field.vel },
      rcs: LargeBodies.CrossSection(diameter), ir: bodyIntensity(diameter / 2), radius_km: diameter / 2,
    });
  }
  return bodies;
}

/**
 * The open sector's start: debris fields on rings around the anchorage, rocks in them, nothing
 * that transmits. The sector should open quiet; the director fills it.
 */
/**
 * One navigation beacon at every charted station, New Khiva included, on radar channels B–D in
 * turn: channel A is the one every radar starts on, so the opening scope is clean and mutual
 * interference comes later in the run, from ships.
 */
export function addStationBeacons(environment: Environment, stations: readonly { readonly pos: Vec2; readonly side?: eSide }[]): void {
  stations.forEach((station, index) => {
    environment.objects.push({
      id: environment.nextId++, kind: eObjectKind.Beacon, pos: { ...station.pos }, vel: { x: 0, y: 0 }, rcs: 2.5, ir: 0, channel: 1 + index % 3,
      // The holder of a station can change. Read its public side when the bridge snapshot is taken.
      chart: { category: eCategory.Beacon, get pos() { return station.pos; }, get side() { return station.side; } },
    });
  });
}

export function sectorEnvironment(seed = 7, anchors?: readonly Vec2[]): Environment {
  const random = createRng(seed);
  const between = ([low, high]: readonly [number, number]) => low + (high - low) * random();
  const fields: DebrisField[] = [];
  const turn = 2 * Math.PI * random();
  for (const ring of SECTOR_DEBRIS.rings) {
    const share = 2 * Math.PI / ring.count;
    for (let i = 0; i < ring.count; i++) {
      const bearing = turn + share * (i + SECTOR_DEBRIS.jitter * (2 * random() - 1)) + share / 2 * fields.length;
      const anchor = anchors?.[fields.length] ?? { x: 0, y: 0 };
      fields.push({
        center: add(anchor, fromAngle(bearing, between(ring.distance_km))), radius_km: between(ring.radius_km),
        vel: fromAngle(2 * Math.PI * random(), SECTOR_DEBRIS.drift_kms * random()), clutterPerFrame: between(ring.clutter),
      });
    }
  }
  const objects: SpaceObject[] = [];
  let id = ENVIRONMENT_IDS;
  for (const field of fields) {
    const bodies = fieldBodies(field, id, random);
    objects.push(...bodies);
    id += bodies.length;
  }
  return { fields, objects, nextId: id, activity: activity(objects[0]) };
}

export function sandboxEnvironment(seed = 7): Environment {
  const random = createRng(seed);
  const objects: SpaceObject[] = [];
  let id = ENVIRONMENT_IDS;
  for (const field of FIELDS) {
    const bodies = fieldBodies(field, id, random);
    objects.push(...bodies);
    id += bodies.length;
  }
  const buoy = { x: 8_000, y: -9_000 };
  objects.push({ id: id++, kind: eObjectKind.JammerBuoy, pos: { ...buoy }, vel: { x: 0, y: 0 }, rcs: 2.5, ir: 0, jamming: 1,
    chart: { category: eCategory.JammerBuoy, pos: buoy } });
  return { fields: FIELDS.map((field) => ({ ...field, center: { ...field.center }, vel: { ...field.vel } })),
    objects, nextId: id, activity: activity(objects[0]) };
}
