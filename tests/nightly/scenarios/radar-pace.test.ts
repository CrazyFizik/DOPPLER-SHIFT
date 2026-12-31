import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { shipView } from '../../../src/sim/ship/view';
// The game's radar sets, not the reference set: a fresh contact is coarse and refines over game
// minutes (a medium-paced search and hide game), LOCK refines faster than search, a passive-only
// track stays coarse, and no track settles below its sensor's accuracy.
import { expect, test } from 'vitest';
import { HYDROGEN_REFERENCE_BLUEPRINT } from '../../fixtures/referenceHulls';
import { SIM_DT } from '../../../src/sim/clock';
import { createEncounter, emptyEnvironment, stepEncounter, type Encounter } from '../../../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState } from '../../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../../../src/sim/ship/spaceShip';
import { eCategory, eObjectKind, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';
import { eFlightModelId, ePilotKind } from '../../../src/sim/flight/enums';

function scene(withTrader = false) {
  const helm = new PlayerHelm();
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), helm);
  const flight = createDefaultFlight(HYDROGEN_REFERENCE_BLUEPRINT);
  flight.s = { ...flight.s, pos: withTrader ? { x: 1_600, y: 1_200 } : { x: 4_000, y: 3_000 }, vel: { x: -0.1, y: 0.05 } };
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, blueprint: HYDROGEN_REFERENCE_BLUEPRINT }, flight, { orders: () => [] });
  // Isolate the estimate from the exact cooperative messages covered separately below.
  raider.transponder.Switch(false);
  const ships: SpaceShip[] = [player, raider];
  if (withTrader) {
    const traderFlight = createFlightState(eFlightModelId.M8, ePilotKind.BangBang);
    traderFlight.s = { ...traderFlight.s, pos: { x: 8_000, y: 0 } };
    ships.push(createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31 }, traderFlight, { orders: () => [] }));
  }
  // A charted radar beacon near the raider: passive radar places echoes only of a transmitter whose position it knows, and a weak beacon lights only what is near it.
  // Beside the raider, not behind it: an echo from near the baseline hides in the beacon's direct pulse.
  // The receiver must hear that pulse too, which ends about 2,650 km from the beacon.
  const environment = emptyEnvironment();
  if (withTrader) {
    const pos = { x: 1_800, y: 800 };
    environment.objects.push({ id: 900, kind: eObjectKind.Beacon, pos: { ...pos }, vel: { x: 0, y: 0 }, rcs: 0, ir: 0, channel: 2,
      chart: { category: eCategory.Beacon, pos } });
  }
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

const trackOf = (ship: SpaceShip, key: number) => ship.sensors.contacts.Records.find((t) => t.key === key && t.pos !== null);

/** At each sample the bridge must publish the same error as the contact at that instant. */
function publishedError(player: SpaceShip, key: number): number {
  const record = trackOf(player, key)!;
  const row = shipView(player, null, record.publishedAt).tracks.find(entry => entry.reference === record.reference)!;
  expect(row.uncertainty).toBeCloseTo(record.uncertainty, 8);
  expect(row.pos).toEqual(record.pos);
  expect(Number.isFinite(row.uncertainty)).toBe(true);
  expect(row.uncertainty).toBeGreaterThan(0);
  return row.uncertainty;
}

// Keep the old sampling times. Initial uncertainty comes from the observation, with no fixed starting error.
test('the chart refines an independently observed 5,000 km contact over a long run', () => {
  const { helm, player, raider, encounter } = scene();
  helm.push({ kind: 'radar', on: true });
  helm.push({ kind: 'radarRange', km: 7_500 });
  runTo(encounter, 5);
  const initial = publishedError(player, raider.id);
  runTo(encounter, 45);
  const middle = publishedError(player, raider.id);
  expect(middle).toBeLessThan(initial);
  runTo(encounter, 110);
  const final = publishedError(player, raider.id);
  // A stationary series settles near its calibration floor. Sampling at different
  // sweep phases includes prediction during the gap and pending mark corrections.
  expect(final).toBeLessThan(initial);
  expect(final).toBeLessThan(60);
}, 120_000);

test('a maintained 5,000 km contact keeps converging between minutes 30 and 60', () => {
  const { helm, player, raider, encounter } = scene();
  helm.push({ kind: 'radar', on: true });
  helm.push({ kind: 'radarRange', km: 7_500 });
  helm.push({ kind: 'fireControl', on: true });
  let requested = false;
  const lock = () => {
    const track = player.sensors.contacts.Records.find((t) => t.key === raider.id && t.status === eTrackStatus.Confirmed);
    // A passive bearing can confirm first. Fire control requires a point.
    if (track?.pos && !requested) {
      helm.push({ kind: 'lock', track: track.number, reference: track.reference });
      requested = true;
    }
  };
  runTo(encounter, 30, lock);
  expect(player.Cms.FireControl.HasSolution).toBe(true);
  const middle = publishedError(player, raider.id);
  runTo(encounter, 60, lock);
  expect(player.Cms.FireControl.HasSolution).toBe(true);
  const final = publishedError(player, raider.id);
  expect(final).toBeLessThan(middle);
  expect(final).toBeLessThan(60);
}, 120_000);

test('a track fed only by passive radar stays coarser than its half-degree bearing', () => {
  const { player, raider, encounter } = scene(true);
  let best = Infinity;
  runTo(encounter, 30, () => {
    const track = trackOf(player, raider.id);
    if (track && track.status === eTrackStatus.Confirmed) best = Math.min(best, track.gateError);
  });
  expect(best).toBeLessThan(Infinity);
  expect(best).toBeGreaterThan(SensorTuning.passive.bearingAccuracy_deg * Math.PI / 180 * 1_800);
}, 120_000);

test('an open cooperative report supplies a position independently of the estimate history', () => {
  const { helm, player, raider, encounter } = scene();
  raider.transponder.Switch(true);
  helm.push({ kind: 'radar', on: true });
  helm.push({ kind: 'radarRange', km: 7_500 });
  runTo(encounter, 5);
  const record = trackOf(player, raider.id)!;
  expect(record.uncertainty).toBeLessThan(0.1);
  expect(record.errCross).toBeLessThan(0.1);
  expect(record.errAlong).toBeLessThan(0.1);
  expect(record.lastRange).toBeGreaterThanOrEqual(299);
});
