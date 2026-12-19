import { expect, test } from 'vitest';
import { bandOf, spectrumPeaks, SPECTRUM_LIVE_S } from '../../src/render/spectrum';
import type { EmitterEstimate } from '../../src/sim/sensors/emission';
import { eEmitterKind, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { eFlightModelId } from '../../src/sim/flight/enums';
import { createDefaultFlight, setFlightModel } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { ePowerState, eSide } from '../../src/sim/ship/enums';
import { spectrumReadout } from '../../src/ui/hud';
import { SpectrumHistory } from '../../src/ui/SpectrumHistory';

const heard = (kind: eEmitterKind, carrier_GHz: number, snr: number | undefined, heardAt: number, prf_kHz = 1): EmitterEstimate => ({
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
  expect(spectrumReadout(at, null)).toMatchObject({ message: 'SELECT A CONTACT', listening: false });
  expect(spectrumReadout(at, { kind: 'track', number: 7 })).toMatchObject({ message: 'NO EMISSIONS HEARD', listening: true, id: 'T07' });
  const loud = { ...at, tracks: [{ ...track, emitters: [heard(eEmitterKind.Radar, 9.6, 1000, 50)] }] };
  const readout = spectrumReadout(loud, { kind: 'track', number: 7 });
  expect(readout.message).toBeUndefined();
  expect(readout.html).toContain('9.600 GHz');
  expect(readout.html).toContain('LIVE');
  expect(spectrumReadout({ ...loud, esmAvailable: false }, { kind: 'track', number: 7 })).toMatchObject({ message: 'ESM OFFLINE' });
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
  const frame = spectrumReadout(now, selected, history);
  expect(frame.capturedAt).toBe(50);
  expect(frame.peaks.map(peak => peak.carrier_GHz)).toEqual([1, 9.6]);
  expect(frame.html).toContain('HIST');
  expect(frame.html).not.toContain('LIVE');
  expect(spectrumReadout(now, selected).peaks.map(peak => peak.carrier_GHz)).toEqual([0.1]);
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
    expect(spectrumReadout(joined, { ...selected, reference }, history)).toMatchObject({ message: 'NO SAVED SPECTRUM', peaks: [] });
  }
  expect(history.Best(a.reference)).toBeUndefined();
  expect(history.Best(b.reference)).toBeUndefined();
  const split = { ...view, time: 31, tracks: [{ ...a, emitters: mixed.emitters }, b] };
  history.Observe(split);
  expect(spectrumReadout(split, selected, history).peaks[0].carrier_GHz).toBe(9.6);
  expect(spectrumReadout(split, { ...selected, number: 8, reference: 43 }, history).peaks[0].carrier_GHz).toBe(1);
  expect(spectrumReadout(split, { ...selected, reference: 43 }, history).peaks).toEqual([]);
});

test('HIST follows the retained lifetime through loss and offline periods, then forgets it on retirement or restart', () => {
  const { view, track, history, selected } = spectrumScene();
  const source = { ...track, emitters: [heard(eEmitterKind.Radar, 9.6, 100, 30)] };
  history.Observe({ ...view, time: 30, tracks: [source] });
  const lost = { ...view, time: 40, esmAvailable: false, tracks: [{ ...track, status: eTrackStatus.Lost }] };
  history.Observe(lost);
  expect(spectrumReadout(lost, selected, history).capturedAt).toBe(30);
  expect(spectrumReadout({ ...lost, power: ePowerState.Down }, selected, history).message).toBe('NO POWER');
  history.Observe({ ...view, time: 45, tracks: [{ ...track, reference: 43 }] });
  expect(history.Best(43)).toBeUndefined();
  history.Observe({ ...view, time: 50, tracks: [track] });
  expect(history.Best(track.reference)).toBeUndefined();
  history.Observe({ ...view, time: 60, tracks: [{ ...track, emitters: [heard(eEmitterKind.Iff, 1, 100, 60)] }] });
  expect(history.Best(track.reference)?.Time).toBe(60);
  history.Observe({ ...view, time: 0, tracks: [track] });
  expect(history.Best(track.reference)).toBeUndefined();
});
