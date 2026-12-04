// The evidence classifier (sensor-model §7.6, contact-picture study §5.6): what a track is comes
// from what the CMS measured of it, through a posterior over every design and object it might be.
// A rung of the ladder shows once likely and is marked "?" until firm; no evidence, no mark.
import { expect, test } from 'vitest';
import { createTracker, updateTracker, type Track } from '../src/sim/sensors/tracker';
import { Category, classifyTrack, type ClassifierContext } from '../src/sim/sensors/classifier';
import { emittedParams, type EmitterEstimate, type Emission } from '../src/sim/sensors/emission';
import { RADARS } from '../src/sim/sensors/radarBlueprints';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { ShipTypeCode, StandardIdentity } from '../src/sim/ship/registry';
import type { RadarPlot } from '../src/sim/sensors/radar';

const own = { x: 0, y: 0 };
const blind: ClassifierContext = { side: 'blue', library: [], time: 1_200, origin: own, irst: 0, esm: 0 };

/** A track the CMS holds (TRK) on an echo 1,000 km out, its features then set by hand. */
function held(): Track {
  const tracker = createTracker();
  for (let time = 0; time <= 1_200; time += 10) {
    const pos = { x: 1_000, y: 0.3 * time };
    const plot: RadarPlot = {
      kind: 'radar', objectId: 7, pos, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000, bearing: Math.atan2(pos.y, pos.x),
      range: Math.hypot(pos.x, pos.y), errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 5, refinement: 1,
    };
    updateTracker(tracker, [plot], [], time, own);
  }
  const track = tracker.tracks.find((candidate) => candidate.status === 'confirmed')!;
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
  expect(track.identity).toBe(StandardIdentity.Unknown);
  expect(track.clues).toEqual([]);
});

test('a small echo that out-accelerates any ship and burns a chemical motor is a FAST torpedo, a suspect', () => {
  const track = held();
  Object.assign(track, { rcs: 0.01, rcsLooks: 20, snr: 50, accel: 0.02, spectra: { chemical: 6 }, plumeAt: 1_200 });
  classifyTrack(track, blind);
  expect(track.category).toBe(Category.Ordnance);
  expect(track.categorySure).toBe(true);
  expect(track.classGuess).toBe('FAST');
  expect(track.rankGuess).toBeUndefined();
  expect(track.identity).toBe(StandardIdentity.Suspect);
});

test('emitters name the navy: a Royal radar set and IFF mode make a hostile; a secure reply makes a friend', () => {
  const track = held();
  track.emitters = [heard('radar', RADARS.patrol.emission), heard('iff', SENSOR_TUNING.iff.interrogator.red)];
  classifyTrack(track, blind);
  expect(track.category).toBe(Category.Vessel);
  expect(track.idSide).toBe('red');
  expect(track.sideSure).toBe(true);
  expect(track.identity).toBe(StandardIdentity.Hostile);
  expect(track.clues).toContain('IFF 0.45 kHz · 1.0 µs → red IFF mode');
  const friend = held();
  friend.iff = { name: 'Kestrel', fleetClass: 'corvette', side: 'blue', pennant: 'F11', prefix: ShipTypeCode.FS };
  classifyTrack(friend, blind);
  expect(friend.identity).toBe(StandardIdentity.Friend);
  expect(friend.classGuess).toBe('Corvette');
  // Silence to our interrogation says only that it is not one of ours.
  const silent = held();
  silent.iff = null;
  classifyTrack(silent, blind);
  expect(silent.identity).not.toBe(StandardIdentity.Friend);
  expect(silent.identity).not.toBe(StandardIdentity.AssumedFriend);
});

test('a cold, silent echo where IRST would see any ship\'s radiators is no ship: nothing it does transmits', () => {
  const track = held();
  Object.assign(track, { rcs: 0.4, rcsLooks: 20, snr: 50 });
  classifyTrack(track, { ...blind, irst: 1, esm: 1 });
  expect(track.category).not.toBe(Category.Vessel);
  expect(track.silent).toBe(true);
  expect(track.clues).toContain('IR none');
  // The same echo with warm radiators seen: a vessel.
  const warm = held();
  Object.assign(warm, { rcs: 0.4, rcsLooks: 20, snr: 50, irRadiant: 6e-4 });
  warm.sourceSeen.I = 1_200;
  classifyTrack(warm, { ...blind, irst: 1, esm: 1 });
  expect(warm.category).toBe(Category.Vessel);
  expect(warm.silent).toBe(false);
});

test('errors are bounded: one contrary feature lowers the confidence but cannot overturn the rest', () => {
  const track = held();
  track.emitters = [heard('radar', RADARS.patrol.emission), heard('iff', SENSOR_TUNING.iff.interrogator.red)];
  // A stray chemical-motor reading against a Royal warship's emitters.
  track.spectra = { chemical: 6 };
  classifyTrack(track, blind);
  expect(track.category).toBe(Category.Vessel);
  expect(track.idSide).toBe('red');
});
