import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { applyShipDamage, operationalUnits, syncFlightUnits } from '../src/sim/ship/damage';
import type { SubSystem } from '../src/sim/ship/subsystem';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState, predictFlightTrack, stepFlightState } from '../src/sim/ship/flightState';
import type { FlightModelId } from '../src/sim/flight/installed';
import { applyOrder, createSpaceShip, PlayerHelm, pdsAmmo } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { updateTracker } from '../src/sim/sensors/tracker';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { pickContact } from '../src/game/contactSelection';
import { TRADER_BLUEPRINT } from '../src/sim/blueprints';
import { EW_SUITES } from '../src/sim/sensors/ewBlueprints';

function ship() {
  return createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
}

/** Choose a module (a roll, or the unit itself) and then the severity of an otherwise ordinary hit. */
function hit(target: ReturnType<typeof ship>, module: number | SubSystem, severity: number) {
  const units = operationalUnits(target);
  const roll = typeof module === 'number' ? module : (units.indexOf(module) + 0.5) / units.length;
  const rolls = [roll, severity];
  // 60 % of the hull's hit points.
  applyShipDamage(target, 0.6 * target.units.hull.structure.spec.maxPoints, () => rolls.shift()!);
}

test('a hit updates the installed structure and one subsystem; destruction uses the same hull health', () => {
  const target = ship();
  hit(target, target.units.weapons.bay, 0);
  expect(target.weapons.hull).toBe(40);
  expect(target.units.hull.structure.condition).toEqual({ status: 'damaged', health: 0.4 });
  expect(target.units.weapons.bay.status).toBe('offline');
  expect(shipView(target).weapons.tubesReady).toBe(0);
  expect(target.lastHit?.unit).toBe(target.units.weapons.bay.spec.name);
  hit(target, 0.01, 0.9);
  expect(target.units.hull.structure.status).toBe('destroyed');
  expect(shipView(target).weapons.destroyed).toBe(true);
});

test('the damage display keeps its own hit snapshot and cached contacts remain selectable with offline equipment', () => {
  const target = ship();
  for (const time of [-120, -60, 0]) {
    updateTracker(target.sensors.tracker, [{
      kind: 'radar', objectId: 2, pos: { x: 100, y: 0 }, radial: 0, bearing: 0,
      range: 100, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
    }], [], time, target.helm.s.pos);
  }
  hit(target, target.units.avionics.radar, 0);
  target.units.flight.computer.condition = { health: 0, status: 'offline' };
  const view = shipView(target);
  expect(view.radar.available).toBe(false);
  expect(view.navigationEffectiveness).toBe(0);
  expect(view.lastHit).toEqual(target.lastHit);
  expect(view.lastHit).not.toBe(target.lastHit);
  // The symbol stands where the ship believes the contact is (with its first-estimate offset, §7.2.1).
  expect(pickContact(view, view.tracks[0].pos!, 1)).toEqual({ kind: 'track', number: view.tracks[0].number });
});

test('damaged engines reduce actual and forecast thrust without accumulating a second penalty', () => {
  const target = ship();
  const full = target.helm.flight.propulsion.accelNow(target.helm.s.propellant);
  hit(target, 0.01, 0.9);
  const fraction = target.units.flight.mainEngine.effectiveness();
  expect(fraction).toBeGreaterThan(0);
  expect(fraction).toBeLessThan(1);
  expect(target.helm.flight.propulsion.accelNow(target.helm.s.propellant)).toBeCloseTo(full * fraction, 12);
  applyOrder(target, { kind: 'goTo', point: { x: 0, y: 100 } });
  const forecast = predictFlightTrack(target.helm, 10);
  for (let k = 0; k < 10; k++) stepFlightState(target.helm, SIM_DT);
  expect(target.helm.s.pos).toEqual(forecast[forecast.length - 1].pos);
});

