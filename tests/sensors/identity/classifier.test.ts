// The evidence classifier: what a track is comes
// from what the CMS measured of it, through a posterior over every design and object it might be.
// A rung of the ladder shows once likely and is marked "?" until firm; no evidence, no mark.
import { expect, test } from 'vitest';
import type { ContactRecord } from '../../../src/sim/sensors/picture/ContactRecord';
import { createPicture } from '../picture/fixture';
import { InfraredAbsence } from '../../fixtures/InfraredAbsence';
import { fix, frame, OWN, point } from '../contacts/sample-looks';
import { classifyTrack, type MeasurementContext } from '../../fixtures/measurementClassifier';
import { BandPlan } from '../../../src/sim/comms/BandPlan';
import { EmitterCatalogue } from '../../../src/sim/sensors/identity/EmitterCatalogue';
import type { IHullFile } from '../../../src/sim/sensors/identity/ContactIdentity';
import { SHIPS } from '../../../src/sim/blueprints';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { designLines, equipmentEmissions } from '../../../src/sim/ship/electromagneticSignature';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { Emission, type IEmitterEstimate, type IEmission } from '../../../src/sim/sensors/signals/Emission';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';

import { eStandardIdentity, eCategory, eSpectralClass, eEmitterKind, eTrackMode, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eShipTypeCode, eSide, eShipType } from '../../../src/sim/ship/enums';

const own = { x: 0, y: 0 };
const blind: MeasurementContext = { side: eSide.Blue, library: [], time: 1_200, origin: own, irst: 0, esm: 0 };
const patrol = SHIPS.pike;

/** A track the CMS holds (TRK) on an echo 1,000 km out, its features then set by hand. */
function held(infrared = false): ContactRecord {
  const picture = createPicture(7);
  for (let time = 0; time <= 1_200; time += 10) {
    const state = point(400, 0.3 * time, 0, 0.3);
    const log = frame(time, 10);
    fix(log, 7, state, { accuracy_km: 5 });
    picture.Integrate(log.Looks, time, OWN, () => state);
    if (infrared) InfraredAbsence.Record(picture.Records, [], time, own, { effectiveness: 1, heading: 0, throttle: 0 });
  }
  const track = picture.Records.find((candidate) => candidate.status === eTrackStatus.Confirmed)!;
  expect(track.mode).toBe(eTrackMode.Tracking);
  // Nothing known yet: no echo statistics, no emitter, no IR.
  track.rcs = undefined;
  track.rcsLooks = 0;
  return track;
}

/** What ESM measured of an emitter after a long dwell: its unit's parameters, at the receiver's accuracy. */
function heard(kind: IEmitterEstimate['kind'], emission: IEmission): IEmitterEstimate {
  const params = Emission.Transmit(emission, { carrier: 0, prf: 0, pulse: 0 });
  return { kind, ...params, weight: SensorTuning.esm.maxWeight, heard: 1_200, since: 0 };
}

test('ESM reports a compatible pulse model only within the observed emitter family', () =>
{
    for (const set of Object.values(RadarBlueprints.Search))
    {
        const pulse = heard(eEmitterKind.Radar, set.emission);
        expect(EmitterCatalogue.Describe(pulse)).toContain(` → ${set.name} set`);
        expect(EmitterCatalogue.Describe({ ...pulse, kind: eEmitterKind.FireControl })).not.toContain(' → ');
        expect(EmitterCatalogue.Describe({ ...pulse, carrier_GHz: pulse.carrier_GHz * 10 })).not.toContain(' → ');
        expect(EmitterCatalogue.Describe({ ...pulse, kind: eEmitterKind.Equipment, prf_kHz: 0 })).toMatch(/ GHz tone$/);
    }
    for (const set of Object.values(RadarBlueprints.FireControl))
    {
        if (set.emission.prf_kHz > 0)
            expect(EmitterCatalogue.Describe(heard(eEmitterKind.FireControl, set.emission))).toContain(` → fire control ${set.name}`);
    }
});

