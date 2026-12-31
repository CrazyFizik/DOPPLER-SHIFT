import { expect, test } from 'vitest';
import { createEncounter, stepEncounter, streamFor } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState, predictFlightTrack } from '../src/sim/ship/flightState';
import { createSpaceShip, interrogate, PlayerHelm, shipMass, type Controller, type Order } from '../src/sim/ship/spaceShip';
import { KESTREL_BLUEPRINT, massBudget } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { allUnits } from '../src/sim/ship/units';
import { identityLabel, pennantOf, rankOf } from '../src/sim/ship/registry';
import { shipView } from '../src/sim/ship/view';
import { AUTOPILOT_TIER } from '../src/sim/flight/installed';
import { vec } from '../src/sim/vec';
import { eStreamPurpose } from '../src/sim/enums';
import { eSide, eShipType } from '../src/sim/ship/enums';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

test('the Burevestnik units add up to its mass budget: 422 t dry, 1,222 t wet', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.Reactive), new PlayerHelm());
  const dry = allUnits(ship.units).reduce((sum, unit) => sum + unit.installedMass(), 0);
  expect(dry).toBe(massBudget(KESTREL_BLUEPRINT).dry);
  expect(shipMass(ship)).toBe(massBudget(KESTREL_BLUEPRINT).wet);
  expect(shipMass(ship)).toBe(1222);
});

/** An AI stand-in: gives its script's orders on their ticks. */
class Scripted implements Controller {
  tick = 0;
  constructor(private readonly script: Map<number, Order[]>) {}
  orders(): Order[] {
    return this.script.get(this.tick++) ?? [];
  }
}

test('the same orders give the same motion to a player ship and an AI-controlled ship', () => {
  const helm = new PlayerHelm();
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.Reactive), helm);
  const orders: Order[] = [{ kind: 'goTo', point: vec(40, 30) }, { kind: 'addPoint', point: vec(80, 0) }];
  const ai = createSpaceShip(2, { side: eSide.Red, hullNumber: 12 }, createFlightState(eFlightModelId.M8, ePilotKind.Reactive), new Scripted(new Map([[0, orders]])));
  const encounter = createEncounter(7, [ai, player]);
  for (const order of orders) helm.push(order);
  for (let k = 0; k < 6000; k++) stepEncounter(encounter, SIM_DT);
  expect(Math.hypot(player.helm.s.pos.x, player.helm.s.pos.y)).toBeGreaterThan(1);
  expect(ai.helm.s).toEqual(player.helm.s);
  expect(ai.helm.route?.index).toBe(player.helm.route?.index);
  expect(encounter.ships.map((ship) => ship.id)).toEqual([1, 2]);
});

test('a 15-minute forecast leaves the units, the ship and every random stream untouched', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.Reactive), new PlayerHelm());
  const encounter = createEncounter(3, [ship]);
  (ship.controller as PlayerHelm).push({ kind: 'goTo', point: vec(60, -20) });
  stepEncounter(encounter, SIM_DT);
  const radar = streamFor(encounter, 1, eStreamPurpose.Radar);
  radar();
  const reference = createEncounter(3, []);
  const referenceRadar = streamFor(reference, 1, eStreamPurpose.Radar);
  referenceRadar();
  const body = structuredClone(ship.helm.s);
  const conditions = allUnits(ship.units).map((unit) => [unit.status, unit.switchedOff, unit.repair_s, unit.worn]);
  predictFlightTrack(ship.helm, Math.round(15 * 60 / SIM_DT));
  expect(ship.helm.s).toEqual(body);
  expect(allUnits(ship.units).map((unit) => [unit.status, unit.switchedOff, unit.repair_s, unit.worn])).toEqual(conditions);
  expect(radar()).toBe(referenceRadar());
});

