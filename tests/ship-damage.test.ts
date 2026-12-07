import { expect, test } from 'vitest';
import { eReport } from '../src/game/enums';
import { SIM_DT } from '../src/sim/clock';
import { applyShipDamage, applyUnitConsequences, awaitingRepairOrder, criticalChance, damageUnit, repairQueue, repairShip, isSwitchedOff, operationalUnits, repairTime, sectionHealth, orderRepair, repairable, repairStack, stepUnitRepairs, unitHitPoints, switchable, syncFlightUnits, toggleUnit } from '../src/sim/ship/damage';
import { createRng } from '../src/sim/rng';
import type { SubSystem } from '../src/sim/ship/subsystem';
import { unitsInSection } from '../src/sim/ship/units';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState, predictFlightTrack, stepFlightState } from '../src/sim/ship/flightState';

import { applyOrder, createSpaceShip, PlayerHelm, pdsAmmo } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { updateTracker } from '../src/sim/sensors/tracker';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { pickContact } from '../src/game/contactSelection';
import { combatFeedback } from '../src/game/combatFeedback';
import { TRADER_BLUEPRINT } from '../src/sim/blueprints';
import { EW_SUITES } from '../src/sim/sensors/ewBlueprints';
import { eUnitStatus, eSide, eSection, eHitSide } from '../src/sim/ship/enums';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import { eRangeSensor } from '../src/sim/sensors/enums';
import { eGuidanceMode } from '../src/sim/weapons/enums';

function ship() {
  return createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
}

/**
 * A hit of 60 % of the hull on a chosen unit (by a roll over the working units, or the unit itself):
 * severity under 0.4 puts it out, otherwise it loses half its health. These tests check what a
 * casualty does to the ship, not the dice that pick it (those are tested below).
 */
function hit(target: ReturnType<typeof ship>, module: number | SubSystem, severity: number) {
  const units = operationalUnits(target);
  const unit = typeof module === 'number' ? units[Math.min(units.length - 1, Math.floor(module * units.length))] : module;
  target.units.hull.structure.hitPoints -= 0.6 * target.units.hull.structure.spec.maxPoints;
  if (!target.weapons.destroyed) {
    unit.condition = severity < 0.4 ? { status: eUnitStatus.Offline, health: 0 } : { status: eUnitStatus.Damaged, health: Math.max(0, unit.health - 0.5) };
    target.lastHit = { unit: unit.spec.systemType, section: unit.spec.section, status: unit.status };
  }
  applyUnitConsequences(target);
}

test('a hit updates the installed structure and one subsystem; destruction uses the same hull health', () => {
  const target = ship();
  hit(target, target.units.weapons.bay, 0);
  expect(target.weapons.hull).toBe(40);
  expect(target.units.hull.structure.condition).toEqual({ status: 'damaged', health: 0.4 });
  expect(target.units.weapons.bay.status).toBe('offline');
  expect(shipView(target).weapons.tubesReady).toBe(0);
  expect(target.lastHit?.unit).toBe(target.units.weapons.bay.spec.systemType);
  hit(target, 0.01, 0.9);
  expect(target.units.hull.structure.status).toBe('destroyed');
  expect(shipView(target).weapons.destroyed).toBe(true);
});

