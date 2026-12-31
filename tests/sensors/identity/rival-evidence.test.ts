import { expect, test } from 'vitest';
import { RivalEvidence, type IDifference } from '../../../src/sim/sensors/identity/RivalEvidence';
import { IdentityCaption } from '../../../src/sim/sensors/identity/IdentityCaption';

function channel(delta: number[], variance = 0): IDifference
{
    return { Delta2: Float64Array.from(delta, x => x * x), Variance: new Float64Array(delta.length).fill(variance) };
}

function trial(bias: number[], channels: IDifference[], priors = bias.map(() => 1)): RivalEvidence
{
    let draws = 0;
    const model = new RivalEvidence(0, Float64Array.from(priors, Math.log), channels, () => bias[++draws]);
    expect(draws).toBe(bias.length - 1);
    return model;
}

test('a limited feature never separates identical designs or averages away design spread', () =>
{
    const model = trial([0, 0, 0], [channel([0, 2, 0], 4)]);
    model.Add(0, 0);
    expect(model.Review()).toBe(false);
    model.Add(0, 0.25);
    expect(model.Review()).toBe(true);
    expect(model.Probability(0)).toBeCloseTo(1 / (2 + Math.exp(-0.25)), 12);
    model.Add(0, 1e9);
    model.Review();
    expect(model.Probability(0)).toBeCloseTo(1 / (2 + Math.exp(-0.5)), 8);
    expect(model.Probability(0)).toBe(model.Probability(2));
    expect(model.Review()).toBe(false);
});

test('one draw per rival and the actual leading probability, even on a wrong firm answer', () =>
{
    const model = trial([0, -3, 0], [channel([0, 1, 1])]);
    model.Add(0, 4);
    model.Review();
    const sum = 1 + Math.exp(4) + Math.exp(-2);
    expect(model.Probability(1)).toBeCloseTo(Math.exp(4) / sum, 12);
    expect(model.Probability(0)).toBeCloseTo(1 / sum, 12);
    model.Add(0, 32);
    model.Review();
    expect(model.Probability(1)).toBeCloseTo(model.Probability(0), 12);
    model.Add(0, 1_000_000);
    model.Review();
    expect(model.Probability(0)).toBe(1);
});

test('profile and radio precision add independently with unequal priors', () =>
{
    const features = [channel([0, 1, 0]), channel([0, 0, 1])];
    const model = trial([0, 0, 0], features, [1, 0.5, 0.5]);
    model.Add(0, 2);
    model.Add(1, 2);
    model.Review();
    expect(model.Probability(0)).toBeCloseTo(1 / (1 + Math.exp(-1)), 12);
    expect(model.Probability(1) + model.Probability(2)).toBeCloseTo(1 - model.Probability(0), 12);
});

test('even a mistaken rival can replace a previous mistake on strong fresh evidence', () =>
{
    const model = trial([0, -4, -3], [channel([0, 1, 0]), channel([0, 0, 1])]);
    const label = new IdentityCaption(IdentityCaption.Group([0, 1, 2]));
    const leaders: number[] = [];
    const shown: number[] = [];
    for (const [a, b] of [[16, 0], [48, 9], [10, 7], [10, 6], [12, 50]])
    {
        model.Add(0, a);
        model.Add(1, b);
        model.Review();
        const scores = [0, 1, 2].map(i => model.Probability(i));
        const winner = scores.indexOf(Math.max(...scores));
        if (leaders.at(-1) !== winner) leaders.push(winner);
        label.Review(model);
        if (label.Value !== null && shown.at(-1) !== label.Value) shown.push(label.Value);
        if (label.Value !== null) expect(label.Support).toBeCloseTo(scores[label.Value], 12);
    }
    expect(leaders).toEqual([1, 2, 0]);
    expect(shown).toEqual(leaders);
    expect(label.Firm).toBe(true);
});

test('sum alternative projects before publishing type confidence', () =>
{
    const model = trial([0, 0, 0], [channel([0, 0, 1])]);
    const type = new IdentityCaption(IdentityCaption.Group(['patrol', 'patrol', 'merchant']));
    model.Add(0, 12);
    model.Review();
    type.Review(model);
    expect(type.Value).toBe('patrol');
    expect(type.Firm).toBe(true);
    expect(type.Support).toBeCloseTo(model.Probability(0) + model.Probability(1), 12);
    expect(model.Probability(0)).toBeLessThan(0.5);
});

test('new evidence can demote, withdraw and correct an answer without using the simulated truth', () =>
{
    const model = trial([0, 0], []);
    const label = new IdentityCaption(IdentityCaption.Group(['first', 'second']));
    let odds = 0;
    for (const [support, name, firm] of [[0.91, 'first', true], [0.72, 'first', true], [0.645, 'first', false],
        [0.43, null, false], [0.223, 'second', false], [0.096, 'second', true]] as const)
    {
        const next = Math.log(support / (1 - support));
        model.Report([0], next - odds);
        odds = next;
        expect(model.Review()).toBe(true);
        label.Review(model);
        expect(label.Value).toBe(name);
        expect(label.Firm).toBe(firm);
        expect(model.Review()).toBe(false);
    }
});

test('Gaussian KL variance mismatch penalizes both overly wide and overly narrow rivals with matching mean', () =>
{
    const wideRival: IDifference = {
        Delta2: new Float64Array([0, 0]),
        Variance: new Float64Array([0.1, 5.05]),
        Spread: { Source: 0.1, Rival: new Float64Array([0.1, 10]) },
    };
    const wide = trial([0, 0], [wideRival]);
    wide.Add(0, 10);
    wide.Review();
    expect(wide.Probability(0)).toBeGreaterThan(wide.Probability(1));

    const narrowRival: IDifference = {
        Delta2: new Float64Array([0, 0]),
        Variance: new Float64Array([10, 5.05]),
        Spread: { Source: 10, Rival: new Float64Array([10, 0.1]) },
    };
    const narrow = trial([0, 0], [narrowRival]);
    narrow.Add(0, 10);
    narrow.Review();
    expect(narrow.Probability(0)).toBeGreaterThan(narrow.Probability(1));
});
