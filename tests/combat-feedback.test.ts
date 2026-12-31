import { direction } from './fixtures/guidance';
import { bridgeFixture, prepareContact, preparedSolution } from './fixtures/sensors';
import { contact } from './fixtures/hunter';
import { expect, test, vi } from 'vitest';
import { combatFeedback } from '../src/game/combatFeedback';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { COMBAT_REPORT_LIMIT, reportCombat } from '../src/sim/weapons/reports/combatReport';
import type { RoundState } from '../src/sim/weapons/torpedo/RoundState';
import { Torpedo } from '../src/sim/weapons/torpedo/Torpedo';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { eGuidanceMode } from '../src/sim/weapons/enums';
import { eTubeSize, eShipType, eShipTypeCode, eHitSide, eSection, eSide, eUnitStatus } from '../src/sim/ship/enums';
import { eReport, eReportLevel } from '../src/game/enums';
import { eStandardIdentity, eContactCall, eRangeSensor, eTrackStatus } from '../src/sim/sensors/enums';
import type { ContactRecord } from '../src/sim/sensors/picture/ContactRecord';

/** Supply only published records. The encounter owns the call logic and the report stream. */
function contactLog() {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const encounter = createEncounter(7, [owner]);
  const picture = bridgeFixture(owner);
  vi.spyOn(owner.units.avionics.cms, 'Update').mockImplementation(context => { context.CallContacts(); return null; });
  return (...records: ContactRecord[]) => {
    picture.tracks = records;
    stepEncounter(encounter, 1);
    return combatFeedback(encounter, owner.id).filter(entry => entry.kind === 'contact');
  };
}

test('each continuous contact loss is announced once, including after recovery of the same reference', () => {
  const publish = contactLog();
  const held = contact(4, { reference: 17, identity: eStandardIdentity.Neutral, sideSure: true });
  publish(held);
  const lost = { ...held, status: eTrackStatus.Lost };
  publish(lost);
  publish(lost);
  publish(held);
  publish(held);
  publish(lost);
  const rows = publish(lost);
  expect(rows.map(row => row.report)).toEqual([eReport.NewContact, eReport.ContactIdentified, eReport.ContactLost, eReport.ContactRecovered, eReport.ContactLost]);
  expect(rows.map(row => row.time)).toEqual([1, 1, 2, 4, 6]);
  expect(rows.every(row => row.reference === 17 && row.track === 4)).toBe(true);
});

test('the contact log announces a side once it is supported, never for a suspicion alone', () => {
  const publish = contactLog();
  const held = contact(4, { reference: 17, identity: eStandardIdentity.Suspect, idSide: eSide.Red, sideSure: false });
  publish(held);
  const confirmed = { ...held, identity: eStandardIdentity.Hostile, sideSure: true };
  publish(confirmed);
  const rows = publish(confirmed).filter(r => r.report === eReport.ContactIdentified);
  expect(rows.map(row => row.text)).toEqual(['T04 IDENTIFIED ENEMY']);
  expect(rows[0].fromStatement).toBeFalsy();
});

test('one fresh, matching reply can join all facts, an old or conflicting reply cannot', () => {
  for (const replyAt of [0, 1]) {
    const publish = contactLog();
    const held = contact(4, { reference: 44, identity: eStandardIdentity.Friend, idSide: eSide.Blue,
      classGuess: 'Corvette', classSure: true, sideSure: true, replyAt,
      iff: { side: eSide.Blue, name: 'Wind', pennant: 'F13', shipType: eShipType.Corvette, prefix: eShipTypeCode.FS } });
    const rows = publish(held);
    expect(rows).toHaveLength(3);
    expect(rows.every(row => !!row.fromStatement === (replyAt === 1))).toBe(true);
    const other = contact(5, { reference: 45, identity: eStandardIdentity.Hostile, idSide: eSide.Red,
      classGuess: 'Corvette', classSure: true, iff: held.iff, replyAt: 2 });
    expect(publish(other).slice(3).every(row => !row.fromStatement)).toBe(true);
  }
});

