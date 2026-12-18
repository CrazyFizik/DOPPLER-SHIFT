import { expect, test } from 'vitest';
import { IdentityCatalogue } from '../../../src/sim/sensors/identity/IdentityCatalogue';
import { ChannelPlan } from '../../../src/sim/sensors/ChannelPlan';
import { eIdentityFeature, eObjectKind } from '../../../src/sim/sensors/enums';
import { eShipType, eSide } from '../../../src/sim/ship/enums';

function project(id: string): number
{
    const index = IdentityCatalogue.Shared.IndexOf(eObjectKind.Ship, id);
    if (index < 0) throw new Error(id);
    return index;
}

test('each project appears once with the same prior regardless of its operator', () =>
{
    const catalogue = IdentityCatalogue.Shared;
    const first = project('pike'), second = project('ravenIIB'), other = project('swift');
    const weights = catalogue.LogPrior.map(Math.exp);
    expect(weights.reduce((sum, p) => sum + p)).toBeCloseTo(1, 12);
    expect(weights[first]).toBeCloseTo(weights[other], 12);
    expect(weights[second]).toBeCloseTo(weights[other], 12);
    const ships = catalogue.Entries.filter(h => h.ShipType);
    expect(new Set(ships.map(h => h.blueprintId)).size).toBe(ships.length);
    for (const ship of ships) expect(Math.exp(ship.lnPrior)).toBeCloseTo(weights[first], 12);
    expect(Object.fromEntries(ships.filter(h => h.side).map(h => [h.blueprintId, h.side])))
        .toEqual({ burevestnik: eSide.Blue, sentinel: eSide.Red, herald: eSide.Red });
    expect(catalogue.Entries[first].ShipType).toBe(eShipType.PatrolShip);
    expect(catalogue.Entries[second].ShipClass).toBe('Raven II');
    expect(catalogue.IndexOf(eObjectKind.Ship, 'missing')).toBe(-1);
});

test('twins have no size or emitter model separation, and a close profile has no design floor', () =>
{
    const table = IdentityCatalogue.Shared;
    const first = project('pike'), second = project('ravenIIB');
    const row = table.Row(first);
    for (const c of [eIdentityFeature.Size, eIdentityFeature.Search, eIdentityFeature.Tracking])
        expect(row[c]!.Delta2[second]).toBe(0);
    expect(row[eIdentityFeature.Acceleration]!.Delta2[second]).toBeGreaterThan(0);
    expect(row[eIdentityFeature.Profile]!.Delta2[second]).toBeGreaterThan(0);
    expect(row[eIdentityFeature.Profile]!.Variance[second]).toBe(0);
    const spectrum = table.Entries[first].design!.coast;
    for (let k = 0; k < ChannelPlan.Channels; k++)
    {
        if (ChannelPlan.Has(spectrum.Mask, k)) expect(row[eIdentityFeature.Line + k]!.Delta2[second]).toBe(0);
    }
});

test('drive light separates the two patrol engines but a shared engine carries no project evidence', () =>
{
    const row = IdentityCatalogue.Shared.Row(project('pike'));
    expect(row[eIdentityFeature.Plume]!.Delta2[project('ravenIIB')]).toBeGreaterThan(0);
    expect(row[eIdentityFeature.Plume]!.Delta2[project('trader')]).toBe(0);
    expect(row[eIdentityFeature.Plume]!.Delta2[project('swift')]).toBe(0);
});

test('a common engine channel can carry a level difference without inventing a new line', () =>
{
    const first = project('pike'), other = project('ravenIIB');
    const row = IdentityCatalogue.Shared.Row(first);
    const channel = eIdentityFeature.Line + ChannelPlan.ChannelOf(0.3736);
    expect(row[channel]!.Delta2[other]).toBe(0);
    expect(row[channel + ChannelPlan.Channels]!.Delta2[other]).toBeGreaterThan(0);
    expect(row[channel + ChannelPlan.Channels]!.Variance[other]).toBeGreaterThan(0);
});

test('every active feature is finite and self-comparison adds zero information', () =>
{
    const table = IdentityCatalogue.Shared;
    for (const [i] of table.Entries.entries())
    {
        for (const term of table.Row(i))
        {
            if (!term) continue;
            expect(term.Delta2[i]).toBe(0);
            expect(term.Delta2.every(x => Number.isFinite(x) && x >= 0)).toBe(true);
            expect(term.Variance.every(x => Number.isFinite(x) && x >= 0)).toBe(true);
        }
    }
});
