import { describe, expect, test } from 'vitest';
import { LookChain } from '../../src/sim/sensors/LookChain';
import { IdentityFeatures } from '../../src/sim/sensors/identity/IdentityFeatures';
import type { IBearingPlot } from '../../src/sim/sensors/Observation';
import type { ReceiverEvidence } from '../../src/sim/sensors/picture/ContactRecord';
import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { eContactActivation, eEmitterKind } from '../../src/sim/sensors/enums';

/** Looks of one chance that it takes to hold the source. */
function looksToHold(p: number): number
{
    const chain = new LookChain();
    for (let n = 1; n <= 10_000; n++)
    {
        chain.Add(p);
        if (chain.Held) return n;
    }
    return Infinity;
}

/** Chance that a run of three has come within `n` looks, by counting every outcome. */
function exact(p: number, n: number): number
{
    let sum = 0;
    for (let mask = 0; mask < 1 << n; mask++)
    {
        const hits = mask.toString(2).padStart(n, '0');
        if (hits.includes('111')) sum += p ** hits.replaceAll('0', '').length * (1 - p) ** hits.replaceAll('1', '').length;
    }
    return sum;
}

describe('the chance that a set holds a source', () =>
{
    test('a certain echo opens a hold on the third look', () => expect(looksToHold(1)).toBe(CmsTuning.Run));

    test('the optional median-look opener changes admission only and remembers it through a brief fade', () =>
    {
        const chain = new LookChain(eContactActivation.MedianLook);
        for (let i = 0; i < 40; i++) chain.Add(0.49);
        expect(chain.Held).toBe(false);
        chain.Add(0.5);
        expect(chain.Held).toBe(true);
        chain.Add(0.49);
        expect(chain.Held).toBe(true);
        for (let i = 0; i < CmsTuning.Run; i++) chain.Add(0);
        expect(chain.Held).toBe(false);
        chain.Reset();
        chain.Add(0.49);
        expect(chain.Held).toBe(false);
        const copy = chain.Clone();
        copy.Add(0.5);
        expect(copy.Held).toBe(true);
        chain.Reset();
        chain.Add(0);
        chain.Add(0);
        chain.Add(0.5);
        expect(chain.Held).toBe(true);
    });

    test.each([0.9, 0.7, 0.5, 0.4])('at Pd %f it opens when a run of three has more likely come than not', p =>
    {
        const n = looksToHold(p);
        expect(exact(p, n)).toBeGreaterThanOrEqual(0.5);
        expect(exact(p, n - 1)).toBeLessThan(0.5);
    });

    test('it ends after three misses, sooner for a source that was already faint, and one good look restores it', () =>
    {
        const strong = new LookChain();
        for (let i = 0; i < 10; i++) strong.Add(0.95);
        strong.Add(0);
        strong.Add(0);
        expect(strong.Held).toBe(true);
        strong.Add(0);
        expect(strong.Held).toBe(false);
        strong.Add(0.95);
        expect(strong.Held).toBe(true);

        const faint = new LookChain();
        for (let i = 0; i < 100; i++) faint.Add(0.4);
        expect(faint.Held).toBe(true);
        faint.Add(0);
        faint.Add(0);
        expect(faint.Held).toBe(false);
    });

    test('just above the faintest look a hold lasts, just below it does not', () =>
    {
        const chain = new LookChain();
        for (let i = 0; i < 3; i++) chain.Add(1);
        for (let i = 0; i < 50; i++) chain.Add(CmsTuning.Faint + 0.01);
        expect(chain.Held).toBe(true);
        for (let i = 0; i < 3; i++) chain.Add(CmsTuning.Faint - 0.01);
        expect(chain.Held).toBe(false);
    });

    test('a copy goes its own way', () =>
    {
        const chain = new LookChain();
        chain.Add(1);
        chain.Add(1);
        const copy = chain.Clone();
        copy.Add(1);
        expect([chain.Held, copy.Held]).toEqual([false, true]);
    });

    test('reacquireOnLoss requires a fresh run of three after three misses while preserving continuous handover', () =>
    {
        const fcr = new LookChain(eContactActivation.Run, true);
        for (let i = 0; i < 3; i++) fcr.Add(0.95);
        expect(fcr.Held).toBe(true);
        // Two misses keep Alive and Held intact.
        fcr.Add(0);
        fcr.Add(0);
        expect(fcr.Held).toBe(true);
        // Third miss drops Alive and resets the run state.
        fcr.Add(0);
        expect(fcr.Alive).toBe(false);
        expect(fcr.Held).toBe(false);
        // A single hit is no longer enough: FCR must reacquire over a fresh 3-dwell run.
        const clone = fcr.Clone();
        fcr.Add(0.95);
        expect(fcr.Held).toBe(false);
        fcr.Add(0.95);
        expect(fcr.Held).toBe(false);
        fcr.Add(0.95);
        expect(fcr.Held).toBe(true);
        // Clones inherit the reset policy, and an explicit continuous handover still confirms immediately.
        clone.Add(0.95);
        expect(clone.Held).toBe(false);
        clone.Confirm();
        expect(clone.Held).toBe(true);
    });
});

test('a faint signal is heard now and then, each kind by itself, a loud one at every sample', () =>
{
    const track = {} as ReceiverEvidence;
    const plot = (emitter: eEmitterKind, chance: number) => ({ emitter, chance }) as IBearingPlot;
    const heard = (emitter: eEmitterKind, chance: number, samples: number) =>
        Array.from({ length: samples }, () => IdentityFeatures.Heard(track, plot(emitter, chance))).filter(Boolean).length;
    expect(heard(eEmitterKind.Radar, 1, 10)).toBe(10);
    // 16 · 0.03 = 0.48, 17 · 0.03 = 0.51.
    expect(heard(eEmitterKind.Transponder, 0.03, 16)).toBe(0);
    expect(heard(eEmitterKind.Radar, 0.03, 1)).toBe(0);
    expect(heard(eEmitterKind.Transponder, 0.03, 1)).toBe(1);
    // In the long run as many are heard as are to be expected.
    expect(heard(eEmitterKind.Transponder, 0.03, 10_000)).toBeCloseTo(300, -1);
    expect(heard(eEmitterKind.Jammer, 0.6, 1_000)).toBe(600);
});