test('the damage display keeps its own hit snapshot and cached contacts remain selectable with offline equipment', () => {
  const target = ship();
  for (const time of [-120, -60, 0]) {
    updateTracker(target.sensors.tracker, [{
      kind: eRangeSensor.Radar, objectId: 2, pos: { x: 100, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
      range: 100, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
    }], [], time, target.helm.s.pos);
  }
  hit(target, target.units.avionics.radar, 0);
  target.units.flight.computer.condition = { health: 0, status: eUnitStatus.Offline };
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
  const cached = createSpaceShip(2, { side: eSide.Blue, hullNumber: 12 }, createFlightState(eFlightModelId.M2), new PlayerHelm());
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
  const other = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  applyOrder(target, { kind: 'radar', on: true });
  applyOrder(target, { kind: 'fireControl', on: true });
  hit(target, target.units.avionics.radar, 0);
  // The search radar fails alone: the fire-control radar is a separate unit.
  expect(target.sensors.radar).toMatchObject({ on: false, fireControlOn: true });
  hit(target, target.units.avionics.fireControl, 0);
  expect(target.sensors.radar).toMatchObject({ on: false, fireControlOn: false, lock: null });
  hit(other, other.units.weapons.pds, 0);
  applyOrder(target, { kind: 'radar', on: true });
  applyOrder(target, { kind: 'fireControl', on: true });
  expect(shipView(target).radar).toMatchObject({ available: false, on: false, fireControlOn: false });
  const encounter = createEncounter(7, [target, other]);
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, launchNumber: 1, ownerId: target.id, trackNumber: 1, pos: { x: 30, y: 0 }, vel: { x: 0, y: 0 },
    deltaVLeft: 0, homing: other.id, seekerOn: true, type: 'fast', mode: eGuidanceMode.Active, closest: null, burning: false,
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
        kind: eRangeSensor.Radar, objectId: 2, pos: { x: 100, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
        range: 100, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
      }], [], time, target.helm.s.pos);
    }
    const track = target.sensors.tracker.tracks[0];
    applyOrder(target, { kind: 'fireControl', on: true });
    applyOrder(target, { kind: 'lock', track: track.number });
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

test.each([eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4, eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8] as eFlightModelId[])(
  '%s remains finite with an offline drive or RCS throughout a route and its forecast', (model) => {
    for (const module of ['mainEngine', 'rcs'] as const) {
      const target = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(model, ePilotKind.BangBang), new PlayerHelm());
      target.helm.s = { ...target.helm.s, vel: { x: 0.1, y: 0.2 } };
      hit(target, target.units.flight[module], 0);
      applyOrder(target, { kind: 'goTo', point: { x: 0, y: 50 } });
      const forecast = predictFlightTrack(target.helm, 30);
      const end = forecast[forecast.length - 1];
      for (let i = 0; i < 30; i++) stepFlightState(target.helm, SIM_DT);
      expect(Number.isFinite(end.pos.x) && Number.isFinite(end.pos.y)).toBe(true);
      expect(target.helm.s.pos).toEqual(end.pos);
      if (module === 'mainEngine') expect(target.helm.thrust).toBe(0);
      if (module === 'rcs') expect(target.helm.rcsTorque).toBe(0);
    }
  });

test('the EW suite is a unit of its own: offline it stops jammer, DRFM and decoys while the radar works on', () => {
  const target = ship();
  applyOrder(target, { kind: 'jammer', on: true });
  expect(target.ew.jammer).toBe(true);
  target.units.avionics.ew.condition = { status: eUnitStatus.Offline, health: 0 };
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

test('an offline CMS takes down fire control, not the search radar, the ESM or the EW suite', () => {
  const target = ship();
  applyOrder(target, { kind: 'jammer', on: true });
  target.units.avionics.cms.condition = { status: eUnitStatus.Offline, health: 0 };
  hit(target, 0.99, 0.9);
  const view = shipView(target);
  expect(view.cmsAvailable).toBe(false);
  expect(view.radar.fireControlAvailable).toBe(false);
  expect(view.radar.available).toBe(true);
  expect(view.esmAvailable).toBe(true);
  expect(target.ew.jammer).toBe(true);
  expect(view.ew.available).toBe(true);
});

test('a merchant fit has decoys but nothing that transmits', () => {
  const trader = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31, blueprint: TRADER_BLUEPRINT }, new PlayerHelm());
  applyOrder(trader, { kind: 'jammer', on: true });
  applyOrder(trader, { kind: 'drfm' });
  expect(trader.ew.jammer).toBe(false);
  expect(trader.ew.drfm.requested).toBe(false);
  expect(trader.ew.chaff).toBe(EW_SUITES.merchant.decoyKits);
  const units = trader.units.avionics;
  // The sensor suite, both radars and the EW suite share the sensors mass exactly.
  const sensorMass = units.cms.spec.mass_t + units.esm.spec.mass_t + units.irst.spec.mass_t + units.pcl.spec.mass_t;
  expect(sensorMass + units.radar.spec.mass_t + units.fireControl.spec.mass_t + units.ew.spec.mass_t).toBeCloseTo(TRADER_BLUEPRINT.payload.sensors_t, 9);
});

