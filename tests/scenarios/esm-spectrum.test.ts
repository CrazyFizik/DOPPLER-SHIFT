import { expect, test } from 'vitest';
import { bandOf, spectrumPeaks, SPECTRUM_LIVE_S } from '../../src/render/spectrum';
import type { EmitterEstimate } from '../../src/sim/sensors/emission';
import { eEmitterKind, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { createDefaultFlight } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { eSide } from '../../src/sim/ship/enums';
import { spectrumReadout } from '../../src/ui/hud';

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

test('the spectrum panel names its contact and says why it is empty', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const view = shipView(ship);
  const track: TrackView = {
    number: 7, status: eTrackStatus.Confirmed, pos: null, vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Esm],
    errAlong: 1, errCross: 1, bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, mature: false,
  };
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
