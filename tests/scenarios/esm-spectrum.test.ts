import { expect, test } from 'vitest';
import { bandOf, spectrumPeaks, SPECTRUM_LIVE_S } from '../../src/render/spectrum';
import { ChannelPlan } from '../../src/sim/sensors/ChannelPlan';
import { equipmentCandidates } from '../../src/sim/ship/electromagneticSignature';
import type { IEmitterEstimate } from '../../src/sim/sensors/signals/Emission';
import { eEmitterKind, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { eFlightModelId } from '../../src/sim/flight/enums';
import { createDefaultFlight, setFlightModel } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { ePowerState, eSide } from '../../src/sim/ship/enums';
import { SpectrumReadout } from '../../src/ui/models/SpectrumReadout';
import { SpectrumHistory } from '../../src/ui/SpectrumHistory';

const heard = (kind: eEmitterKind, carrier_GHz: number, snr: number | undefined, heardAt: number, prf_kHz = 1): IEmitterEstimate => ({
  kind, carrier_GHz, carrierSigma: 0.01, prf_kHz, pulse_us: 10, weight: 1e4, heard: heardAt, since: 0, snr,
});

test('a peak stands at its measured carrier, as high as its latest level, and dims once no longer heard', () => {
  const peaks = spectrumPeaks([
    heard(eEmitterKind.Radar, 9.6, 1000, 100),
    heard(eEmitterKind.Equipment, 0.075, 10, 100 - SPECTRUM_LIVE_S - 1, 0),
    heard(eEmitterKind.Jammer, 0, 50, 100, 0),
  ], 100);
  // Lowest frequency first; an estimate without a carrier is not drawn.
  expect(peaks.map((peak) => [peak.tag, peak.band, Math.round(peak.level_dB), peak.live])).toEqual([
    ['EQ', 'VHF', 10, false], ['RAD', 'X', 30, true],
  ]);
  // The width is the carrier's one-sigma error in decades: a firmer reading is narrower.
  expect(peaks[1].width).toBeCloseTo(0.01 / Math.LN10);
});

test('a noise jammer is a broad hump; an estimate without a level stands on the floor', () => {
  const [noise] = spectrumPeaks([heard(eEmitterKind.Jammer, 9.5, 1e4, 10, 0)], 10);
  const [pulsed] = spectrumPeaks([heard(eEmitterKind.Radar, 9.5, undefined, 10)], 10);
  expect(noise.width).toBeGreaterThan(10 * pulsed.width);
  expect(pulsed.level_dB).toBe(0);
  expect(bandOf(35)).toBe('Ka');
  expect(bandOf(0.01)).toBe('');
});

function spectrumScene() {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const view = shipView(ship);
  const track: TrackView = {
    number: 7, reference: 42, status: eTrackStatus.Confirmed, pos: null, vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Esm],
    errAlong: 1, errCross: 1, bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, mature: false,
  };
  return { ship, view, track, history: new SpectrumHistory(), selected: { kind: 'track', number: 7, reference: 42 } as const };
}

test('HIST uses encounter time across a dynamics change even if the helm clock lags', () => {
  const { ship, track, history } = spectrumScene();
  function observe(time: number, snr: number) {
    const received = { ...track, emitters: [heard(eEmitterKind.Radar, 9.6, snr, time)] };
    history.Observe({ ...shipView(ship, null, time), tracks: [received] });
  }
  ship.helm.timeTicks = 50 * 60;
  observe(50, 100);
  setFlightModel(ship.helm, eFlightModelId.M7);
  observe(51, 10);
  expect(history.Best(track.reference)?.Time).toBe(50);
  observe(52, 200);
  expect(history.Best(track.reference)?.Time).toBe(52);
});

