// A channelised receiver reports an equipment tone by its channel: one tone fills one channel of a
// contact's heard spectrum at any SNR, while the other emitters' parameters stay measured.
import { expect, test } from 'vitest';
import { Emission } from '../../src/sim/sensors/signals/Emission';
import { ChannelPlan } from '../../src/sim/sensors/ChannelPlan';
import { eEmitterKind } from '../../src/sim/sensors/enums';
import { createRng } from '../../src/sim/rng';

test('an equipment tone is heard on its own channel at any SNR; a radar carrier is measured', () => {
  const random = createRng(5);
  const tone = { carrier_GHz: ChannelPlan.Centre_GHz(8), prf_kHz: 0, pulse_us: 0 };
  for (let i = 0; i < 2_000; i++) expect(Emission.Intercept(tone, eEmitterKind.Equipment, 1, random).carrier_GHz).toBe(tone.carrier_GHz);
  const radar = { carrier_GHz: 3, prf_kHz: 1, pulse_us: 20 };
  const carriers = Array.from({ length: 200 }, () => Emission.Intercept(radar, eEmitterKind.Radar, 1, random).carrier_GHz);
  expect(new Set(carriers).size).toBeGreaterThan(100);
});
