import { direction } from './fixtures/guidance';
import { Torpedo } from '../src/sim/weapons/torpedo/Torpedo';
import { prepareContact, preparedSolution } from './fixtures/sensors';
import { expect, test } from 'vitest';
import { eReport } from '../src/game/enums';
import { SIM_DT } from '../src/sim/clock';
import { applyShipDamage, applyUnitConsequences, repairShip, sectionIntegrity, sectionMax, stepUnitRepairs, switchable, syncFlightUnits, toggleUnit } from '../src/sim/ship/damage';
import { DAMAGE_TUNING } from '../src/sim/ship/damageTuning';
import { RivalEvidence } from '../src/sim/sensors/identity/RivalEvidence';
import { createRng } from '../src/sim/rng';
import type { SubSystem } from '../src/sim/ship/subsystem';
import { unitsInSection } from '../src/sim/ship/units';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight, createFlightState, predictFlightTrack, stepFlightState } from '../src/sim/ship/flightState';

import { applyOrder, createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { pickContact } from '../src/game/contactSelection';
import { combatFeedback } from '../src/game/combatFeedback';
import { TRADER_BLUEPRINT } from '../src/sim/blueprints';
import { wear } from './fixtures/faults';
import { eTubeSize, eRepairDifficulty, eUnitStatus, eSide, eSection, eHitSide } from '../src/sim/ship/enums';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import { eRangeSensor } from '../src/sim/sensors/enums';
import { eGuidanceMode } from '../src/sim/weapons/enums';

function ship() {
  return createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
}

function hit(target: ReturnType<typeof ship>, unit: SubSystem, fault: eUnitStatus.Failure | eUnitStatus.Damaged) {
  if (fault === eUnitStatus.Damaged) wear(unit);
  else unit.ApplyFault(3600);
  target.RecordHit({ unit: unit.spec.installationId, section: unit.spec.section, status: unit.status });
  applyUnitConsequences(target);
}

test('a second hit can disable the bay and a terminal hit loses the ship', () => {
  const target = ship();
  const abeam = { x: 10, y: 0 };
  const full = target.units.hull.structure.integrity;
  const mid = sectionMax(target, eSection.Midships);
  applyShipDamage(target, mid / 2, () => 0, abeam);
  // At half integrity the second hit splits evenly between the frame and the fittings.
  applyShipDamage(target, 100, () => 0, abeam);
  expect(target.units.hull.structure.integrity).toBeCloseTo(full - mid / 2 - 50, 9);
  expect(target.units.weapons.bay.status).toBe('failure');
  expect(shipView(target).weapons.tubesReady).toBe(0);
  applyShipDamage(target, 1000, () => 0.99, abeam);
  expect(target.units.hull.structure.status).toBe('destroyed');
  expect(shipView(target).shipStatus.destroyed).toBe(true);
});

test('the damage display keeps its own hit snapshot and cached contacts remain selectable with offline equipment', () => {
  const target = ship();
  for (const time of [-120, -60, 0]) {
    prepareContact(target, {
      kind: eRangeSensor.Radar, objectId: 2, pos: { x: 100, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
      range: 100, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
    }, time);
  }
  hit(target, target.units.avionics.radar, eUnitStatus.Failure);
  target.units.flight.computer.SetSwitchedOff(true);
  const view = shipView(target);
  expect(view.radar.available).toBe(false);
  expect(view.navigationEffectiveness).toBe(0);
  expect(view.lastHit).toEqual(target.lastHit);
  expect(view.lastHit).not.toBe(target.lastHit);
  // The symbol stands where the ship believes the contact is (with its first-estimate offset).
  expect(pickContact(view, view.tracks[0].pos!, 1)).toEqual({ kind: 'track', number: view.tracks[0].number });
});

test('damaged engines reduce actual and forecast thrust without accumulating a second penalty', () => {
  const target = ship();
  const full = target.helm.flight.propulsion.accelNow(target.helm.s.propellant);
  hit(target, target.units.flight.mainEngine, eUnitStatus.Damaged);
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
  hit(target, target.units.flight.computer, eUnitStatus.Failure);
  applyOrder(target, { kind: 'stop' });
  applyOrder(target, { kind: 'goTo', point: { x: 10, y: 50 } });
  expect(target.helm.orderKind).toBe('coast');
  expect(target.helm.route).toBeNull();
  const cached = createSpaceShip(2, { side: eSide.Blue, hullNumber: 12 }, createFlightState(eFlightModelId.M2), new PlayerHelm());
  for (const order of [{ kind: 'goTo', point: { x: 10, y: 50 } }, { kind: 'stop' }] as const) {
    applyOrder(cached, order);
    expect(cached.helm.orderKind).toBe(order.kind);
    target.InstallHelm(cached.helm);
    syncFlightUnits(target);
    expect(target.helm.orderKind).toBe('coast');
    expect(target.helm.route).toBeNull();
    const revision = target.helm.version;
    syncFlightUnits(target);
    expect(target.helm.version).toBe(revision);
  }
});

test('engineering telemetry reports delivered main thrust and RCS against the original ratings', () => {
  for (const module of ['mainEngine', 'rcs'] as const) {
    const target = ship();
    target.helm.s = { ...target.helm.s, vel: { x: 0, y: -0.2 }, angVel: 0.01 };
    hit(target, target.units.flight[module], eUnitStatus.Damaged);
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
  hit(target, target.units.avionics.radar, eUnitStatus.Failure);
  // The search radar fails alone: the fire-control radar is a separate unit.
  expect(target.sensors.radar).toMatchObject({ on: false, fireControlOn: true });
  hit(target, target.units.avionics.fireControl, eUnitStatus.Failure);
  expect(target.sensors.radar).toMatchObject({ on: false, fireControlOn: false, lock: null });
  hit(other, other.units.weapons.pds, eUnitStatus.Failure);
  applyOrder(target, { kind: 'radar', on: true });
  applyOrder(target, { kind: 'fireControl', on: true });
  expect(shipView(target).radar).toMatchObject({ available: false, on: false, fireControlOn: false });
  const encounter = createEncounter(7, [target, other]);
  encounter.AddRounds(Torpedo.Restore({
    id: encounter.AllocateRoundId(), launchNumber: 1, ownerId: target.id, trackNumber: 1, pos: { x: 30, y: 0 }, vel: { x: 0, y: 0 },
    launchVelocity: { x: 0, y: 0 }, deltaVLeft: 0, homing: other.id, seekerOn: true, type: 'dual', size: eTubeSize.Standard, mode: eGuidanceMode.Active, closest: null, burning: false,
    aim: direction(Math.PI), launched: 0,
  }));
  const ammo = other.Pds.Total;
  for (let i = 0; i < 600; i++) stepEncounter(encounter, SIM_DT);
  expect(target.sensors.contacts.Records).toHaveLength(0);
  expect(encounter.snapshot.find((s) => s.id === target.id)?.radar).toBeNull();
  expect(shipView(other).weapons.pds.effectiveness).toBe(0);
  expect(other.Pds.Total).toBe(ammo);
  expect(encounter.torpedoes).toHaveLength(1);
});

test('an impaired bay reloads more slowly while an offline bay keeps its magazine and cannot launch', () => {
  for (const severity of [eUnitStatus.Damaged, eUnitStatus.Failure] as const) {
    const target = ship();
    hit(target, target.units.weapons.bay, severity);
    const encounter = createEncounter(2, [target]);
    for (const time of [-120, -60, 0]) {
      prepareContact(target, {
        kind: eRangeSensor.Radar, objectId: 2, pos: { x: 100, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
        range: 100, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
      }, time);
    }
    const track = target.sensors.contacts.Records[0];
    applyOrder(target, { kind: 'fireControl', on: true });
    applyOrder(target, { kind: 'lock', track: track.number });
    preparedSolution(target);
    applyOrder(target, { kind: 'launch', track: track.number });
    stepEncounter(encounter, SIM_DT);
    const bay = target.units.weapons.bay.effectiveness();
    if (bay > 0) {
      expect(encounter.torpedoes).toHaveLength(1);
      expect(target.Bay.Tubes[0].readyAt).toBeCloseTo(SIM_DT + WEAPON_TUNING.tubes.reload_s / bay);
    } else {
      expect(encounter.torpedoes).toHaveLength(0);
      expect(target.Bay.Total).toBe(Object.values(target.blueprint.loadout).reduce((sum, n) => sum + (n ?? 0), 0));
    }
  }
});

test.each([eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4, eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8] as eFlightModelId[])(
  '%s remains finite with an offline drive or RCS throughout a route and its forecast', (model) => {
    for (const module of ['mainEngine', 'rcs'] as const) {
      const target = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(model, ePilotKind.BangBang), new PlayerHelm());
      target.helm.s = { ...target.helm.s, vel: { x: 0.1, y: 0.2 } };
      hit(target, target.units.flight[module], eUnitStatus.Failure);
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

test('the EW suite is a unit of its own: offline it stops jammer and DRFM while radar and CMEE stay online', () => {
  const target = ship();
  applyOrder(target, { kind: 'jammer', on: true });
  expect(target.ew.jammer).toBe(true);
  target.units.avionics.ew.SetSwitchedOff(true);
  applyUnitConsequences(target);
  expect(target.ew.jammer).toBe(false);
  const kits = target.Cmee.Packs;
  for (const order of [{ kind: 'jammer', on: true }, { kind: 'drfm' }, { kind: 'chaff' }] as const) applyOrder(target, order);
  expect(target.ew.jammer).toBe(false);
  expect(target.Cmee.Packs).toBe(kits - 1);
  expect(target.Cmee.Busy).toBe(true);
  expect(target.ew.drfm.requested).toBe(false);
  expect(shipView(target).ew.available).toBe(false);
  applyOrder(target, { kind: 'radar', on: true });
  expect(shipView(target).radar.on).toBe(true);
});

test('a blind CMS takes down tactical reception without damaging the receivers or the EW suite', () => {
  const target = ship();
  applyOrder(target, { kind: 'jammer', on: true });
  target.units.avionics.cms.SetSwitchedOff(true);
  applyUnitConsequences(target);
  const view = shipView(target);
  expect(view.cmsAvailable).toBe(false);
  expect(view.radar.fireControlAvailable).toBe(false);
  expect(view.radar.available).toBe(false);
  expect(view.esmAvailable).toBe(false);
  expect(target.Cms.Search.effectiveness()).toBe(1);
  expect(target.Cms.Esm.effectiveness()).toBe(1);
  expect(target.ew.jammer).toBe(true);
  expect(view.ew.available).toBe(true);
});

test('a merchant fit has decoys but nothing that transmits', () => {
  const trader = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31, blueprint: TRADER_BLUEPRINT }, new PlayerHelm());
  applyOrder(trader, { kind: 'jammer', on: true });
  applyOrder(trader, { kind: 'drfm' });
  expect(trader.ew.jammer).toBe(false);
  expect(trader.ew.drfm.requested).toBe(false);
  expect(trader.units.avionics.ew.installed).toBe(false);
  expect(trader.Cmee.Ready).toBe(true);
  expect(trader.Cmee.Packs).toBe(TRADER_BLUEPRINT.cmee.packs);
  const units = trader.units.avionics;
  // The sensor suite, both radars and the EW suite share the sensors mass exactly.
  const sensorMass = units.cms.spec.mass_t + units.esm.spec.mass_t + units.irst.spec.mass_t + units.pcl.spec.mass_t;
  expect(sensorMass + units.radar.spec.mass_t + units.fireControl.spec.mass_t + units.ew.spec.mass_t).toBeCloseTo(TRADER_BLUEPRINT.payload.sensors_t, 9);
});

test('an ENG power switch takes a unit offline with every consequence, and back to the condition it had', () => {
  const target = ship();
  applyOrder(target, { kind: 'radar', on: true });
  const radar = target.units.avionics.radar;
  wear(radar);
  toggleUnit(target, radar);
  expect(radar.switchedOff).toBe(true);
  expect(radar.status).toBe('damaged');
  expect(radar.effectiveness()).toBe(0);
  expect(target.sensors.radar.on).toBe(false);
  toggleUnit(target, radar);
  expect(radar.switchedOff).toBe(false);
  expect(radar.status).toBe('damaged');
  // The hull structure has no switch.
  expect(switchable(target, target.units.hull.structure)).toBe(false);
  toggleUnit(target, target.units.hull.structure);
  expect(target.units.hull.structure.status).toBe('normal');
});

test('the power plant sits in the stern on the drive; out, it leaves the ship dark but for the transponder and the SOS beacon', () => {
  const target = ship();
  const plant = target.units.energy.powerPlant;
  expect(plant.spec).toMatchObject({ systemType: 'Power plant', section: 'stern' });
  expect(plant.spec.slot).toBeLessThan(target.units.flight.mainEngine.spec.slot);
  for (const order of [{ kind: 'radar', on: true }, { kind: 'fireControl', on: true }, { kind: 'jammer', on: true }, { kind: 'transponder', on: true }] as const) {
    applyOrder(target, order);
  }
  plant.ApplyFault(10);
  applyUnitConsequences(target);
  const view = shipView(target);
  expect(target.sensors.radar.on).toBe(false);
  expect(target.sensors.radar.fireControlOn).toBe(false);
  expect(target.ew.jammer).toBe(false);
  // It was on, and its battery carries it.
  expect(target.transponder.On).toBe(true);
  expect(view.esmAvailable).toBe(false);
  expect(view.ew.available).toBe(false);
  expect(target.units.flight.mainEngine.effectiveness()).toBe(0);
  expect(target.units.weapons.pds.effectiveness()).toBe(0);
  expect(target.units.weapons.bay.effectiveness()).toBe(0);
  expect(target.helm.orderKind).toBe('coast');
  // Units keep their own condition: they are dark, not damaged.
  expect(target.units.avionics.radar.status).toBe('normal');
  // Orders find nothing to switch on, but the transponder and the SOS beacon share a battery.
  applyOrder(target, { kind: 'transponder', on: false });
  expect(target.transponder.On).toBe(false);
  const kits = target.Cmee.Packs;
  for (const order of [{ kind: 'radar', on: true }, { kind: 'jammer', on: true }, { kind: 'chaff' }, { kind: 'transponder', on: true }] as const) {
    applyOrder(target, order);
  }
  expect(target.sensors.radar.on).toBe(false);
  expect(target.Cmee.Packs).toBe(kits);
  expect(target.transponder.On).toBe(true);
  applyOrder(target, { kind: 'sos' });
  expect(target.beacon.On).toBe(true);
  expect(target.transponder.On).toBe(true);
  stepUnitRepairs(target, 10);
  expect(plant.status).toBe('damaged');
  expect(plant.effectiveness()).toBe(DAMAGE_TUNING.damagedOutput);
  expect(target.units.avionics.radar.effectiveness()).toBe(1);
  stepUnitRepairs(target, 86_400);
  expect(plant.status).toBe('damaged');
  plant.Destroy();
  applyUnitConsequences(target);
  expect(target.units.flight.rcs.effectiveness()).toBe(0);
  repairShip(target);
  expect(target.units.flight.rcs.effectiveness()).toBe(1);
  applyOrder(target, { kind: 'radar', on: true });
  expect(target.sensors.radar.on).toBe(true);
});

test('a repairable reactor failure causes a SCRAM and restarts with reduced output', () => {
  const target = ship();
  applyOrder(target, { kind: 'radar', on: true });
  expect(shipView(target).power).toBe('on');
  const drive = target.units.flight.mainEngine;
  wear(drive);
  applyUnitConsequences(target);
  expect(shipView(target).power).toBe('on');
  expect(drive.effectiveness()).toBeCloseTo(0.8, 9);
  drive.ApplyFault(10);
  applyUnitConsequences(target);
  expect(shipView(target).power).toBe('scram');
  expect(target.sensors.radar.on).toBe(false);
  expect(target.units.weapons.pds.effectiveness()).toBe(0);
  expect(target.Destroyed).toBe(false);
  toggleUnit(target, drive);
  expect(drive.status).toBe('failure');
  stepUnitRepairs(target, 9);
  expect(shipView(target).power).toBe('scram');
  stepUnitRepairs(target, 1);
  expect(drive.status).toBe(eUnitStatus.Damaged);
  expect(shipView(target).power).toBe('on');
  target.units.energy.powerPlant.Destroy();
  applyUnitConsequences(target);
  expect(shipView(target).power).toBe('down');
});

test('the log reports a SCRAM when it begins and the restart when the reactor is back', () => {
  const target = ship();
  const encounter = createEncounter(3, [target]);
  stepEncounter(encounter, SIM_DT);
  const drive = target.units.flight.mainEngine;
  drive.ApplyFault(2);
  applyUnitConsequences(target);
  stepEncounter(encounter, 1);
  const lines = () => combatFeedback(encounter, target.id).filter((entry) => entry.kind === 'power').map((entry) => entry.report);
  expect(lines()).toHaveLength(1);
  expect(lines()[0]).toBe(eReport.ReactorScram);
  const units = () => combatFeedback(encounter, target.id).filter((entry) => entry.kind === 'casualty').map((entry) => entry.text);
  expect(units()).toEqual([]);
  for (let i = 0; i < 3; i++) stepEncounter(encounter, 1);
  expect(lines()).toHaveLength(2);
  expect(lines()[1]).toBe(eReport.ReactorOnline);
  expect(units()).toEqual(['ENGINE DAMAGED']);
  target.units.energy.powerPlant.ApplyFault(10);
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
  expect(at(eSection.Bow)).toEqual(['cms', 'comms', 'computer', 'esm', 'ew', 'fireControl', 'habitat', 'irst', 'pcl', 'radar']);
  expect(at(eSection.Midships)).toEqual(['bay', 'cmee', 'pds', 'rcs', 'structure', 'tank']);
  expect(at(eSection.Stern)).toEqual(['mainEngine', 'powerPlant']);
});

test('the frame of the struck section takes the points; nothing passes to the other sections', () => {
  const target = ship();
  target.helm.s = { ...target.helm.s, pos: { x: 0, y: 0 }, heading: 0 };
  const max = target.units.hull.structure.spec.maxIntegrity;
  const bowFrame = target.units.hull.structure.spec.sectionIntegrity.bow;
  // A small burst dead ahead: the bow's frame takes it.
  applyShipDamage(target, bowFrame / 2, () => 0, { x: 10, y: 0 });
  expect(sectionIntegrity(target, eSection.Bow)).toBeCloseTo(0.5, 9);
  // More than the frame has left: the bow's frame is gone, and the other sections keep theirs.
  applyShipDamage(target, bowFrame, () => 0, { x: 10, y: 0 });
  expect(sectionIntegrity(target, eSection.Bow)).toBe(0);
  expect(sectionIntegrity(target, eSection.Midships)).toBe(1);
  expect(sectionIntegrity(target, eSection.Stern)).toBe(1);
  // The hull holds what the frames hold: the points past the bow's frame went nowhere. The bow's
  // frame at zero loses the ship, and the crew with it.
  expect(target.units.hull.structure.integrity).toBeCloseTo(max - bowFrame, 6);
  expect(target.Destroyed).toBe(true);
  expect(target.loss).toBe('bow');
});

test('the pre-hit fraction bounds one split, overkill never becomes internal damage', () => {
  const target = ship();
  const from = { x: 0, y: 10 };
  const bow = sectionMax(target, eSection.Bow);
  const first = applyShipDamage(target, bow / 2, () => 0, from)!;
  expect(first).toMatchObject({ structural: bow / 2, internal: 0, changed: [], loss: null });
  expect(sectionIntegrity(target, eSection.Bow)).toBe(0.5);
  const next = applyShipDamage(target, 100, () => 0.4, from)!;
  expect(next.structural).toBeCloseTo(70);
  expect(next.internal).toBeCloseTo(30);
  expect(target.units.hull.structure.sections.bow).toBeCloseTo(bow / 2 - 70);
  const other = ship();
  const full = other.units.hull.structure.integrity;
  const overkill = applyShipDamage(other, 1.5 * bow, () => 0, from)!;
  expect(overkill).toMatchObject({ structural: 1.5 * bow, internal: 0, changed: [], loss: 'bow' });
  expect(other.units.hull.structure.integrity).toBeCloseTo(full - bow, 9);
});

test('the local roll uses pre-hit midpoint resistance and partitions [0,p²), [p²,p) and [p,1)', () => {
  const target = ship();
  const from = { x: 0, y: 10 };
  const half = sectionMax(target, eSection.Bow) / 2;
  applyShipDamage(target, half, () => 0.9, from);
  const bow = unitsInSection(target.units, eSection.Bow);
  // I = I₀/2, B = I₀/4 and R = 3I₀/4. Using I after the split would give 2/5.
  const p = 1 / 3, threshold = p * p;
  const draws = [0, threshold - Number.EPSILON, threshold, p - Number.EPSILON, p,
    ...Array(6).fill(0.99), 0, 0.5, 0.25, 0.75];
  const result = applyShipDamage(target, half, () => draws.shift()!, from)!;
  expect(draws).toHaveLength(0);
  // Every struck fitting stops. The grave fault takes two lengths of work.
  expect(result.changed.map(c => c.status)).toEqual(['failure', 'failure', 'failure']);
  expect(bow[0].repair_s).toBe(1800 + 4500);
  expect(bow[1].repair_s).toBe(3150);
  expect(bow[2].repair_s).toBe(5850);
  expect(bow.slice(3).every(u => u.status === eUnitStatus.Normal)).toBe(true);
  expect(target.units.flight.tank.worn).toBe(false);
});

test('a surviving weak section still uses its original frame in the midpoint resistance', () =>
{
    const target = ship();
    const from = { x: 0, y: 10 };
    const full = sectionMax(target, eSection.Bow);
    applyShipDamage(target, full - 36, () => 0, from);
    // The residual exceeds the remaining frame, but falls short of the midpoint.
    const rolls = [0, ...Array(10).fill(1 - Number.EPSILON)];
    const result = applyShipDamage(target, 50, () => rolls.shift() ?? 0.5, from)!;
    expect(result.loss).toBeNull();
    expect(result.internal).toBeGreaterThan(36);
    expect(result.internal).toBeLessThan((full + 36) / 2);
    expect(result.changed).toEqual([]);
    expect(rolls).toHaveLength(0);
});

test('a hard enough surviving hit still stops every fitting and doubles its work', () =>
{
    const target = ship();
    const from = { x: 0, y: 10 };
    const full = sectionMax(target, eSection.Bow);
    // I = I₀/5, R = 3I₀/5. D = 4I₀/5 at minimum absorption leaves I₀/25.
    applyShipDamage(target, 4 * full / 5, () => 0, from);
    const rolls = [0, ...Array(10).fill(1 - Number.EPSILON)];
    const result = applyShipDamage(target, 4 * full / 5, () => rolls.shift() ?? 0, from)!;
    expect(result.loss).toBeNull();
    expect(result.internal).toBeCloseTo(0.64 * full);
    expect(target.units.hull.structure.sections.bow).toBeCloseTo(full / 25);
    expect(result.changed.map(unit => unit.status)).toEqual(Array(10).fill(eUnitStatus.Failure));
    for (const unit of unitsInSection(target.units, eSection.Bow))
        expect(unit.repair_s).toBe(3600);
});

test('a nonterminal strike can affect every fitting, including a switched-off unit', () => {
  const target = ship();
  const from = { x: 0, y: 10 };
  const radar = target.units.avionics.radar;
  toggleUnit(target, radar);
  applyShipDamage(target, 183, () => 0, from);
  const result = applyShipDamage(target, 100, () => 0, from)!;
  expect(result.changed).toHaveLength(10);
  expect(radar.status).toBe(eUnitStatus.Failure);
  toggleUnit(target, radar);
  expect(radar.switchedOff).toBe(true);
  stepUnitRepairs(target, 3601);
  expect(radar.status).toBe(eUnitStatus.Damaged);
  expect(radar.repair_s).toBe(0);
  expect(radar.effectiveness()).toBe(0);
  toggleUnit(target, radar);
  expect(radar.effectiveness()).toBe(DAMAGE_TUNING.damagedOutput);
});

test.each([[eRepairDifficulty.Easy, 900], [eRepairDifficulty.Normal, 1800], [eRepairDifficulty.Hard, 3600]] as const)(
  'difficulty %s changes the work without changing the outcome', (difficulty, seconds) => {
    const target = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, repairDifficulty: difficulty }, new PlayerHelm());
    const hit = () => applyShipDamage(target, 100, () => 0, { x: 0, y: -10 });
    hit();
    hit();
    expect(target.units.flight.mainEngine.repair_s).toBe(2 * seconds);
    expect(target.loss).toBeNull();
    expect(target.units.energy.powerPlant.status).toBe(eUnitStatus.Failure);
  },
);

test('a new hit adds its work to what is left, and repairs run together through a blackout', () => {
  const target = ship();
  const radar = target.units.avionics.radar;
  const plant = target.units.energy.powerPlant;
  radar.ApplyFault(90 * 60);
  stepUnitRepairs(target, 40 * 60);
  radar.ApplyFault(60 * 60);
  expect(radar.repair_s).toBe(110 * 60);
  plant.ApplyFault(70 * 60);
  applyUnitConsequences(target);
  expect(radar.powered).toBe(false);
  expect(stepUnitRepairs(target, 100 * 60).map(c => [c.unit, c.status])).toEqual([['powerPlant', 'damaged']]);
  expect(radar.powered).toBe(true);
  expect(radar.repair_s).toBe(10 * 60);
  expect(radar.effectiveness()).toBe(0);
  stepUnitRepairs(target, 15 * 60);
  expect(radar.status).toBe(eUnitStatus.Damaged);
  // The crew can do no more. A unit struck again stops again, and comes back just as worn.
  expect(stepUnitRepairs(target, 86_400)).toEqual([]);
  radar.ApplyFault(60);
  expect(radar.status).toBe(eUnitStatus.Failure);
  stepUnitRepairs(target, 60);
  expect(radar.effectiveness()).toBe(DAMAGE_TUNING.damagedOutput);
  repairShip(target);
  expect(radar.status).toBe(eUnitStatus.Normal);
});

test('a loss freezes the clocks and prevents both manual and tender recovery', () => {
  const target = ship();
  const radar = target.units.avionics.radar;
  radar.ApplyFault(600);
  applyShipDamage(target, 800, () => 0.5, { x: 0, y: -1 });
  expect(target.loss).toBe('stern');
  expect(stepUnitRepairs(target, 600)).toEqual([]);
  repairShip(target);
  toggleUnit(target, radar);
  expect(radar.repair_s).toBe(600);
  expect(radar.switchedOff).toBe(false);
});

test('reactor damage changes the mass flow, a damaged computer keeps the route', () => {
  const target = ship();
  const { computer, mainEngine } = target.units.flight;
  const normal = target.helm.flight.propulsion.deltaVLeft(target.helm.s.propellant);
  applyOrder(target, { kind: 'goTo', point: { x: 0, y: 200 } });
  wear(computer);
  wear(mainEngine);
  applyUnitConsequences(target);
  expect(target.helm.orderKind).toBe('goTo');
  expect(computer.effectiveness()).toBe(1);
  expect(target.helm.mainEffectiveness * normal / target.helm.flight.propulsion.deltaVLeft(target.helm.s.propellant)).toBeCloseTo(1.25);
  repairShip(target);
  expect(target.helm.flight.propulsion.deltaVLeft(target.helm.s.propellant)).toBe(normal);
});

test('both clock rates finish the work on the exact same tick', () => {
  for (const dt of [1, SIM_DT]) {
    const terminal = ship().units.avionics.comms;
    terminal.ApplyFault(1800);
    for (let i = 0; i < Math.round(1800 / dt) - 1; i++) terminal.AdvanceRepair(dt);
    expect(terminal.status).toBe(eUnitStatus.Failure);
    terminal.AdvanceRepair(dt);
    expect(terminal.repair_s).toBe(0);
    expect(terminal.status).toBe(eUnitStatus.Damaged);
  }
});

test('CMS damage changes the precision of the next observation and keeps prior information', () => {
  const { cms } = ship().units.avionics;
  const evidence = new RivalEvidence(0, new Float64Array(2),
    [{ Delta2: new Float64Array([0, 1]), Variance: new Float64Array(2) }], () => 0);
  const observe = (precision: number) => {
    evidence.Add(0, cms.IdentificationRate);
    evidence.Review();
    expect(evidence.Probability(0)).toBeCloseTo(1 / (1 + Math.exp(-precision / 2)), 10);
  };
  observe(1);
  wear(cms);
  expect(cms.effectiveness()).toBe(1);
  expect(cms.IdentificationRate).toBe(0.5);
  observe(1.5);
  observe(2);
  cms.Restore();
  observe(3);
  cms.ApplyFault(60);
  expect(cms.IdentificationRate).toBe(0);
  observe(3);
});


test('the drive is a reactor: destroyed, it goes up and takes the ship with it; switched off, it does not', () => {
  const target = ship();
  target.helm.s = { ...target.helm.s, pos: { x: 0, y: 0 }, heading: 0 };
  const drive = target.units.flight.mainEngine;
  drive.Destroy();
  const rolls = [0, 0.5, 0.5];
  applyShipDamage(target, 300, () => rolls.shift() ?? 0.5, { x: -10, y: 0 });
  expect(drive.status).toBe('destroyed');
  expect(target.reactorLost).toBe(true);
  expect(target.Destroyed).toBe(true);
  expect(target.loss).toBe('reactor');
  expect(target.lastHit).toMatchObject({ unit: drive.spec.installationId, section: 'stern', status: 'destroyed' });
  // OFFLINE is not destroyed: an ENG switch never blows the reactor.
  const other = ship();
  toggleUnit(other, other.units.flight.mainEngine);
  expect(other.reactorLost).toBe(false);
  expect(other.Destroyed).toBe(false);
});
