import { expect, test } from 'vitest';
import { eSensorUnitKey, eSpectralClass } from '../../../src/sim/sensors/enums';
import { InfraredBand } from '../../../src/sim/sensors/InfraredBand';
import { SensorSuite } from '../../../src/sim/sensors/catalog/SensorSuite';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { at } from '../../fixtures/sensors';
import { createRng } from '../../../src/sim/rng';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { bodyIntensity } from '../../../src/sim/ship/thermalSignature';

const ir = SensorTuning.ir;
const reference = ir.referenceBand_um;
const longWave = { Low_um: 8, High_um: 12 };

test('a band collects Planck\'s share of a blackbody: all of it across the spectrum, little of a cold one at short waves', () =>
{
    expect(InfraredBand.Fraction(300, { Low_um: 0.01, High_um: 1e6 })).toBeCloseTo(1, 9);
    // 3–5 µm: a 500 K radiator puts 15 % of its power there, a 165 K rock 2.6·10⁻⁵.
    expect(InfraredBand.Fraction(500, reference)).toBeCloseTo(0.1482, 3);
    expect(InfraredBand.Fraction(165, reference) / 2.6e-5).toBeCloseTo(1, 1);
    // 8–12 µm takes some 6 % of the rock's.
    expect(InfraredBand.Fraction(165, longWave)).toBeCloseTo(0.059, 2);
});

test('the reference band reads every source as calibrated; a long-wave band favours the cold ones', () =>
{
    for (const temperature of Object.values(ir.colorTemperature_K))
        expect(InfraredBand.Response(temperature, reference, reference)).toBeCloseTo(1, 12);
    const body = InfraredBand.Response(ir.colorTemperature_K[eSpectralClass.Body], longWave, reference);
    const plume = InfraredBand.Response(ir.colorTemperature_K[eSpectralClass.Ntr], longWave, reference);
    expect(body / plume).toBeGreaterThan(100);
    // A wider band pays √Δλ in noise: for a plume 3–12 µm is no better than 3–5 µm.
    expect(InfraredBand.Response(ir.colorTemperature_K[eSpectralClass.Ntr], { Low_um: 3, High_um: 12 }, reference)).toBeLessThan(1);
});

test('a 10 km rock in the reference band glows like 2 MW at a radiator\'s colour; brightness grows as its area', () =>
{
    expect(bodyIntensity(5) / ir.body_perMW).toBeCloseTo(2.1, 1);
    expect(bodyIntensity(15) / bodyIntensity(5)).toBeCloseTo(9, 9);
    // A kilometre rock is a hundredth of that: below any receiver's reach in practice.
    expect(bodyIntensity(0.5) / ir.body_perMW).toBeLessThan(0.03);
});

test('every IRST model carries its own pass band; the fitted one works in the reference band', () =>
{
    const sets = Object.values(SensorSuite.Models).filter(set => set.role === eSensorUnitKey.Irst);
    expect(sets.length).toBeGreaterThan(1);
    const widths = new Set(sets.map(set => { const band = SensorSuite.InfraredBand(set); return band.High_um - band.Low_um; }));
    expect(widths.size).toBe(sets.length);
    expect(SensorSuite.InfraredBand(SensorSuite.Models.irst)).toEqual(reference);
});

test('only the signal limits infrared: no range cuts a source off, in any band', () =>
{
    const origin = at(1, 0, 0);
    // Ten times the reach at unit intensity takes a hundred times the light.
    expect(Detection.IrstReach_km(100)).toBeCloseTo(10 * Detection.IrstReach_km(1), 6);
    expect(LinkMargin.Infrared(1e4, 1e6, 1)).toBeCloseTo(1e4 * (ir.rangeRef_km / 1e6) ** 2, 9);
    for (const set of Object.values(SensorSuite.Models).filter(s => s.role === eSensorUnitKey.Irst))
    {
        const band = SensorSuite.InfraredBand(set);
        const response = InfraredBand.Response(ir.colorTemperature_K[eSpectralClass.Radiator], band, reference);
        const reach = Detection.IrstReach_km(1e4 * response);
        expect(reach).toBeGreaterThan(1_000_000);
        const near = at(2, reach / 3, 0, { ir: 1e4 }), far = at(3, 3 * reach, 0, { ir: 1e4 });
        expect(Irst.Receive(origin, [near], 1, createRng(3), undefined, [], band)).toHaveLength(1);
        expect(Irst.Receive(origin, [far], 1, createRng(3), undefined, [], band)).toHaveLength(0);
        // Two sources in one cell are one spot, whatever separates them in range.
        const together = Irst.Receive(origin, [far, near], 1, createRng(3), undefined, [], band);
        expect(together).toHaveLength(1);
        expect(together[0].objectId).toBe(near.id);
    }
});

test('a damaged IRST lowers SNR without biasing the calibrated received intensity', () =>
{
    const origin = at(1, 0, 0);
    const source = at(2, 10_000, 0, { ir: 1 });
    const [full] = Irst.Receive(origin, [source], 1, createRng(5));
    const [half] = Irst.Receive(origin, [source], 0.5, createRng(5));
    expect(half.snr).toBeCloseTo(full.snr! / 2, 12);
    expect(half.intensity).toBeCloseTo(full.intensity!, 12);
});
