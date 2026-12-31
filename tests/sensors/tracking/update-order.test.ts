/**
 * Update order: each ship's CMS reads the snapshot taken
 * for the sensing phase and writes only its own ship, so running the ships in reverse order leaves
 * every picture, warning and LOCK unchanged.
 */
import { expect, test } from 'vitest';
import { createEncounter, emptyEnvironment, stepEncounter, type Encounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm, type SpaceShip } from '../../../src/sim/ship/spaceShip';
import { setFlightStep } from '../../../src/sim/ship/flightState';
import { eFaction, eSide } from '../../../src/sim/ship/enums';
import { KESTREL_BLUEPRINT, type ShipBlueprint } from '../../../src/sim/blueprints';
import { FLEET_PROJECTS } from '../../../src/sim/fleetBlueprints';
import type { Vec2 } from '../../../src/sim/vec';
import { eTrackStatus } from '../../../src/sim/sensors/enums';

const empire = Object.values(FLEET_PROJECTS[eFaction.SolarEmpire]).flat();

function hull(id: number, side: eSide, blueprint: ShipBlueprint, pos: Vec2, vel: Vec2): SpaceShip {
  const ship = createSpaceShip(id, { side, hullNumber: id + 10, blueprint }, new PlayerHelm());
  ship.helm.s.pos = { ...pos };
  ship.helm.s.vel = { ...vel };
  setFlightStep(ship.helm, 1);
  applyOrder(ship, { kind: 'coast' });
  applyOrder(ship, { kind: 'channel', channel: id % 4 });
  applyOrder(ship, { kind: 'radar', on: true });
  applyOrder(ship, { kind: 'fireControl', on: true });
  return ship;
}

/** Two squadrons searching each other 2,000–4,000 km apart, transponders on. */
function battle(reverseSensing: boolean): Encounter {
  const ships = [
    hull(1, eSide.Blue, KESTREL_BLUEPRINT, { x: 0, y: 0 }, { x: 0.02, y: 0 }),
    hull(2, eSide.Blue, KESTREL_BLUEPRINT, { x: -500, y: 700 }, { x: 0.02, y: -0.01 }),
    hull(3, eSide.Blue, KESTREL_BLUEPRINT, { x: -500, y: -700 }, { x: 0.01, y: 0.01 }),
    hull(4, eSide.Red, empire[0], { x: 3_000, y: 400 }, { x: -0.03, y: 0 }),
    hull(5, eSide.Red, empire[1 % empire.length], { x: 3_500, y: -900 }, { x: -0.02, y: 0.01 }),
    hull(6, eSide.Red, empire[2 % empire.length], { x: 2_200, y: 1_600 }, { x: -0.01, y: -0.02 }),
  ];
  const encounter = createEncounter(11, ships, emptyEnvironment());
  encounter.reverseSensing = reverseSensing;
  return encounter;
}

/** What each ship's crew knows: its tracks with their estimates and calls, its LOCK and its warnings. */
function pictures(encounter: Encounter): string {
  return JSON.stringify(encounter.ships.map(ship => ({
    id: ship.id,
    lock: ship.sensors.radar.lock,
    rwr: ship.rwr,
    tracks: ship.sensors.contacts.Records.map(track => ({ ...track })),
  })));
}

test('reversing the sensing order leaves every picture unchanged', () => {
  const forward = battle(false);
  const reverse = battle(true);
  let locked = false;
  for (let second = 0; second < 300; second++) {
    // Each ship locks its lowest confirmed track once it has one, so the LOCK and the RWR take part.
    for (const encounter of [forward, reverse]) {
      for (const ship of encounter.ships) {
        const target = ship.sensors.contacts.Records.find(track => track.pos !== null && track.status === eTrackStatus.Confirmed);
        if (ship.sensors.radar.lock === null && target) applyOrder(ship, { kind: 'lock', track: target.number });
      }
      stepEncounter(encounter, 1);
    }
    locked ||= forward.ships.some(ship => ship.sensors.radar.lock !== null);
    expect(pictures(reverse)).toBe(pictures(forward));
  }
  expect(locked).toBe(true);
  expect(forward.ships.every(ship => ship.sensors.contacts.Records.length > 0)).toBe(true);
});
