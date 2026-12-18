import { expect, test } from 'vitest';
import { eSensorUnitKey, eSpectralClass } from '../../../src/sim/sensors/enums';
import { InfraredBand } from '../../../src/sim/sensors/InfraredBand';
import { infraredBandOf, SENSOR_UNITS } from '../../../src/sim/sensors/sensorSuite';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { at } from '../../fixtures/sensors';
import { createRng } from '../../../src/sim/rng';
import { createIrstMemory, stepInfrared } from '../../../src/sim/sensors/passive';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';
import { irstReach_km } from '../../../src/sim/sensors/signature';
import { bodyIntensity } from '../../../src/sim/ship/thermalSignature';

const ir = SENSOR_TUNING.ir;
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

test('a 10 km rock in the reference band glows like a 2 MW radiator; brightness grows as its area', () =>
{
    expect(bodyIntensity(5) / ir.radiator_perMW).toBeCloseTo(2.1, 1);
    expect(bodyIntensity(15) / bodyIntensity(5)).toBeCloseTo(9, 9);
    // A kilometre rock is a hundredth of that: below any receiver's reach in practice.
    expect(bodyIntensity(0.5) / ir.radiator_perMW).toBeLessThan(0.03);
});

test('every IRST model carries its own pass band; the fitted one works in the reference band', () =>
{
    const sets = Object.values(SENSOR_UNITS).filter(set => set.role === eSensorUnitKey.Irst);
    expect(sets.length).toBeGreaterThan(1);
    const widths = new Set(sets.map(set => { const band = infraredBandOf(set); return band.High_um - band.Low_um; }));
    expect(widths.size).toBe(sets.length);
    expect(infraredBandOf(SENSOR_UNITS.irst)).toEqual(reference);
});

test('the 90,000 km field includes its rim and discards distant sources before merging in every band', () =>
{
    const origin = at(1, -20_000, 0);
    const rim = at(2, 70_000, 0, { ir: 10_000 });
    const distant = at(3, 70_001, 0, { ir: 1e7 });
    expect(ir.maxRange_km).toBe(90_000);
    expect(irstReach_km(1e7)).toBe(ir.maxRange_km);
    expect(LinkMargin.Infrared(1e7, ir.maxRange_km + 1, 1)).toBe(0);
    for (const set of Object.values(SENSOR_UNITS).filter(s => s.role === eSensorUnitKey.Irst))
    {
        const memory = createIrstMemory();
        const band = infraredBandOf(set);
        const alone = stepInfrared(origin, [rim], 1, createRng(3), undefined, undefined, [], band);
        expect(alone).toHaveLength(1);
        const together = stepInfrared(origin, [distant, rim], 1, createRng(3), memory, undefined, [], band);
        expect(together).toEqual(alone);
        expect([...memory.spots.keys()]).toEqual([rim.id]);
        const beyond = { ...distant, id: rim.id };
        const noDraw = (): number => { throw new Error('An out-of-field source used the sample stream'); };
        expect(stepInfrared(origin, [beyond], 1, noDraw, memory, undefined, [], band)).toEqual([]);
        expect(memory.spots.size).toBe(0);
    }
});