test('the spectrum panel names its contact and says why it is empty', () => {
  const { view, track } = spectrumScene();
  const at = { ...view, time: 50, tracks: [track] };
  expect(SpectrumReadout.Read(at, null)).toMatchObject({ message: 'SELECT A CONTACT', listening: false });
  expect(SpectrumReadout.Read(at, { kind: 'track', number: 7 })).toMatchObject({ message: 'NO EMISSIONS HEARD', listening: true, id: 'T07' });
  const loud = { ...at, tracks: [{ ...track, emitters: [heard(eEmitterKind.Radar, 9.6, 1000, 50)] }] };
  const readout = SpectrumReadout.Read(loud, { kind: 'track', number: 7 });
  expect(readout.message).toBeUndefined();
  expect(readout.html).toContain('9.600 GHZ');
  expect(readout.html).toContain('LIVE');
  expect(SpectrumReadout.Read({ ...loud, esmAvailable: false }, { kind: 'track', number: 7 })).toMatchObject({ message: 'ESM OFFLINE' });
});

test('EQ names the catalogue receiver once and keeps all compatible alternatives', () => {
  const { view, track, selected, history } = spectrumScene();
  const emitters = [0.03, 0.1554, 0.2409, 0.8981].map(f => heard(eEmitterKind.Equipment, f, 20, 4, 0));
  const frame = { ...view, time: 4, tracks: [{ ...track, emitters }] };
  history.Observe(frame);
  for (const source of [undefined, history]) {
    const { html } = SpectrumReadout.Read(frame, selected, source);
    expect(html).toContain('POSSIBLE CMS');
    expect(html).not.toContain('CMS CMS');
    expect(html).toContain('POSSIBLE ESM-80 / ESM-90 / ESM-100');
    expect(html).toContain('POSSIBLE PCL-77');
    expect(html).toContain('POSSIBLE IRST / IRST LW / IRST WIDE');
  }
});

test('live EQ caps hold different visits while HIST shows only simultaneous peaks', () => {
  const { view, track, selected, history } = spectrumScene();
  const peakSnr = Array<number>(ChannelPlan.Channels).fill(0);
  const emitters = [heard(eEmitterKind.Equipment, 1.118, 20, 1, 0), heard(eEmitterKind.Equipment, 0.3736, 10, 4, 0)];
  peakSnr[ChannelPlan.ChannelOf(1.118)] = 20;
  peakSnr[ChannelPlan.ChannelOf(0.3736)] = 50;
  const frame = { ...view, time: 4, tracks: [{ ...track, emitters, peakSnr }] };
  history.Observe(frame);
  const live = SpectrumReadout.Read(frame, selected);
  expect(live.peakSnr).toEqual(peakSnr);
  expect(live.html).toContain('POSSIBLE NSR-400L');
  expect(live.html).toContain('OPEN GAS 3500');
  expect(live.html).toContain('OPEN GAS 20000');
  expect(equipmentCandidates(0.3736)).toHaveLength(4);
  expect(equipmentCandidates(90)).toHaveLength(0);
  const snapshot = SpectrumReadout.Read(frame, selected, history);
  expect(snapshot.peakSnr).toBeUndefined();
  expect(snapshot.peaks).toHaveLength(1);
  expect(SpectrumReadout.Read(frame, { ...selected, reference: 43 }).peaks).toEqual([]);
  expect(SpectrumReadout.Read({ ...frame, esmAvailable: false }, selected).peakSnr).toBeUndefined();
  expect(SpectrumReadout.Read({ ...view, tracks: [{ ...track, peakSnr, unresolvedBearing: true }] }, selected).peakSnr).toBeUndefined();
});

