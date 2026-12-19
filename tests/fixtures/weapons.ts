import { expect } from 'vitest';
import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter, type Encounter } from '../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type Order, type SpaceShip } from '../../src/sim/ship/spaceShip';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { WEAPON_TUNING } from '../../src/sim/weapons/tuning';
import { PDS_SETS } from '../../src/sim/weapons/pdsBlueprints';
import { KESTREL_BLUEPRINT, type ShipBlueprint } from '../../src/sim/blueprints';
import { type Torpedo } from '../../src/sim/weapons/torpedo';
import { eTubeSize, eSide } from '../../src/sim/ship/enums';
import { eTrackStatus } from '../../src/sim/sensors/enums';

/** A track refined by LOCK well inside a SARH seeker's basket: the player's shot in these tests, km. */
export const REFINED_KM = 60;

/** The tube and salvo mechanics are tested on a four-tube corvette, whatever the current design carries. */
export const FOUR_TUBES: ShipBlueprint = { ...KESTREL_BLUEPRINT, tubes: 4, loadout: { sarh: 10, arm: 6 } };

/** These trials start with SARH in every tube, the magazine adjusted (a ship sails with the types in turn). */
export function sarhTubes(ship: SpaceShip): void {
  for (const tube of ship.weapons.tubes) {
    if (tube.loaded && tube.loaded !== 'sarh') {
      ship.weapons.stores[tube.loaded]++;
      ship.weapons.stores.sarh--;
    }
    tube.load = 'sarh';
    tube.loaded = 'sarh';
  }
}

export function duel(range = 4_000, raiderBlueprint = FOUR_TUBES, playerBlueprint = FOUR_TUBES): { player: SpaceShip; raider: SpaceShip; encounter: Encounter; step: (s: number) => void; order: (o: Order) => void } {
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: playerBlueprint }, new PlayerHelm());
  const raiderFlight = createDefaultFlight(raiderBlueprint);
  raiderFlight.s = { ...raiderFlight.s, pos: { x: range, y: 1_000 }, vel: { x: -0.2, y: 0.05 } };
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, blueprint: raiderBlueprint }, raiderFlight, { orders: () => [] });
  if (playerBlueprint === FOUR_TUBES) sarhTubes(player);
  const encounter = createEncounter(5, [player, raider]);
  const step = (seconds: number): void => {
    for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  };
  return { player, raider, encounter, step, order: (o) => (player.controller as PlayerHelm).push(o) };
}

export function raiderTrack(player: SpaceShip, raider: SpaceShip): number {
  return player.sensors.contacts.Records.find((t) => t.key === raider.id && t.status === eTrackStatus.Confirmed)!.number;
}

/** Hull percent after `points` of damage to an intact ship. */
export const hullAfter = (ship: SpaceShip, points: number) => WEAPON_TUNING.hull.points * (1 - points / ship.units.hull.structure.spec.maxIntegrity);

/** Hull percent after one burst of `points` on an intact ship: the struck section's frame takes it all, down to zero. */
export function hullAfterBurst(ship: SpaceShip, points: number): number {
  const spec = ship.units.hull.structure.spec;
  const section = ship.lastHit?.section;
  const frame = section === undefined ? Infinity : (spec.sectionShare[section] ?? Infinity) * spec.maxIntegrity;
  return hullAfter(ship, Math.min(points, frame));
}

/** Search, LOCK and wait until the track is good enough to shoot; returns the track number. */
export function lockAndRefine({ player, raider, step, order }: ReturnType<typeof duel>): number {
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const number = raiderTrack(player, raider);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track: number });
  const track = player.sensors.contacts.Records.find((item) => item.number === number)!;
  for (let s = 0; s < 3_600 && (!player.units.avionics.fireControl.HasSolution || track.uncertainty > REFINED_KM); s += 10) step(10);
  expect(player.units.avionics.fireControl.HasSolution).toBe(true);
  expect(track.uncertainty).toBeLessThan(REFINED_KM);
  return number;
}

/** A point defence that kills at once: for tests of the engagement, not of its odds. */
export const SURE_PDS = { ...KESTREL_BLUEPRINT, pds: { ...PDS_SETS.corvette, killRate_s: 1_000 } };

/** A round placed by hand: its Δv, place and motion, aiming far down +x so nothing ever fuses it. */
export function placedRound(encounter: Encounter, ownerId: number, pos: { x: number; y: number }, deltaVLeft: number, held = false): Torpedo {
  const time = encounter.tick * SIM_DT;
  const round: Torpedo = {
    id: encounter.nextTorpedoId++, ownerId, launchNumber: 1, trackNumber: 99, type: 'sarh', size: eTubeSize.Standard, mode: null, closest: null,
    pos, vel: { x: 0, y: 0 }, launchVelocity: { x: 0, y: 0 }, deltaVLeft, homing: null, seekerOn: false, burning: false,
    aim: { pos: { x: pos.x + 1_000_000, y: pos.y }, vel: { x: 0, y: 0 }, time }, launched: time, held,
  };
  encounter.torpedoes.push(round);
  return round;
}

/** Steps the duel in 10 s chunks until `done`, at most `max_s`: the time it took, or Infinity. */
export function stepUntil(step: (s: number) => void, done: () => boolean, max_s: number): number {
  for (let t = 0; t <= max_s; t += 10) {
    if (done()) return t;
    step(10);
  }
  return Infinity;
}
