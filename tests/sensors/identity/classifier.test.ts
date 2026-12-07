// The evidence classifier (sensor-model §7.6, contact-picture study §5.6): what a track is comes
// from what the CMS measured of it, through a posterior over every design and object it might be.
// A rung of the ladder shows once likely and is marked "?" until firm; no evidence, no mark.
import { expect, test } from 'vitest';
import { createTracker, updateTracker, type Track } from '../../../src/sim/sensors/tracker';
import { classifyTrack, type ClassifierContext, type HullFile } from '../../../src/sim/sensors/classifier';
import { SHIPS } from '../../../src/sim/blueprints';
import { equipmentEmissions } from '../../../src/sim/ship/electromagneticSignature';
import { emittedParams, type EmitterEstimate, type Emission } from '../../../src/sim/sensors/emission';
import { FIRE_CONTROL, RADARS } from '../../../src/sim/sensors/radarBlueprints';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';

import type { RadarPlot } from '../../../src/sim/sensors/radar';
import { eCategory, eEmitterKind, eRangeSensor, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eShipTypeCode, eStandardIdentity, eSide, eFleetClass } from '../../../src/sim/ship/enums';

const own = { x: 0, y: 0 };
const blind: ClassifierContext = { side: eSide.Blue, library: [], time: 1_200, origin: own, irst: 0, esm: 0 };
const patrol = SHIPS.pike;

/** A track the CMS holds (TRK) on an echo 1,000 km out, its features then set by hand. */
function held(infrared = false): Track {
  const tracker = createTracker();
  for (let time = 0; time <= 1_200; time += 10) {
    const pos = { x: 1_000, y: 0.3 * time };
    const plot: RadarPlot = {
      kind: eRangeSensor.Radar, objectId: 7, pos, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000, bearing: Math.atan2(pos.y, pos.x),
      range: Math.hypot(pos.x, pos.y), errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 5, refinement: 1,
    };
    updateTracker(tracker, [plot], [], time, own,
      infrared ? { irLook: { effectiveness: 1, heading: 0, throttle: 0 } } : {});
  }
  const track = tracker.tracks.find((candidate) => candidate.status === eTrackStatus.Confirmed)!;
  expect(track.acquiring).toBe(false);
  // Nothing known yet: no echo statistics, no emitter, no IR.
  track.rcs = undefined;
  track.rcsLooks = 0;
  return track;
}

/** What ESM measured of an emitter after a long dwell: its unit's parameters, at the receiver's accuracy. */
function heard(kind: EmitterEstimate['kind'], emission: Emission): EmitterEstimate {
  const params = emittedParams(emission, { carrier: 0, prf: 0, pulse: 0 });
  return { kind, ...params, weight: SENSOR_TUNING.esm.maxWeight, heard: 1_200, since: 0 };
}

test('no evidence, no mark: a track the CMS holds but knows nothing of shows no rung', () => {
  const track = held();
  classifyTrack(track, blind);
  expect(track.category).toBeUndefined();
  expect(track.classGuess).toBeUndefined();
  expect(track.idSide).toBeUndefined();
  expect(track.identity).toBe(eStandardIdentity.Unknown);
  expect(track.clues).toEqual([]);
});

test('a small echo that out-accelerates any ship and burns a chemical motor is a FAST torpedo, a suspect', () => {
  const track = held();
  Object.assign(track, { rcs: 2, rcsLooks: 20, snr: 50, accel: 0.02, spectra: { chemical: 6 }, plumeAt: 1_200 });
  classifyTrack(track, blind);
  expect(track.category).toBe(eCategory.Ordnance);
  expect(track.categorySure).toBe(true);
  expect(track.classGuess).toBe('FAST');
  expect(track.rankGuess).toBeUndefined();
  expect(track.identity).toBe(eStandardIdentity.Suspect);
});

test('emitters name the navy: a Royal radar set and IFF mode make a hostile; a secure reply makes a friend', () => {
  const track = held();
  track.emitters = [heard(eEmitterKind.Radar, RADARS.mr20.emission), heard(eEmitterKind.Iff, SENSOR_TUNING.iff.interrogator.red)];
  classifyTrack(track, blind);
  expect(track.category).toBe(eCategory.Vessel);
  expect(track.idSide).toBe('red');
  expect(track.sideSure).toBe(true);
  expect(track.identity).toBe(eStandardIdentity.Hostile);
  expect(track.clues).toContain('IFF 0.45 kHz · 1.0 µs → red IFF mode');
  const friend = held();
  friend.iff = { name: 'Kestrel', fleetClass: eFleetClass.Corvette, side: eSide.Blue, pennant: 'F11', prefix: eShipTypeCode.FS };
  classifyTrack(friend, blind);
  expect(friend.identity).toBe(eStandardIdentity.Friend);
  expect(friend.classGuess).toBe('Corvette');
  // Silence to our interrogation says only that it is not one of ours.
  const silent = held();
  silent.iff = null;
  classifyTrack(silent, blind);
  expect(silent.identity).not.toBe(eStandardIdentity.Friend);
  expect(silent.identity).not.toBe(eStandardIdentity.AssumedFriend);
});