test('no evidence, no mark: a track the CMS holds but knows nothing of shows no rung', () => {
  const track = held();
  classifyTrack(track, blind);
  expect(track.category).toBeUndefined();
  expect(track.classGuess).toBeUndefined();
  expect(track.idSide).toBeUndefined();
  expect(track.identity).toBe(eStandardIdentity.Unknown);
  expect(track.clues).toEqual([]);
});

test('a DUAL emission identifies the seeker on the shared motor profile without identifying the operator', () => {
  const track = held();
  Object.assign(track, { rcs: 2, rcsLooks: 20, snr: 50, accel: 0.02, spectra: { chemical: 6 }, plumeAt: 1_200 });
  classifyTrack(track, blind);
  expect(track.category).toBe(eCategory.Ordnance);
  expect(track.categorySure).toBe(true);
  expect(track.classGuess).toBeUndefined();
  expect(track.identity).toBe(eStandardIdentity.Unknown);
  track.emitters = [heard(eEmitterKind.Seeker, TORPEDOES.dual.seeker.active!.emission)];
  classifyTrack(track, { ...blind, esm: 1 });
  expect(track.classGuess).toBe('SARH/DUAL');
  expect(EmitterCatalogue.Describe(track.emitters[0])).toContain('DUAL seeker');
  expect(track.rankGuess).toBeUndefined();
  expect(track.identity).toBe(eStandardIdentity.Unknown);
});

test('an open radio cannot name an operator and conflicting fleet modes do not favour the first signal', () => {
  const fleet = heard(eEmitterKind.Iff, SensorTuning.iff.interrogator.red);
  const other = heard(eEmitterKind.Datalink, BandPlan.BurstEmission(BandPlan.NetOf(eSide.Blue)));
  const open = heard(eEmitterKind.Datalink, BandPlan.BurstEmission(BandPlan.NetOf(eSide.Neutral)));
  expect(EmitterCatalogue.RadioHint([open])).toBeUndefined();
  expect(EmitterCatalogue.RadioHint([fleet, open])).toBe(eSide.Red);
  expect(EmitterCatalogue.RadioHint([open, fleet])).toBe(eSide.Red);
  expect(EmitterCatalogue.RadioHint([other])).toBe(eSide.Blue);
  expect(EmitterCatalogue.RadioHint([other, fleet])).toBeUndefined();
  expect(EmitterCatalogue.RadioHint([fleet, other])).toBeUndefined();
  expect(EmitterCatalogue.RadioHint([{ ...fleet, weight: 1 }])).toBeUndefined();
});

test('an intercepted Earth interrogation is a hint, a secure reply confirms a friend', () => {
  const track = held();
  track.emitters = [heard(eEmitterKind.Radar, RadarBlueprints.Search.nsr300L.emission), heard(eEmitterKind.Iff, SensorTuning.iff.interrogator.red)];
  classifyTrack(track, blind);
  expect(track.category).toBe(eCategory.Vessel);
  expect(track.idSide).toBe('red');
  expect(track.sideSure).toBe(false);
  expect(track.identity).toBe(eStandardIdentity.Suspect);
  expect(track.clues).toContain('IFF 0.45 kHz / 1.0 µs → red IFF mode');
  const friend = held();
  friend.iff = { name: 'Kestrel', shipType: eShipType.Corvette, side: eSide.Blue, pennant: 'F11', prefix: eShipTypeCode.FS };
  classifyTrack(friend, blind);
  expect(friend.identity).toBe(eStandardIdentity.Friend);
  expect(friend.classGuess).toBe('Corvette');
  const advertised = held();
  advertised.iff = { ...friend.iff, publicOnly: true };
  classifyTrack(advertised, blind);
  expect(advertised.identity).toBe(eStandardIdentity.AssumedFriend);
  // Silence carries no evidence for or against any particular navy.
  const unchallenged = held();
  classifyTrack(unchallenged, blind);
  const silent = held();
  silent.iff = null;
  classifyTrack(silent, blind);
  expect(silent.identity).toBe(eStandardIdentity.Unknown);
  expect(silent.posterior).toEqual(unchallenged.posterior);
});