test('HIST freezes the loudest observed frame, never assembling a spectrum from individual maxima', () => {
  const { view, track, history, selected } = spectrumScene();
  const loud = heard(eEmitterKind.Radar, 9.6, 1000, 50);
  const first = { ...track, emitters: [loud, heard(eEmitterKind.Iff, 1, 5, 50), heard(eEmitterKind.Equipment, 0.1, 90, 49)] };
  history.Observe({ ...view, time: 50, tracks: [first] });
  loud.carrier_GHz = 2;
  const second = { ...track, emitters: [heard(eEmitterKind.Equipment, 0.1, 900, 110)] };
  const now = { ...view, time: 110, tracks: [second] };
  history.Observe(now);
  const frame = SpectrumReadout.Read(now, selected, history);
  expect(frame.capturedAt).toBe(50);
  expect(frame.peaks.map(peak => peak.carrier_GHz)).toEqual([1, 9.6]);
  expect(frame.html).toContain('HIST');
  expect(frame.html).not.toContain('LIVE');
  expect(SpectrumReadout.Read(now, selected).peaks.map(peak => peak.carrier_GHz)).toEqual([0.1]);
  const equal = { ...track, emitters: [heard(eEmitterKind.Iff, 1, 1000, 120)] };
  history.Observe({ ...now, time: 120, tracks: [equal] });
  expect(history.Best(track.reference)?.Time).toBe(120);
});

test('a shared bearing hides both saved frames and contributes nothing to either after the split', () => {
  const { view, track, history, selected } = spectrumScene();
  const a = { ...track, emitters: [heard(eEmitterKind.Radar, 9.6, 100, 20)] };
  const b = { ...track, number: 8, reference: 43, emitters: [heard(eEmitterKind.Iff, 1, 80, 20)] };
  history.Observe({ ...view, time: 20, tracks: [a, b] });
  const mixed = { ...a, unresolvedBearing: true, emitters: [heard(eEmitterKind.Equipment, 0.1, 500, 30)] };
  const joined = { ...view, time: 30, tracks: [mixed], bearingOwners: new Map([[43, 42]]) };
  history.Observe(joined);
  for (const reference of [42, 43]) {
    expect(SpectrumReadout.Read(joined, { ...selected, reference }, history)).toMatchObject({ message: 'NO SAVED SPECTRUM', peaks: [] });
  }
  expect(history.Best(a.reference)).toBeUndefined();
  expect(history.Best(b.reference)).toBeUndefined();
  const split = { ...view, time: 31, tracks: [{ ...a, emitters: mixed.emitters }, b] };
  history.Observe(split);
  expect(SpectrumReadout.Read(split, selected, history).peaks[0].carrier_GHz).toBe(9.6);
  expect(SpectrumReadout.Read(split, { ...selected, number: 8, reference: 43 }, history).peaks[0].carrier_GHz).toBe(1);
  expect(SpectrumReadout.Read(split, { ...selected, reference: 43 }, history).peaks).toEqual([]);
});

test('HIST follows the retained lifetime through loss and offline periods, then forgets it on retirement or restart', () => {
  const { view, track, history, selected } = spectrumScene();
  const source = { ...track, emitters: [heard(eEmitterKind.Radar, 9.6, 100, 30)] };
  history.Observe({ ...view, time: 30, tracks: [source] });
  const lost = { ...view, time: 40, esmAvailable: false, tracks: [{ ...track, status: eTrackStatus.Lost }] };
  history.Observe(lost);
  expect(SpectrumReadout.Read(lost, selected, history).capturedAt).toBe(30);
  expect(SpectrumReadout.Read({ ...lost, power: ePowerState.Down }, selected, history).message).toBe('NO POWER');
  history.Observe({ ...view, time: 45, tracks: [{ ...track, reference: 43 }] });
  expect(history.Best(43)).toBeUndefined();
  history.Observe({ ...view, time: 50, tracks: [track] });
  expect(history.Best(track.reference)).toBeUndefined();
  history.Observe({ ...view, time: 60, tracks: [{ ...track, emitters: [heard(eEmitterKind.Iff, 1, 100, 60)] }] });
  expect(history.Best(track.reference)?.Time).toBe(60);
  history.Observe({ ...view, time: 0, tracks: [track] });
  expect(history.Best(track.reference)).toBeUndefined();
});