test('an ENG power switch takes a unit offline with every consequence, and back to the condition it had', () => {
  const target = ship();
  applyOrder(target, { kind: 'radar', on: true });
  const radar = target.units.avionics.radar;
  radar.condition = { status: eUnitStatus.Damaged, health: 0.5 };
  toggleUnit(target, radar);
  expect(isSwitchedOff(radar)).toBe(true);
  expect(radar.status).toBe('offline');
  expect(target.sensors.radar.on).toBe(false);
  toggleUnit(target, radar);
  expect(isSwitchedOff(radar)).toBe(false);
  expect(radar.condition).toEqual({ status: 'damaged', health: 0.5 });
  // The hull structure has no switch.
  expect(switchable(target, target.units.hull.structure)).toBe(false);
  toggleUnit(target, target.units.hull.structure);
  expect(target.units.hull.structure.status).toBe('online');
});

test('the power plant sits in the stern on the drive; out, it leaves the ship dark but for the SOS beacon', () => {
  const target = ship();
  const plant = target.units.energy.powerPlant;
  expect(plant.spec).toMatchObject({ systemType: 'Power plant', section: 'stern' });
  expect(plant.spec.slot).toBeLessThan(target.units.flight.mainEngine.spec.slot);
  for (const order of [{ kind: 'radar', on: true }, { kind: 'fireControl', on: true }, { kind: 'jammer', on: true }, { kind: 'transponder', on: true }] as const) {
    applyOrder(target, order);
  }
  plant.condition = { status: eUnitStatus.Damaged, health: 0.5, failedAt: 0 };
  applyUnitConsequences(target);
  const view = shipView(target);
  expect(target.sensors.radar.on).toBe(false);
  expect(target.sensors.radar.fireControlOn).toBe(false);
  expect(target.ew.jammer).toBe(false);
  expect(target.transponder.on).toBe(false);
  expect(view.esmAvailable).toBe(false);
  expect(view.ew.available).toBe(false);
  expect(target.units.flight.mainEngine.effectiveness()).toBe(0);
  expect(target.units.weapons.pds.effectiveness()).toBe(0);
  expect(target.units.weapons.bay.effectiveness()).toBe(0);
  expect(target.helm.orderKind).toBe('coast');
  // Units keep their own condition: they are dark, not damaged.
  expect(target.units.avionics.radar.status).toBe('online');
  // Orders find nothing to switch on, but the SOS beacon answers on its own battery.
  const kits = target.ew.chaff;
  for (const order of [{ kind: 'radar', on: true }, { kind: 'jammer', on: true }, { kind: 'chaff' }, { kind: 'transponder', on: true }] as const) {
    applyOrder(target, order);
  }
  expect(target.sensors.radar.on).toBe(false);
  expect(target.ew.chaff).toBe(kits);
  expect(target.transponder.on).toBe(false);
  applyOrder(target, { kind: 'sos' });
  applyOrder(target, { kind: 'transponder', on: true });
  expect(target.sosBeacon).toBe(true);
  expect(target.transponder.on).toBe(true);
  // Ordered to it, the damage control party works by hand in the dark: half the plant's health back, power back.
  expect(orderRepair(target, plant)).toBe(true);
  for (let t = 0; t <= repairTime(plant, 0.5); t++) stepUnitRepairs(target, t, 1);
  expect(plant.status).toBe('online');
  expect(target.units.avionics.radar.effectiveness()).toBe(1);
  plant.condition = { status: eUnitStatus.Destroyed, health: -1 };
  applyUnitConsequences(target);
  expect(target.units.flight.rcs.effectiveness()).toBe(0);
  repairShip(target);
  expect(target.units.flight.rcs.effectiveness()).toBe(1);
  applyOrder(target, { kind: 'radar', on: true });
  expect(target.sensors.radar.on).toBe(true);
});