test('random streams are per ship and purpose: a new consumer shifts no one else', () => {
  const a = createEncounter(11, []);
  const b = createEncounter(11, []);
  const first = [streamFor(a, 1, eStreamPurpose.Radar)(), streamFor(a, 1, eStreamPurpose.Radar)()];
  streamFor(b, 2, eStreamPurpose.Ai)();
  streamFor(b, 1, eStreamPurpose.Esm)();
  const second = [streamFor(b, 1, eStreamPurpose.Radar)(), streamFor(b, 1, eStreamPurpose.Radar)()];
  expect(second).toEqual(first);
  expect(streamFor(a, 1, eStreamPurpose.Esm)()).not.toBe(streamFor(a, 2, eStreamPurpose.Esm)());
});

test('all named random streams have distinct seeds including installation errors', () => {
  const encounter = createEncounter(11, []);
  const purposes = Object.values(eStreamPurpose);
  const draws = purposes.map(p => streamFor(encounter, 1, p)());
  expect(new Set(draws).size).toBe(purposes.length);
});

test('the register: Burevestnik is corvette FS, pennant F11, rank III, and its transponder answers IFF', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  expect(identityLabel(ship.identity)).toBe('Burevestnik FS F11 III');
  expect(interrogate(ship)).toEqual({ name: 'Burevestnik', shipClass: 'Burevestnik-class corvette', shipType: 'corvette', side: 'blue', pennant: 'F11', prefix: 'FS', rank: 'III' });
  ship.transponder.Switch(false);
  expect(interrogate(ship)).toBeNull();
  const view = shipView(ship);
  expect(view.identity.pennant).toBe('F11');
  expect(view.transponderOn).toBe(false);
  expect(view.tracks).toEqual([]);
});

test('the reply uses the registered name and hull class even when the rank and pennant group match Kestrel', () => {
  const frigate = createSpaceShip(2, {
    name: 'Patrol & Survey', side: eSide.Blue, hullNumber: 18, blueprint: { ...KESTREL_BLUEPRINT, name: 'Surveyor', shipType: eShipType.Frigate },
  }, new PlayerHelm());
  expect(frigate.identity.rank).toBe('III');
  expect(interrogate(frigate)).toEqual({ name: 'Patrol & Survey', shipClass: 'Surveyor', shipType: 'frigate', side: 'blue', pennant: 'F18', prefix: 'FF', rank: 'III' });
});

test('registered mass yields ranks IV, III, II and I at the band edges', () => {
  expect(rankOf(50)).toBe('IV');
  expect(rankOf(499)).toBe('IV');
  expect(rankOf(500)).toBe('III');
  expect(rankOf(1499)).toBe('III');
  expect(rankOf(1500)).toBe('II');
  expect(rankOf(4999)).toBe('II');
  expect(rankOf(5000)).toBe('I');
  expect(pennantOf(eShipType.Battlecruiser, 72)).toBe('R72');
});

test('the game ship is the M8 Kestrel with the Tier II bang-bang autopilot', () => {
  const flight = createDefaultFlight();
  expect(flight.model).toBe('m8');
  expect(flight.flight.pilot.kind).toBe('bangBang');
  expect(AUTOPILOT_TIER).toEqual({ reactive: 'I', bangBang: 'II', zem: 'III' });
});

test('a ship sails with the types aboard in its tubes in turn: Burevestnik has DUAL in tube 1 and ARM in tube 2', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  expect(ship.Bay.Tubes.map((tube) => [tube.load, tube.loaded])).toEqual([['dual', 'dual'], ['arm', 'arm']]);
  expect(ship.Bay.Stores).toEqual({ sarh: 0, dual: 15, cmd: 8, arm: 7 });
});

test('IFF: an open transponder answers anyone; dark, a navy answers only its own side', () => {
  const ship = createSpaceShip(1, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  const blue = createSpaceShip(2, { side: eSide.Blue, hullNumber: 73 }, createDefaultFlight(), new PlayerHelm());
  const red = createSpaceShip(3, { side: eSide.Red, hullNumber: 74 }, createDefaultFlight(), new PlayerHelm());
  expect(interrogate(ship, blue)?.name).toBe(ship.identity.name);
  ship.transponder.Switch(false);
  expect(interrogate(ship, blue)).toBeNull();
  expect(interrogate(ship, red)?.name).toBe(ship.identity.name);
});