test('offline computer drops its route, rejects new orders and clears a cached sandbox flight order on installation', () => {
  const target = ship();
  applyOrder(target, { kind: 'goTo', point: { x: 60, y: 90 } });
  hit(target, target.units.flight.computer, 0);
  applyOrder(target, { kind: 'stop' });
  applyOrder(target, { kind: 'goTo', point: { x: 10, y: 50 } });
  expect(target.helm.orderKind).toBe('coast');
  expect(target.helm.route).toBeNull();
  const cached = createSpaceShip(2, { side: 'blue', hullNumber: 12 }, createFlightState('m2'), new PlayerHelm());
  for (const order of [{ kind: 'goTo', point: { x: 10, y: 50 } }, { kind: 'stop' }] as const) {
    applyOrder(cached, order);
    expect(cached.helm.orderKind).toBe(order.kind);
    target.helm = cached.helm;
    syncFlightUnits(target);
    expect(target.helm.orderKind).toBe('coast');
    expect(target.helm.route).toBeNull();
    const revision = target.helm.version;
    syncFlightUnits(target);
    expect(target.helm.version).toBe(revision);
  }
});

test('engineering telemetry reports delivered main thrust and RCS against the original ratings', () => {
  for (const module of [0, 0.3]) {
    const target = ship();
    target.helm.s = { ...target.helm.s, vel: { x: 0, y: -0.2 }, angVel: 0.01 };
    hit(target, module, 0.9);
    applyOrder(target, { kind: 'stop' });
    const drive = target.helm.flight;
    if (!('brake' in drive)) throw new Error('Expected the M8 drive');
    const raw = drive.brake(target.helm.s, SIM_DT);
    expect(raw.throttle).toBeGreaterThan(0);
    expect(Math.abs(raw.rcsTorque!)).toBeGreaterThan(0);
    stepFlightState(target.helm, SIM_DT);
    expect(target.helm.thrust).toBeCloseTo(raw.throttle * target.units.flight.mainEngine.effectiveness(), 12);
    expect(target.helm.rcsTorque).toBeCloseTo(raw.rcsTorque! * target.units.flight.rcs.effectiveness(), 12);
  }
});

test('offline sensors receive no plots and an offline PDS cannot fire', () => {
  const target = ship();
  const other = createSpaceShip(2, { side: 'red', hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  applyOrder(target, { kind: 'radar', on: true });
  applyOrder(target, { kind: 'fireControl', on: true });
  hit(target, target.units.avionics.radar, 0);
  expect(target.sensors.radar).toMatchObject({ on: false, fireControlOn: false, lock: null });
  hit(other, other.units.weapons.pds, 0);
  applyOrder(target, { kind: 'radar', on: true });
  applyOrder(target, { kind: 'fireControl', on: true });
  expect(shipView(target).radar).toMatchObject({ available: false, on: false, fireControlOn: false });
  const encounter = createEncounter(7, [target, other]);
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, launchNumber: 1, ownerId: target.id, trackNumber: 1, pos: { x: 30, y: 0 }, vel: { x: 0, y: 0 },
    deltaVLeft: 0, homing: other.id, seekerOn: true, type: 'fast', mode: 'active', closest: null, burning: false,
    aim: { pos: { ...other.helm.s.pos }, vel: { x: 0, y: 0 }, time: 0 }, launched: 0,
  });
  const ammo = pdsAmmo(other);
  for (let i = 0; i < 600; i++) stepEncounter(encounter, SIM_DT);
  expect(target.sensors.tracker.tracks).toHaveLength(0);
  expect(encounter.snapshot.find((s) => s.id === target.id)?.radar).toBeNull();
  expect(shipView(other).weapons.pds.effectiveness).toBe(0);
  expect(pdsAmmo(other)).toBe(ammo);
  expect(encounter.torpedoes).toHaveLength(1);
});