test('a drive reactor failed at zero health is a SCRAM: no thrust and no power until the party restores it', () => {
  const target = ship();
  applyOrder(target, { kind: 'radar', on: true });
  expect(shipView(target).power).toBe('on');
  const drive = target.units.flight.mainEngine;
  // Failed with health left, it still gives thrust at its health.
  drive.condition = { status: eUnitStatus.Damaged, health: 0.4, failedAt: 0 };
  applyUnitConsequences(target);
  expect(shipView(target).power).toBe('on');
  expect(drive.effectiveness()).toBeCloseTo(0.4, 9);
  // At zero or below it is shut down, and the party's work keeps it shut down until done.
  drive.condition = { status: eUnitStatus.Damaged, health: -0.2, failedAt: 0 };
  applyUnitConsequences(target);
  expect(shipView(target).power).toBe('scram');
  expect(target.sensors.radar.on).toBe(false);
  expect(target.units.weapons.pds.effectiveness()).toBe(0);
  expect(target.weapons.destroyed).toBe(false);
  orderRepair(target, drive);
  stepUnitRepairs(target, 0, 1);
  expect(drive.status).toBe('repairing');
  expect(shipView(target).power).toBe('scram');
  for (let t = 1; t <= repairTime(drive, -0.2); t++) stepUnitRepairs(target, t, 1);
  expect(drive.condition).toEqual({ status: 'online', health: 1 });
  expect(shipView(target).power).toBe('on');
  target.units.energy.powerPlant.condition = { status: eUnitStatus.Destroyed, health: -1 };
  applyUnitConsequences(target);
  expect(shipView(target).power).toBe('down');
});

test('the log reports a SCRAM when it begins and the restart when the reactor is back', () => {
  const target = ship();
  const encounter = createEncounter(3, [target]);
  stepEncounter(encounter, SIM_DT);
  const drive = target.units.flight.mainEngine;
  drive.condition = { status: eUnitStatus.Damaged, health: 0.9, failedAt: 0 };
  applyUnitConsequences(target);
  orderRepair(target, drive);
  for (let i = 0; i < 60; i++) stepEncounter(encounter, SIM_DT);
  const lines = () => combatFeedback(encounter, target.id).filter((entry) => entry.kind === 'power').map((entry) => entry.report);
  // The party switches the drive off to repair it: a SCRAM, then the restart when it is done.
  expect(lines()).toHaveLength(1);
  expect(lines()[0]).toBe(eReport.ReactorScram);
  const units = () => combatFeedback(encounter, target.id).filter((entry) => entry.kind === 'casualty').map((entry) => entry.text);
  expect(units()).toEqual(['MAIN ENGINE REPAIRING']);
  for (let i = 0; i < repairTime(drive, 0.9) / SIM_DT; i++) stepEncounter(encounter, SIM_DT);
  expect(lines()).toHaveLength(2);
  expect(lines()[1]).toBe(eReport.ReactorOnline);
  expect(units()).toEqual(['MAIN ENGINE REPAIRING', 'MAIN ENGINE ON LINE']);
  target.units.energy.powerPlant.condition = { status: eUnitStatus.Damaged, health: 0.5, failedAt: 1e9 };
  applyUnitConsequences(target);
  stepEncounter(encounter, SIM_DT);
  expect(lines()[2]).toBe(eReport.PowerDown);
});