test('a cold, silent echo where IRST would see any ship\'s radiators is no ship: nothing it does transmits', () => {
  const track = held(true);
  Object.assign(track, { rcs: 100, rcsLooks: 20, snr: 50 });
  classifyTrack(track, { ...blind, irst: 1, esm: 1 });
  expect(track.category).not.toBe(eCategory.Vessel);
  expect(track.silent).toBe(true);
  expect(track.clues).toContain('IR none');
  // The same echo with warm radiators seen: a vessel.
  const warm = held();
  Object.assign(warm, { rcs: 100, rcsLooks: 20, snr: 50, irRadiant: 6e-4 });
  warm.sourceSeen.I = 1_200;
  classifyTrack(warm, { ...blind, irst: 1, esm: 1 });
  expect(warm.category).toBe(eCategory.Vessel);
  expect(warm.silent).toBe(false);
});

test('errors are bounded: one contrary feature lowers the confidence but cannot overturn the rest', () => {
  const track = held();
  track.emitters = [heard(eEmitterKind.Radar, RADARS.mr20.emission), heard(eEmitterKind.Iff, SENSOR_TUNING.iff.interrogator.red)];
  // A stray chemical-motor reading against a Royal warship's emitters.
  track.spectra = { chemical: 6 };
  classifyTrack(track, blind);
  expect(track.category).toBe(eCategory.Vessel);
  expect(track.idSide).toBe('red');
});

test('a civilian IFF reply selects the merchant hypothesis without borrowing a naval class', () => {
  const track = held();
  track.iff = { name: 'Pelican', fleetClass: eFleetClass.Merchant, side: eSide.Neutral,
    pennant: 'M72', prefix: eShipTypeCode.MS };
  classifyTrack(track, blind);
  expect(track.category).toBe(eCategory.Vessel);
  expect(track.classGuess).toBe('Merchant');
  expect(track.classSure).toBe(true);
  expect(track.idSide).toBe(eSide.Neutral);
  expect(track.identity).toBe(eStandardIdentity.Neutral);
  expect(track.clues).toContain('IFF M72 NEUTRAL');
  // The declared IFF name remains distinct from a library-confirmed emitter fingerprint.
  expect(track.hull).toBeUndefined();
});

test('new intelligence with an equally matching hull removes a cached unique identification immediately', () => {
  const track = held();
  Object.assign(track, { rcs: 256, rcsLooks: 50, snr: 1_000 });
  track.emitters = [heard(eEmitterKind.Radar, patrol.radar.emission), heard(eEmitterKind.Iff, SENSOR_TUNING.iff.interrogator.red)];
  const known: HullFile = {
    blueprintId: patrol.id,
    reply: { name: 'First Hull', fleetClass: patrol.fleetClass, side: eSide.Red, pennant: 'P72', prefix: eShipTypeCode.PG },
    emitters: track.emitters.map(({ kind, carrier_GHz, prf_kHz, pulse_us }) => ({ kind, params: { carrier_GHz, prf_kHz, pulse_us } })),
  };
  const context = { ...blind, library: [known] };
  classifyTrack(track, context);
  expect(track.hull?.pennant).toBe('P72');
  const newlyListed: HullFile = { ...known, reply: { ...known.reply, name: 'Second Hull', pennant: 'P73' } };
  classifyTrack(track, { ...context, library: [known, newlyListed] });
  expect(track.hull).toBeUndefined();
  expect(track.hullSure).toBe(false);
});

test('receiver failure removes an absence inference before the periodic classifier refresh', () => {
  const track = held(true);
  Object.assign(track, { rcs: 100, rcsLooks: 20, snr: 50 });
  classifyTrack(track, { ...blind, irst: 1 });
  expect(track.clues).toContain('IR none');
  classifyTrack(track, blind);
  expect(track.clues).not.toContain('IR none');
});