test('a cold, silent echo where IRST would see any ship\'s radiators is no ship: nothing it does transmits', () => {
  const track = held(true);
  Object.assign(track, { rcs: 100, rcsLooks: 20, snr: 50 });
  classifyTrack(track, { ...blind, irst: 1, esm: 1 });
  expect(track.category).not.toBe(eCategory.Vessel);
  expect(track.inert).toBe(true);
  expect(track.clues).toContain('IR none');
  // The same echo with warm radiators seen: a vessel.
  const warm = held();
  Object.assign(warm, { rcs: 100, rcsLooks: 20, snr: 50, irRadiant: 6e-4 });
  warm.sourceSeen.I = 1_200;
  classifyTrack(warm, { ...blind, irst: 1, esm: 1 });
  expect(warm.category).toBe(eCategory.Vessel);
  expect(warm.inert).toBe(false);
});

test('errors are bounded: one contrary feature lowers the confidence but cannot overturn the rest', () => {
  const track = held();
  track.emitters = [heard(eEmitterKind.Radar, RadarBlueprints.Search.nsr300L.emission), heard(eEmitterKind.Iff, SensorTuning.iff.interrogator.red)];
  // A stray chemical-motor reading against an Earth warship's emitters.
  track.spectra = { chemical: 6 };
  classifyTrack(track, blind);
  expect(track.category).toBe(eCategory.Vessel);
  expect(track.idSide).toBe('red');
});