test('an impaired bay reloads more slowly while an offline bay keeps its magazine and cannot launch', () => {
  for (const severity of [0.9, 0]) {
    const target = ship();
    hit(target, target.units.weapons.bay, severity);
    const encounter = createEncounter(2, [target]);
    for (const time of [-120, -60, 0]) {
      updateTracker(target.sensors.tracker, [{
        kind: 'radar', objectId: 2, pos: { x: 100, y: 0 }, radial: 0, bearing: 0,
        range: 100, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
      }], [], time, target.helm.s.pos);
    }
    const track = target.sensors.tracker.tracks[0];
    applyOrder(target, { kind: 'launch', track: track.number });
    stepEncounter(encounter, SIM_DT);
    const bay = target.units.weapons.bay.effectiveness();
    if (bay > 0) {
      expect(encounter.torpedoes).toHaveLength(1);
      expect(target.weapons.tubes[0].readyAt).toBeCloseTo(SIM_DT + WEAPON_TUNING.tubes.reload_s / bay);
    } else {
      expect(encounter.torpedoes).toHaveLength(0);
      expect(target.weapons.magazine).toBe(Object.values(target.blueprint.loadout).reduce((sum, n) => sum + (n ?? 0), 0));
    }
  }
});

test.each(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'] as FlightModelId[])(
  '%s remains finite with an offline drive or RCS throughout a route and its forecast', (model) => {
    for (const module of [0.0, 0.3]) {
      const target = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createFlightState(model, 'bangBang'), new PlayerHelm());
      target.helm.s = { ...target.helm.s, vel: { x: 0.1, y: 0.2 } };
      hit(target, module, 0);
      applyOrder(target, { kind: 'goTo', point: { x: 0, y: 50 } });
      const forecast = predictFlightTrack(target.helm, 30);
      const end = forecast[forecast.length - 1];
      for (let i = 0; i < 30; i++) stepFlightState(target.helm, SIM_DT);
      expect(Number.isFinite(end.pos.x) && Number.isFinite(end.pos.y)).toBe(true);
      expect(target.helm.s.pos).toEqual(end.pos);
      if (module === 0) expect(target.helm.thrust).toBe(0);
      if (module === 0.3) expect(target.helm.rcsTorque).toBe(0);
    }
  });

test('the EW suite is a unit of its own: offline it stops jammer, DRFM and decoys while the radar works on', () => {
  const target = ship();
  applyOrder(target, { kind: 'jammer', on: true });
  expect(target.ew.jammer).toBe(true);
  target.units.avionics.ew.condition = { status: 'offline', health: 0 };
  hit(target, 0.99, 0.9);
  expect(target.ew.jammer).toBe(false);
  const kits = target.ew.chaff;
  for (const order of [{ kind: 'jammer', on: true }, { kind: 'drfm' }, { kind: 'chaff' }] as const) applyOrder(target, order);
  expect(target.ew).toMatchObject({ jammer: false, chaff: kits, pendingDrops: 0 });
  expect(target.ew.drfm.requested).toBe(false);
  expect(shipView(target).ew.available).toBe(false);
  applyOrder(target, { kind: 'radar', on: true });
  expect(shipView(target).radar.on).toBe(true);
});

test('offline sensor electronics leave the EW suite jamming', () => {
  const target = ship();
  applyOrder(target, { kind: 'jammer', on: true });
  target.units.avionics.sensors.condition = { status: 'offline', health: 0 };
  hit(target, 0.99, 0.9);
  expect(shipView(target).radar.available).toBe(false);
  expect(shipView(target).sensorsAvailable).toBe(false);
  expect(target.ew.jammer).toBe(true);
  expect(shipView(target).ew.available).toBe(true);
});

test('a merchant fit has decoys but nothing that transmits', () => {
  const trader = createSpaceShip(3, { side: 'neutral', hullNumber: 31, blueprint: TRADER_BLUEPRINT }, createDefaultFlight(), new PlayerHelm());
  applyOrder(trader, { kind: 'jammer', on: true });
  applyOrder(trader, { kind: 'drfm' });
  expect(trader.ew.jammer).toBe(false);
  expect(trader.ew.drfm.requested).toBe(false);
  expect(trader.ew.chaff).toBe(EW_SUITES.merchant.decoyKits);
  const units = trader.units.avionics;
  expect(units.sensors.spec.mass_t + units.radar.spec.mass_t + units.ew.spec.mass_t).toBe(TRADER_BLUEPRINT.payload.sensors_t);
});