test('a burst strikes the section of its quadrant: ahead the bow, astern the stern, either beam the middle', () => {
  const struck = (x: number, y: number, heading = 0) => {
    const target = ship();
    // Heading 0: the bow points along +x; angles run counter-clockwise, so +y is to port.
    target.helm.s = { ...target.helm.s, pos: { x: 0, y: 0 }, heading };
    const hit = applyShipDamage(target, 1, createRng(7), { x, y })!;
    expect(target.lastHit!.section).toBe(hit.section);
    return [hit.side, hit.section];
  };
  expect(struck(10, 0)).toEqual([eHitSide.Bow, eSection.Bow]);
  expect(struck(10, 9.9)).toEqual([eHitSide.Bow, eSection.Bow]);
  expect(struck(10, 10.1)).toEqual([eHitSide.Port, eSection.Midships]);
  expect(struck(0, 10)).toEqual([eHitSide.Port, eSection.Midships]);
  expect(struck(0, -10)).toEqual([eHitSide.Starboard, eSection.Midships]);
  expect(struck(-10, -9.9)).toEqual([eHitSide.Stern, eSection.Stern]);
  expect(struck(-10, 0)).toEqual([eHitSide.Stern, eSection.Stern]);
  // The quadrants turn with the ship: heading north, a burst from the west is on the port beam.
  expect(struck(-10, 0, Math.PI / 2)).toEqual([eHitSide.Port, eSection.Midships]);
  expect(struck(0, 10, Math.PI / 2)).toEqual([eHitSide.Bow, eSection.Bow]);
});

test('the shadow-shield sections carry crew and sensors forward, tank and bay amidships, plant and drive aft', () => {
  const units = ship().units;
  const at = (section: eSection) => unitsInSection(units, section).map((unit) => unit.spec.installationId).sort();
  expect(at(eSection.Bow)).toEqual(['cms', 'computer', 'esm', 'ew', 'fireControl', 'habitat', 'irst', 'pcl', 'ppli', 'radar']);
  expect(at(eSection.Midships)).toEqual(['bay', 'pds', 'rcs', 'structure', 'tank']);
  expect(at(eSection.Stern)).toEqual(['mainEngine', 'powerPlant']);
});

test('the frame of the struck section takes the points; nothing passes to the other sections', () => {
  const target = ship();
  target.helm.s = { ...target.helm.s, pos: { x: 0, y: 0 }, heading: 0 };
  const max = target.units.hull.structure.spec.maxPoints;
  const bowFrame = max * target.units.hull.structure.spec.sectionShare.bow!;
  // A small burst dead ahead: the bow's frame takes it.
  applyShipDamage(target, bowFrame / 2, () => 0, { x: 10, y: 0 });
  expect(sectionHealth(target, eSection.Bow)).toBeCloseTo(0.5, 9);
  // More than the frame has left: the bow's frame is gone, and the other sections keep theirs.
  applyShipDamage(target, bowFrame, () => 0, { x: 10, y: 0 });
  expect(sectionHealth(target, eSection.Bow)).toBe(0);
  expect(sectionHealth(target, eSection.Midships)).toBe(1);
  expect(sectionHealth(target, eSection.Stern)).toBe(1);
  // The hull holds what the frames hold: the points past the bow's frame went nowhere. The bow's
  // frame at zero loses the ship, and the crew with it.
  expect(target.units.hull.structure.hitPoints).toBeCloseTo(max - bowFrame, 6);
  expect(target.weapons.destroyed).toBe(true);
  expect(target.loss).toBe('bow');
});