test('a replacement IFF answer is weighed even at the same timestamp', () => {
  const track = held();
  track.iff = { name: 'Friend', fleetClass: eFleetClass.Corvette, side: eSide.Blue, pennant: 'F11', prefix: eShipTypeCode.FS };
  classifyTrack(track, blind);
  expect(track.identity).toBe(eStandardIdentity.Friend);
  track.iff = { ...track.iff, name: 'Neutral', side: eSide.Neutral, pennant: 'A31' };
  classifyTrack(track, blind);
  expect(track.identity).not.toBe(eStandardIdentity.Friend);
  expect(track.clues).toContain('IFF A31 NEUTRAL');
});

test('a classifier refresh reads changed scalars on the same emitter estimate object', () => {
  const track = held();
  const estimate = heard(eEmitterKind.Iff, SENSOR_TUNING.iff.interrogator[eSide.Red]);
  track.emitters = [estimate];
  classifyTrack(track, blind);
  expect(track.idSide).toBe(eSide.Red);
  Object.assign(estimate, heard(eEmitterKind.Iff, SENSOR_TUNING.iff.interrogator[eSide.Blue]));
  classifyTrack(track, { ...blind, time: blind.time + SENSOR_TUNING.classifier.refresh_s });
  expect(track.emitters[0]).toBe(estimate);
  expect(track.idSide).toBe(eSide.Blue);
  expect(track.clues?.some(line => line.endsWith('blue IFF mode'))).toBe(true);
});

test('equipment model tones do not claim a unique hull or count repeated harmonics as independent features', () => {
  const track = held();
  Object.assign(track, { rcs: 256, rcsLooks: 50, snr: 1_000 });
  const tone = heard(eEmitterKind.Equipment, equipmentEmissions(patrol)[0]);
  track.emitters = [tone];
  const file: HullFile = {
    blueprintId: patrol.id,
    reply: { name: 'Known Hull', fleetClass: patrol.fleetClass, side: eSide.Red, pennant: 'P72', prefix: eShipTypeCode.PG },
    emitters: [{ kind: eEmitterKind.Equipment, params: tone }],
  };
  const context = { ...blind, library: [file] };
  classifyTrack(track, context);
  expect(track.hull).toBeUndefined();
  const verdict = (t: Track) => [t.category, t.categorySure, t.classGuess, t.classSure, t.idSide, t.sideSure];
  const original = verdict(track);
  track.emitters = Array.from({ length: 20 }, () => ({ ...tone }));
  track.classified = undefined;
  classifyTrack(track, context);
  expect(verdict(track)).toEqual(original);
  expect(track.hull).toBeUndefined();
});

test('HOSTILE needs a hostile act or evidence only the enemy explains; a LOCK on us is SUSPECT', () => {
  // A ship that only looks like a warship (a drive's IR, a ship-sized echo) is not hostile.
  const ship = held();
  Object.assign(ship, { rcs: 256, rcsLooks: 20, snr: 50, spectra: { nuclear: 6 }, plumeAt: 1_200 });
  classifyTrack(ship, blind);
  expect(ship.identity).not.toBe(eStandardIdentity.Hostile);
  // Its fire control on us: hostile intent, a suspect.
  const locking = held();
  locking.emitters = [heard(eEmitterKind.FireControl, Object.values(FIRE_CONTROL)[0].emission)];
  classifyTrack(locking, blind);
  expect(locking.clues).toContain('LOCK ON US');
  expect(locking.identity).toBe(eStandardIdentity.Suspect);
  const silentLocker = held();
  silentLocker.emitters = locking.emitters.map(emitter => ({ ...emitter, heard: 1_190 }));
  classifyTrack(silentLocker, blind);
  expect(silentLocker.clues).not.toContain('LOCK ON US');
  // A round it guides at us: a hostile act.
  locking.hostileAct = 1_200;
  classifyTrack(locking, blind);
  expect(locking.identity).toBe(eStandardIdentity.Hostile);
  // A neutral's last transponder answer does not turn hostile when it falls silent.
  const trader = held();
  trader.lastIff = { name: 'Lane Trader', fleetClass: eFleetClass.Merchant, side: eSide.Neutral, pennant: 'M41', prefix: eShipTypeCode.MS };
  trader.iff = null;
  Object.assign(trader, { rcs: 1_200, rcsLooks: 20, snr: 50, spectra: { nuclear: 6 } });
  classifyTrack(trader, blind);
  expect(trader.identity).not.toBe(eStandardIdentity.Hostile);
});