test('a civilian IFF reply selects the merchant hypothesis without borrowing a naval class', () => {
  const track = held();
  track.iff = { name: 'Pelican', shipType: eShipType.Merchant, side: eSide.Neutral,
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
  track.emitters = [heard(eEmitterKind.Radar, patrol.radar.emission), heard(eEmitterKind.Iff, SensorTuning.iff.interrogator.red)];
  const known: IHullFile = {
    blueprintId: patrol.id,
    reply: { name: 'First Hull', shipType: patrol.shipType, side: eSide.Red, pennant: 'P72', prefix: eShipTypeCode.PG },
    emitters: track.emitters.map(({ kind, carrier_GHz, prf_kHz, pulse_us }) => ({ kind, params: { carrier_GHz, prf_kHz, pulse_us } })),
  };
  const context = { ...blind, library: [known] };
  classifyTrack(track, context);
  expect(track.hull?.pennant).toBe('P72');
  const newlyListed: IHullFile = { ...known, reply: { ...known.reply, name: 'Second Hull', pennant: 'P73' } };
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
  track.iff = { name: 'Friend', shipType: eShipType.Corvette, side: eSide.Blue, pennant: 'F11', prefix: eShipTypeCode.FS };
  classifyTrack(track, blind);
  expect(track.identity).toBe(eStandardIdentity.Friend);
  track.iff = { ...track.iff, name: 'Neutral', side: eSide.Neutral, pennant: 'A31' };
  classifyTrack(track, blind);
  expect(track.identity).not.toBe(eStandardIdentity.Friend);
  expect(track.clues).toContain('IFF A31 NEUTRAL');
});

test('changing one model updates its clue without certifying an owner, even on repeated reads', () => {
  const track = held();
  const estimate = heard(eEmitterKind.Iff, SensorTuning.iff.interrogator[eSide.Red]);
  track.emitters = [estimate];
  classifyTrack(track, blind);
  expect(track.idSide).toBeUndefined();
  expect(track.identity).toBe(eStandardIdentity.Unknown);
  expect(track.clues?.some(clue => clue.endsWith('red IFF mode'))).toBe(true);
  Object.assign(estimate, heard(eEmitterKind.Iff, SensorTuning.iff.interrogator[eSide.Blue]));
  classifyTrack(track, { ...blind, time: blind.time + SensorTuning.classifier.refresh_s });
  expect(track.emitters[0]).toBe(estimate);
  expect(track.idSide).toBeUndefined();
  expect(track.identity).toBe(eStandardIdentity.Unknown);
  expect(track.clues?.some(line => line.endsWith('blue IFF mode'))).toBe(true);
});

test('equipment model tones do not claim a unique hull or count repeated harmonics as independent features', () => {
  const track = held();
  Object.assign(track, { rcs: 256, rcsLooks: 50, snr: 1_000 });
  const tone = heard(eEmitterKind.Equipment, equipmentEmissions(patrol)[0]);
  track.emitters = [tone];
  const file: IHullFile = {
    blueprintId: patrol.id,
    reply: { name: 'Known Hull', shipType: patrol.shipType, side: eSide.Red, pennant: 'P72', prefix: eShipTypeCode.PG },
    emitters: [{ kind: eEmitterKind.Equipment, params: tone }],
  };
  const context = { ...blind, library: [file] };
  classifyTrack(track, context);
  expect(track.hull).toBeUndefined();
  const verdict = (t: ContactRecord) => [t.category, t.categorySure, t.classGuess, t.classSure, t.idSide, t.sideSure];
  const original = verdict(track);
  track.emitters = Array.from({ length: 20 }, () => ({ ...tone }));
  classifyTrack(track, context);
  expect(verdict(track)).toEqual(original);
  expect(track.hull).toBeUndefined();
});

test('a LOCK alone is a warning and supplies no side', () => {
  // A ship that only looks like a warship (a drive's IR, a ship-sized echo) is not hostile.
  const ship = held();
  Object.assign(ship, { rcs: 256, rcsLooks: 20, snr: 50, spectra: { [eSpectralClass.Ntr]: 6 }, plumeAt: 1_200 });
  classifyTrack(ship, blind);
  expect(ship.identity).not.toBe(eStandardIdentity.Hostile);
  // An addressed fire-control line is a warning on its own.
  const locking = held();
  locking.emitters = [heard(eEmitterKind.FireControl, Object.values(RadarBlueprints.FireControl)[0].emission)];
  classifyTrack(locking, blind);
  expect(locking.clues).toContain('LOCK ON US');
  expect(locking.identity).toBe(eStandardIdentity.Unknown);
  const silentLocker = held();
  silentLocker.emitters = locking.emitters.map(emitter => ({ ...emitter, heard: 1_190 }));
  classifyTrack(silentLocker, blind);
  expect(silentLocker.clues).not.toContain('LOCK ON US');
  // A neutral's last transponder answer does not turn hostile when it falls silent.
  const trader = held();
  trader.lastIff = { name: 'Lane Trader', shipType: eShipType.Merchant, side: eSide.Neutral, pennant: 'M41', prefix: eShipTypeCode.MS };
  trader.iff = null;
  Object.assign(trader, { rcs: 1_200, rcsLooks: 20, snr: 50, spectra: { [eSpectralClass.Ntr]: 6 } });
  classifyTrack(trader, blind);
  expect(trader.identity).toBe(eStandardIdentity.Neutral);
});

test('a burning Earth hull is read on its burn spectrum: its tones do not make it a Martian auxiliary', () => {
  // Its tones as ESM hears them at full thrust, each line's SNR in proportion to its power at the
  // receiver; its radar set and IFF mode are Earth, and the infrared reads its drive's plume.
  const swift = SHIPS.swift;
  const lines = designLines(swift).map((line) => ({ band_GHz: line.band_GHz, power: RadarEquation.EsmPowerOfEirp(line.eirp_W + line.thrustEirp_W, line.band_GHz) }));
  const strongest = Math.max(...lines.map((line) => line.power));
  const tones = lines.map((line) => ({ ...heard(eEmitterKind.Equipment, { band_GHz: line.band_GHz, prf_kHz: 0, pulse_us: 0 } as IEmission), snr: 40 * line.power / strongest }))
    .filter((tone) => tone.snr >= 1);
  const burning = () => {
    const track = held();
    Object.assign(track, { spectra: { [eSpectralClass.Ntr]: 6 }, plumeAt: 1_200 });
    track.emitters = [...tones, heard(eEmitterKind.Radar, RadarBlueprints.Search.nsr300L.emission), heard(eEmitterKind.Iff, SensorTuning.iff.interrogator.red)];
    return track;
  };
  const red = { ...blind, side: eSide.Red };
  const track = burning();
  classifyTrack(track, red);
  expect(track.idSide).toBe(eSide.Red);
  expect(track.identity).not.toBe(eStandardIdentity.Hostile);
  // Without the plume it may burn or coast: the burn spectrum still explains it.
  const unseen = burning();
  unseen.plumeAt = undefined;
  unseen.spectra = undefined;
  classifyTrack(unseen, red);
  expect(unseen.idSide).toBe(eSide.Red);
});