test('a hit costs hit points, then rolls a CRITICAL FAILURE: never at full health, always at zero, linear between', () => {
  expect(criticalChance(1)).toBe(0);
  expect(criticalChance(0.75)).toBeCloseTo(0.25, 12);
  expect(criticalChance(0)).toBe(1);
  expect(criticalChance(-0.5)).toBe(1);
  const failed = (loss: number) => {
    const random = createRng(3);
    let count = 0;
    for (let i = 0; i < 2000; i++) {
      const target = ship();
      damageUnit(target.units.avionics.radar, loss, random, 0);
      if (target.units.avionics.radar.status === eUnitStatus.Damaged) count++;
    }
    return count / 2000;
  };
  expect(failed(0.2)).toBeCloseTo(0.2, 1);
  expect(failed(0.7)).toBeCloseTo(0.7, 1);
  expect(failed(1.2)).toBe(1);
  const target = ship();
  const radar = target.units.avionics.radar;
  // No failure: still ONLINE at full rating, with fewer hit points.
  damageUnit(radar, 0.3, () => 0.99, 5);
  expect(radar.condition).toEqual({ status: 'online', health: 0.7 });
  expect(radar.effectiveness()).toBe(1);
  // A failure: DAMAGED, working at its health, stamped for the queue.
  damageUnit(radar, 0.3, () => 0, 7);
  expect(radar.condition).toEqual({ status: 'damaged', health: expect.closeTo(0.4, 12), failedAt: 7 });
  expect(radar.effectiveness()).toBeCloseTo(0.4, 12);
  // Below zero it gives nothing, and at −100 % it is destroyed.
  damageUnit(radar, 0.6, () => 1, 8);
  expect(radar.status).toBe('damaged');
  expect(radar.effectiveness()).toBe(0);
  damageUnit(radar, 0.9, () => 1, 9);
  expect(radar.condition).toEqual({ status: 'destroyed', health: -1 });
});

test('repair takes a minute per hit point, and a unit has a hit point per tonne', () => {
  const units = ship().units;
  expect(unitHitPoints(units.flight.tank)).toBe(Math.ceil(units.flight.tank.spec.mass_t));
  expect(unitHitPoints(units.avionics.pcl)).toBe(Math.ceil(units.avionics.pcl.spec.mass_t));
  // The tank is a long job, a sensor a short one; half the health is half the work.
  expect(repairTime(units.flight.tank, 0)).toBe(unitHitPoints(units.flight.tank) * 60);
  expect(repairTime(units.flight.tank, 0)).toBeGreaterThan(repairTime(units.avionics.radar, 0) * 10);
  expect(repairTime(units.avionics.radar, 0.5)).toBeCloseTo(repairTime(units.avionics.radar, 0) / 2, 9);
  expect(repairTime(units.avionics.radar, -1)).toBeCloseTo(repairTime(units.avionics.radar, 0) * 2, 9);
});

test('the captain orders repairs: each REPAIR goes on top of the stack, the job it interrupts waits below', () => {
  const target = ship();
  const { radar } = target.units.avionics;
  const { rcs } = target.units.flight;
  radar.condition = { status: eUnitStatus.Damaged, health: 0.5, failedAt: 1 };
  rcs.condition = { status: eUnitStatus.Damaged, health: 0.8, failedAt: 2 };
  // Without an order the player's party stands by, and DAMAGED units keep working at their health.
  expect(stepUnitRepairs(target, 0, 1)).toEqual([]);
  expect(awaitingRepairOrder(target)).toEqual([rcs, radar]);
  expect(rcs.effectiveness()).toBeCloseTo(0.8, 12);
  // Only DAMAGED units take an order.
  expect(repairable(target, target.units.avionics.esm)).toBe(false);
  expect(orderRepair(target, target.units.avionics.esm)).toBe(false);
  expect(orderRepair(target, target.units.hull.structure)).toBe(false);
  // REPAIR (an order from ENG): the party switches the RCS off and starts at once.
  applyOrder(target, { kind: 'repair', unit: rcs.spec.installationId });
  expect(awaitingRepairOrder(target)).toEqual([radar]);
  expect(stepUnitRepairs(target, 0, 1).map((change) => change.status)).toEqual(['repairing']);
  expect(rcs.effectiveness()).toBe(0);
  // A second REPAIR interrupts the job, which keeps what was restored and waits below.
  orderRepair(target, radar);
  expect(repairStack(target)).toEqual([radar, rcs]);
  expect(awaitingRepairOrder(target)).toEqual([]);
  stepUnitRepairs(target, 1, 1);
  expect(radar.status).toBe('repairing');
  expect(rcs.condition.status).toBe('damaged');
  expect(rcs.health).toBeCloseTo(0.8 + 1 / (unitHitPoints(rcs) * 60), 12);
  let t = 2;
  while (radar.status !== eUnitStatus.Online) stepUnitRepairs(target, t++, 1);
  expect(radar.condition).toEqual({ status: 'online', health: 1 });
  expect(t - 1).toBeCloseTo(repairTime(radar, 0.5), -1);
  // The party goes back to the RCS by itself and finishes it; then it stands by.
  stepUnitRepairs(target, t++, 1);
  expect(rcs.status).toBe('repairing');
  while (rcs.status !== eUnitStatus.Online) stepUnitRepairs(target, t++, 1);
  expect(repairStack(target)).toEqual([]);
  expect(stepUnitRepairs(target, t, 1)).toEqual([]);
  // An order for a unit destroyed or switched off lapses; destroyed units wait for a tender.
  const ew = target.units.avionics.ew;
  ew.condition = { status: eUnitStatus.Damaged, health: 0.1, failedAt: 5 };
  orderRepair(target, ew);
  ew.condition = { status: eUnitStatus.Destroyed, health: -1 };
  expect(stepUnitRepairs(target, t, 1)).toEqual([]);
  expect(target.repairStack).toEqual([]);
  expect(orderRepair(target, ew)).toBe(false);
});

