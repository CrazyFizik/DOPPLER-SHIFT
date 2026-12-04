// The game's radar sets, not the reference set: a fresh contact is coarse and refines over game
// minutes (a medium-paced search and hide game), LOCK refines faster than search, a passive-only
// track stays coarse, and no track settles below its sensor's accuracy (sensor-model §3.7, §7.2.1).
import { expect, test } from 'vitest';
import { RAIDER_BLUEPRINT } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, emptyEnvironment, stepEncounter, type Encounter } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../src/sim/ship/spaceShip';
import { createTracker, trackUncertainty, updateTracker, type Track } from '../src/sim/sensors/tracker';

function scene(withTrader = false) {
  const helm = new PlayerHelm();
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createFlightState('m8', 'bangBang'), helm);
  const flight = createDefaultFlight(RAIDER_BLUEPRINT);
  flight.s = { ...flight.s, pos: { x: 4_000, y: 3_000 }, vel: { x: -0.1, y: 0.05 } };
  const raider = createSpaceShip(2, { side: 'red', hullNumber: 72, blueprint: RAIDER_BLUEPRINT }, flight, { orders: () => [] });
  const ships: SpaceShip[] = [player, raider];
  if (withTrader) {
    const traderFlight = createFlightState('m8', 'bangBang');
    traderFlight.s = { ...traderFlight.s, pos: { x: 8_000, y: 0 } };
    ships.push(createSpaceShip(3, { side: 'neutral', hullNumber: 31 }, traderFlight, { orders: () => [] }));
  }
  // A charted radar beacon near the raider: passive radar places echoes only of a transmitter whose position it knows, and a weak beacon lights only what is near it.
  // Beside the raider, not behind it: an echo from near the baseline hides in the beacon's direct pulse.
  const environment = emptyEnvironment();
  if (withTrader) environment.objects.push({ id: 900, kind: 'beacon', pos: { x: 4_500, y: 2_000 }, vel: { x: 0, y: 0 }, rcs: 0, ir: 0, channel: 2 });
  const encounter = createEncounter(7, ships, environment);
  return { helm, player, raider, encounter, ships };
}

/** Run to `minutes` of game time; call `each` every tick. */
function runTo(encounter: Encounter, minutes: number, each: () => void = () => {}): void {
  while (encounter.tick * SIM_DT < minutes * 60) {
    stepEncounter(encounter, SIM_DT);
    each();
  }
}

const now = (encounter: Encounter) => encounter.tick * SIM_DT;
const trackOf = (ship: SpaceShip, key: number) => ship.sensors.tracker.tracks.find((t) => t.key === key && t.pos !== null);

// At the default warp (x60) a game minute is a real second: a shootable track should take 30-90 s.
test('search at a close RANGE refines a 5,000 km contact over more than an hour', () => {
  const { helm, player, raider, encounter } = scene();
  helm.push({ kind: 'radar', on: true });
  helm.push({ kind: 'radarRange', km: 7_500 });
  runTo(encounter, 5);
  expect(trackUncertainty(trackOf(player, raider.id)!, now(encounter))).toBeGreaterThan(150);
  runTo(encounter, 45);
  expect(trackUncertainty(trackOf(player, raider.id)!, now(encounter))).toBeGreaterThan(60);
  runTo(encounter, 110);
  expect(trackUncertainty(trackOf(player, raider.id)!, now(encounter))).toBeLessThan(60);
}, 120_000);

test('LOCK refines faster than search: a 5,000 km contact is good enough to shoot after 30-60 minutes', () => {
  const { helm, player, raider, encounter } = scene();
  helm.push({ kind: 'radar', on: true });
  helm.push({ kind: 'radarRange', km: 7_500 });
  helm.push({ kind: 'fireControl', on: true });
  let locked = false;
  const lock = () => {
    const track = player.sensors.tracker.tracks.find((t) => t.key === raider.id && t.status === 'confirmed');
    if (track && !locked) {
      helm.push({ kind: 'lock', track: track.number });
      locked = true;
    }
  };
  runTo(encounter, 30, lock);
  expect(locked).toBe(true);
  expect(trackUncertainty(trackOf(player, raider.id)!, now(encounter))).toBeGreaterThan(60);
  runTo(encounter, 60, lock);
  expect(trackUncertainty(trackOf(player, raider.id)!, now(encounter))).toBeLessThan(60);
}, 120_000);

test('a track fed only by passive radar stays coarse: never better than 100 km', () => {
  const { player, raider, encounter } = scene(true);
  let best = Infinity;
  runTo(encounter, 30, () => {
    const track = trackOf(player, raider.id);
    if (track && track.status === 'confirmed') best = Math.min(best, trackUncertainty(track, now(encounter)));
  });
  expect(best).toBeLessThan(Infinity);
  expect(best).toBeGreaterThan(100);
}, 120_000);

test('no number of perfect plots refines a track below its sensor accuracy', () => {
  const tracker = createTracker();
  for (let k = 0; k < 2_000; k++) {
    updateTracker(tracker, [{
      kind: 'radar', objectId: 2, pos: { x: 5_000, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 11, perRcs: 1, bearing: 0, range: 5_000,
      errAlong: 0.01, errCross: 0.01, snr: 1e6, accuracy_km: 10, refinement: 1,
    }], [], k * 10, { x: 0, y: 0 });
  }
  const track = tracker.tracks.find((t: Track) => t.key === 2)!;
  expect(track.bias!.sigma).toBeCloseTo(10, 6);
  expect(trackUncertainty(track, 2_000 * 10)).toBeGreaterThanOrEqual(10);
});