test('successful launches start at W01 even with a partial magazine and retain their sequence after restock', () => {
  const ship = createSpaceShip(1, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  const encounter = createEncounter(1, [ship]);
  for (const time of [-120, -60, 0]) {
    prepareContact(ship, {
      kind: eRangeSensor.Radar, objectId: 2, pos: { x: 8000, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0, range: 8000, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
    }, time);
  }
  const track = ship.sensors.contacts.Records[0].number;
  // SARH rides the LOCK's illumination: it leaves the tube only at a track under the LOCK.
  applyOrder(ship, { kind: 'fireControl', on: true });
  applyOrder(ship, { kind: 'lock', track });
  preparedSolution(ship);
  for (const stock of [4, 0, 8]) {
    ship.Bay.Issue({ sarh: stock, arm: 0 });
    applyOrder(ship, { kind: 'launch', track });
    stepEncounter(encounter, SIM_DT);
  }
  expect(encounter.torpedoes.map(t => t.launchNumber)).toEqual([1]);
  expect(ship.Bay.Total).toBe(8);
  expect(ship.Wcs.Launches).toHaveLength(1);
  for (let second = 0; second < WEAPON_TUNING.tubes.salvoInterval_s; second++) stepEncounter(encounter, 1);
  expect(encounter.torpedoes.map(t => t.launchNumber)).toEqual([1, 2]);
  expect(combatFeedback(encounter, ship.id).map(r => r.weapon)).toEqual([1, 2]);
  expect(ship.Bay.Total).toBe(7);
});

test('miss and expiry give each owner one distinct terminal report at the exact game tick', () => {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  // The first round passes 100 km abeam, halfway through the first tick.
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), { orders: () => [] });
  target.helm.s = { ...target.helm.s, pos: { x: 100, y: 10_000 }, vel: { x: 0, y: 0 } };
  const encounter = createEncounter(1, [owner, target]);
  const shot: RoundState = {
    id: encounter.AllocateRoundId(), launchNumber: 1, ownerId: owner.id, trackNumber: 7, pos: { x: 0, y: 10_000 - SIM_DT / 2 },
    vel: { x: 0, y: 1 }, launchVelocity: { x: 0, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: true, type: 'dual', size: eTubeSize.Standard, mode: eGuidanceMode.Active, closest: null, burning: false, launched: 0,
    aim: direction(Math.atan2(SIM_DT / 2, 100)),
  };
  encounter.AddRounds(Torpedo.Restore(shot), Torpedo.Restore({
    // The four-hour deadline falls at the end of the first tick.
    ...shot, id: encounter.AllocateRoundId(), launchNumber: 2, pos: { x: 1_000_000, y: 0 }, launched: SIM_DT - WEAPON_TUNING.lifetime.TTL_max_s,
    aim: direction(0, SIM_DT - WEAPON_TUNING.lifetime.TTL_max_s),
  }));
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
  reportCombat(encounter.combatReports, 1, 10, { kind: 'casualty', unit: 'computer', section: eSection.Bow, status: eUnitStatus.Damaged });
  reportCombat(encounter.combatReports, 1, 10, { kind: 'casualty', unit: 'rcs', section: eSection.Midships, status: eUnitStatus.Offline });
  reportCombat(encounter.combatReports, 1, 20, { kind: 'blast', bearing: Math.PI / 2, track: 3 });
  reportCombat(encounter.combatReports, 1, 30, { kind: 'blast', bearing: 0 });
  expect(combatFeedback(encounter, 1).map(r => [r.report, r.level, r.text])).toEqual([
    [eReport.HullHit, eReportLevel.Warning, 'HIT STARBOARD, HULL 80%'],
    [eReport.UnitDamaged, eReportLevel.Caution, 'FCC DAMAGED'],
    [eReport.UnitOffline, eReportLevel.Warning, 'RCS OFFLINE'],
    [eReport.Splash, eReportLevel.Advisory, 'SPLASH T03, BRG 000'],
    [eReport.Flash, eReportLevel.Caution, 'FLASH 090'],
  ]);
});

test('contact calls read as an operator calls them: new by number and bearing, class, identity, lost', () => {
  const encounter = createEncounter(1, []);
  reportCombat(encounter.combatReports, 1, 5, { kind: 'contact', call: eContactCall.New, track: 5, reference: 51, bearing: 0 });
  reportCombat(encounter.combatReports, 1, 60, { kind: 'contact', call: eContactCall.Classified, track: 5, reference: 51, label: 'Corvette' });
  reportCombat(encounter.combatReports, 1, 90, { kind: 'contact', call: eContactCall.Identified, track: 5, reference: 51, identity: eStandardIdentity.Hostile });
  reportCombat(encounter.combatReports, 1, 900, { kind: 'contact', call: eContactCall.Lost, track: 5, reference: 51 });
  expect(combatFeedback(encounter, 1).map(r => [r.report, r.text])).toEqual([
    [eReport.NewContact, 'NEW CONTACT T05, BRG 090'],
    [eReport.ContactClassified, 'T05 CLASSIFIED CORVETTE'],
    [eReport.ContactIdentified, 'T05 IDENTIFIED ENEMY'],
    [eReport.ContactLost, 'T05 LOST'],
  ]);
});

test('the CMS calls a contact once at first confirmation, including ACQ', () => {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), { orders: () => [] });
  target.helm.s = { ...target.helm.s, pos: { x: 0, y: 1_500 }, vel: { x: 0, y: 0 } };
  const encounter = createEncounter(1, [owner, target]);
  applyOrder(owner, { kind: 'radar', on: true });
  owner.sensors.radar.range_km = 2_000;
  const calls = () => combatFeedback(encounter, owner.id).filter(r => r.report === eReport.NewContact);
  const calledFor = (number: number) => calls().filter(r => r.text.startsWith(`NEW CONTACT T${String(number).padStart(2, '0')}`));
  const confirmed = new Set<number>();
  // The game's own one-second step: 800 encounter steps instead of 48,000 fine ones.
  for (let t = 0; t < 800; t += 1) {
    stepEncounter(encounter, 1);
    for (const track of owner.sensors.contacts.Records) {
      if (track.status !== eTrackStatus.Confirmed || confirmed.has(track.number)) continue;
      confirmed.add(track.number);
      expect(calledFor(track.number)).toHaveLength(1);
    }
  }
  expect(confirmed.size).toBeGreaterThan(0);
  expect(calls()).toHaveLength(confirmed.size);
});