test('an automatic party (AI ships) takes its own jobs: power first, then helm, sensors, weapons', () => {
  const target = ship();
  target.autoRepair = true;
  const { radar } = target.units.avionics;
  const { rcs } = target.units.flight;
  radar.condition = { status: eUnitStatus.Damaged, health: 0.5, failedAt: 1 };
  rcs.condition = { status: eUnitStatus.Damaged, health: 0.8, failedAt: 2 };
  expect(repairQueue(target)).toEqual([rcs, radar]);
  stepUnitRepairs(target, 0, 1);
  expect(rcs.status).toBe('repairing');
  let t = 1;
  while (radar.status !== eUnitStatus.Online && t < 1e4) stepUnitRepairs(target, t++, 1);
  expect(rcs.status).toBe('online');
  expect(repairQueue(target)).toEqual([]);
  // AI ships commission with an automatic party, the player's waits for orders.
  const ai = createSpaceShip(2, { side: eSide.Red, hullNumber: 1 }, createDefaultFlight(), { orders: () => [] });
  expect(ai.autoRepair).toBe(true);
  expect(ship().autoRepair).toBe(false);
});

test('the party restores the same health at either time step', () => {
  const restored = (dt: number) => {
    const target = ship();
    const esm = target.units.avionics.esm;
    esm.condition = { status: eUnitStatus.Damaged, health: 0.2, failedAt: 0 };
    orderRepair(target, esm);
    for (let i = 0; i < 60 / dt; i++) stepUnitRepairs(target, i * dt, dt);
    return esm.health;
  };
  expect(restored(1)).toBeCloseTo(restored(1 / 60), 9);
  expect(restored(1)).toBeCloseTo(0.2 + 60 / (unitHitPoints(ship().units.avionics.esm) * 60), 9);
});

test('the drive is a reactor: destroyed, it goes up and takes the ship with it; switched off, it does not', () => {
  const target = ship();
  target.helm.s = { ...target.helm.s, pos: { x: 0, y: 0 }, heading: 0 };
  const drive = target.units.flight.mainEngine;
  drive.condition = { status: eUnitStatus.Damaged, health: -0.8, failedAt: 0 };
  // A burst from astern strikes the stern; the drive is hit and falls to −100 %.
  const rolls = [0, 0.5, 0.5];
  applyShipDamage(target, 300, () => rolls.shift() ?? 0.5, { x: -10, y: 0 });
  expect(drive.status).toBe('destroyed');
  expect(target.reactorLost).toBe(true);
  expect(target.weapons.destroyed).toBe(true);
  expect(target.loss).toBe('reactor');
  expect(target.lastHit).toMatchObject({ unit: drive.spec.systemType, section: 'stern', status: 'destroyed' });
  // OFFLINE is not destroyed: an ENG switch never blows the reactor.
  const other = ship();
  toggleUnit(other, other.units.flight.mainEngine);
  expect(other.reactorLost).toBe(false);
  expect(other.weapons.destroyed).toBe(false);
});
