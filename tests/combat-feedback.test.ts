import { expect, test } from 'vitest';
import { combatFeedback } from '../src/game/combatFeedback';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, stockTorpedoes } from '../src/sim/ship/spaceShip';
import { updateTracker } from '../src/sim/sensors/tracker';
import { COMBAT_REPORT_LIMIT, reportCombat } from '../src/sim/weapons/combatReport';
import type { Torpedo } from '../src/sim/weapons/torpedo';
import { TORPEDOES } from '../src/sim/weapons/torpedoBlueprints';
import { eGuidanceMode } from '../src/sim/weapons/enums';
import { eHitSide, eSection, eSide, eStandardIdentity, eUnitStatus } from '../src/sim/ship/enums';
import { eReport, eReportLevel } from '../src/game/enums';
import { eContactCall, eRangeSensor } from '../src/sim/sensors/enums';

test('successful launches start at W01 even with a partial magazine and retain their sequence after restock', () => {
  const ship = createSpaceShip(1, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  const encounter = createEncounter(1, [ship]);
  for (const time of [-120, -60, 0]) {
    updateTracker(ship.sensors.tracker, [{
      kind: eRangeSensor.Radar, objectId: 2, pos: { x: 8000, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0, range: 8000, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
    }], [], time, ship.helm.s.pos);
  }
  const track = ship.sensors.tracker.tracks[0].number;
  // FAST rides the LOCK's illumination: it leaves the tube only at a track under the LOCK.
  applyOrder(ship, { kind: 'fireControl', on: true });
  applyOrder(ship, { kind: 'lock', track });
  for (const stock of [4, 0, 8]) {
    stockTorpedoes(ship, { fast: stock, arm: 0 });
    applyOrder(ship, { kind: 'launch', track });
    stepEncounter(encounter, SIM_DT);
  }
  expect(encounter.torpedoes.map(t => t.launchNumber)).toEqual([1, 2]);
  expect(combatFeedback(encounter, ship.id).map(r => r.weapon)).toEqual([1, 2]);
  expect(ship.weapons.magazine).toBe(7);
});

test('miss and expiry give each owner one distinct terminal report at the exact game tick', () => {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  // A hostile 100 km down the line: the first round's active seeker holds it while opening past.
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), { orders: () => [] });
  target.helm.s = { ...target.helm.s, pos: { x: 100, y: 10_000 }, vel: { x: 0, y: 0 } };
  const encounter = createEncounter(1, [owner, target]);
  const shot: Torpedo = {
    id: encounter.nextTorpedoId++, launchNumber: 1, ownerId: owner.id, trackNumber: 7, pos: { x: 0, y: 10_000 },
    vel: { x: -1, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: true, type: 'fast', mode: eGuidanceMode.Active, closest: null, burning: false, launched: 0,
    aim: { pos: { x: 100, y: 10_000 }, vel: { x: 0, y: 0 }, time: 0 },
  };
  encounter.torpedoes.push(shot, {
    // Far from everything; its only fix was the launch, its type's life ago.
    ...shot, id: encounter.nextTorpedoId++, launchNumber: 2, pos: { x: 1_000_000, y: 0 }, launched: -TORPEDOES.fast.life_s,
    aim: { pos: { x: 1_000_100, y: 0 }, vel: { x: 0, y: 0 }, time: -TORPEDOES.fast.life_s },
  });
  stepEncounter(encounter, SIM_DT);
  stepEncounter(encounter, SIM_DT);
  expect(encounter.torpedoes).toHaveLength(0);
  expect(combatFeedback(encounter, owner.id).map(r => [r.time, r.kind, r.weapon])).toEqual([
    [SIM_DT, 'miss', 1], [SIM_DT, 'expired', 2],
  ]);
  expect(combatFeedback(encounter, 2)).toHaveLength(0);
});

test('each bridge keeps a bounded chronologically ordered log with stable IDs across retention', () => {
  const encounter = createEncounter(1, []);
  for (let i = 1; i <= COMBAT_REPORT_LIMIT; i++) {
    reportCombat(encounter.combatReports, 1, i, { kind: 'lock-warning', bearing: 0 });
  }
  const prior = combatFeedback(encounter, 1);
  reportCombat(encounter.combatReports, 2, 100, { kind: 'damage', hull: 0, side: eHitSide.Bow });
  expect(combatFeedback(encounter, 1)).toBe(prior);
  reportCombat(encounter.combatReports, 1, 101, { kind: 'defence' });
  const next = combatFeedback(encounter, 1);
  expect(next).toHaveLength(COMBAT_REPORT_LIMIT);
  expect(next[0].id).toBe(2);
  expect(next.at(-1)).toMatchObject({ id: COMBAT_REPORT_LIMIT + 1, time: 101, kind: 'defence' });
  expect(prior[0].id).toBe(1);
  expect(combatFeedback(createEncounter(1, []), 1)).toHaveLength(0);
});

test('a hit and every unit it changed are separate lines; a flash on one track is a splash by track number', () => {
  const encounter = createEncounter(1, []);
  reportCombat(encounter.combatReports, 1, 10, { kind: 'damage', hull: 79.6, side: eHitSide.Starboard });
  reportCombat(encounter.combatReports, 1, 10, { kind: 'casualty', unit: 'Flight computer', section: eSection.Bow, status: eUnitStatus.Damaged });
  reportCombat(encounter.combatReports, 1, 10, { kind: 'casualty', unit: 'RCS', section: eSection.Midships, status: eUnitStatus.Offline });
  reportCombat(encounter.combatReports, 1, 20, { kind: 'blast', bearing: Math.PI / 2, track: 3 });
  reportCombat(encounter.combatReports, 1, 30, { kind: 'blast', bearing: 0 });
  expect(combatFeedback(encounter, 1).map(r => [r.report, r.level, r.text])).toEqual([
    [eReport.HullHit, eReportLevel.Warning, 'HIT STARBOARD, HULL 80%'],
    [eReport.UnitCritical, eReportLevel.Warning, 'FLIGHT COMPUTER CRITICAL'],
    [eReport.UnitOffline, eReportLevel.Warning, 'RCS OFFLINE'],
    [eReport.Splash, eReportLevel.Advisory, 'SPLASH T03, BRG 000'],
    [eReport.Flash, eReportLevel.Caution, 'FLASH 090'],
  ]);
});

test('contact calls read as an operator calls them: new by number and bearing, class, identity, lost', () => {
  const encounter = createEncounter(1, []);
  reportCombat(encounter.combatReports, 1, 5, { kind: 'contact', call: eContactCall.New, track: 5, bearing: 0 });
  reportCombat(encounter.combatReports, 1, 60, { kind: 'contact', call: eContactCall.Classified, track: 5, label: 'Corvette' });
  reportCombat(encounter.combatReports, 1, 90, { kind: 'contact', call: eContactCall.Identified, track: 5, identity: eStandardIdentity.Hostile });
  reportCombat(encounter.combatReports, 1, 900, { kind: 'contact', call: eContactCall.Lost, track: 5 });
  expect(combatFeedback(encounter, 1).map(r => [r.report, r.text])).toEqual([
    [eReport.NewContact, 'NEW CONTACT T05, BRG 090'],
    [eReport.ContactClassified, 'T05 CLASSIFIED CORVETTE'],
    [eReport.ContactIdentified, 'T05 IDENTIFIED HOSTILE'],
    [eReport.ContactLost, 'T05 LOST'],
  ]);
});

test('the CMS calls a ranged contact new once its track holds past ACQ, never before', () => {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), { orders: () => [] });
  target.helm.s = { ...target.helm.s, pos: { x: 0, y: 1_500 }, vel: { x: 0, y: 0 } };
  const encounter = createEncounter(1, [owner, target]);
  applyOrder(owner, { kind: 'radar', on: true });
  // A short scope range: 30 s frames, so ACQ to TRK (`trackUpdates` frames) takes ten minutes.
  owner.sensors.radar.range_km = 2_000;
  const calls = () => combatFeedback(encounter, owner.id).filter(r => r.report === eReport.NewContact);
  const calledFor = (number: number) => calls().filter(r => r.text.startsWith(`NEW CONTACT T${String(number).padStart(2, '0')}`));
  // The IRST may see its radiators first: a confirmed bearing is called, and the radar's range
  // then joins that track under its number. Only a radar ACQ must not be called.
  const calledOnBearing = new Set<number>();
  for (let t = 0; t < 800; t += SIM_DT) {
    stepEncounter(encounter, SIM_DT);
    for (const track of owner.sensors.tracker.tracks) if (track.pos === null && calledFor(track.number).length > 0) calledOnBearing.add(track.number);
    const ranged = owner.sensors.tracker.tracks.find(track => track.pos !== null);
    if (ranged?.acquiring && !ranged.classSure && !calledOnBearing.has(ranged.number)) expect(calledFor(ranged.number)).toHaveLength(0);
  }
  expect(calls()).toHaveLength(1);
  expect(calls()[0].text).toMatch(/^NEW CONTACT T\d{2}, BRG 000$/);
});
