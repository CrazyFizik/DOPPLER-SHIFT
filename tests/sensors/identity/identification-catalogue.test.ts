import { expect, test } from 'vitest';
import { SHIPS, designAcceleration } from '../../../src/sim/blueprints';
import { IdentityCatalogue } from '../../../src/sim/sensors/identity/IdentityCatalogue';
import { ChannelPlan } from '../../../src/sim/sensors/ChannelPlan';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { eCategory, eEmitterKind, eIdentityFeature, eObjectKind } from '../../../src/sim/sensors/enums';
import { eShipType, eSide } from '../../../src/sim/ship/enums';

test('two radar fits share one physical prior and only the active fit adds a possible emission', () =>
{
    const rounds = IdentityCatalogue.Shared.Entries.filter(h => h.category === eCategory.Ordnance);
    const radar = rounds.filter(h => h.heat?.hi === Math.log(TORPEDOES.sarh.ir));
    expect(radar).toHaveLength(1);
    expect(radar[0].emitters[eEmitterKind.Seeker]).toEqual([TORPEDOES.dual.seeker.active!.emission]);
    expect(rounds.reduce((sum, h) => sum + Math.exp(h.lnPrior), 0)).toBeCloseTo(SensorTuning.classifier.prior.ordnance);
    expect(new Set(rounds.map(h => h.lnPrior)).size).toBe(1);
});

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
    expect(catalogue.Entries[second].ShipClass).toBe('Rook-class patrol ship');
    expect(catalogue.IndexOf(eObjectKind.Ship, 'missing')).toBe(-1);
});

test('a demonstrated limit rules out only slower projects, allowing for the jets', () =>
{
    const table = IdentityCatalogue.Shared;
    const slow = project('pike'), fast = project('ravenIIB');
    const a = table.Entries[slow];
    const b = table.Entries[fast];
    expect(a.maxAccel).toBe(designAcceleration(SHIPS.pike));
    expect(b.maxAccel).toBe(designAcceleration(SHIPS.ravenIIB));
    const limit = a.maxAccel + a.translationAccel!;
    expect(limit).toBeGreaterThan(a.maxAccel);
    expect(limit).toBeLessThan(b.maxAccel);
    const mid = (limit + b.maxAccel) / 2;
    const low = table.Exceeded(0, limit);
    expect(low).not.toContain(slow);
    expect(low).not.toContain(fast);
    const high = table.Exceeded(limit, mid);
    expect(high).toContain(slow);
    expect(high).not.toContain(fast);
    expect(table.Exceeded(mid, b.maxAccel)).not.toContain(slow);
    expect(high).not.toContain(table.Entries.findIndex(h => h.category === null));
});

test('twins have no size or emitter model separation, and a close profile has no design floor', () =>
{
    const table = IdentityCatalogue.Shared;
    const first = project('pike'), second = project('ravenIIB');
    const row = table.Row(first);
    for (const c of [eIdentityFeature.Size, eIdentityFeature.Search, eIdentityFeature.Tracking])
        expect(row[c]!.Delta2[second]).toBe(0);
    expect(row[eIdentityFeature.Profile]!.Delta2[second]).toBeGreaterThan(0);
    expect(row[eIdentityFeature.Profile]!.Variance[second]).toBe(0);
    const spectrum = table.Entries[first].design!.coast;
    for (let k = 0; k < ChannelPlan.Channels; k++)
    {
        if (ChannelPlan.Has(spectrum.Mask, k)) expect(row[eIdentityFeature.Line + k]!.Delta2[second]).toBe(0);
    }
});

test('drive light measures the jet and its radiators: a different drive separates, a shared one does not', () =>
{
    // Raven II's 200 GW drive stands out. Raven and Swift share a jet power, but Swift's hotter exhaust
    // needs larger radiators. Swift shares its drive with the merchant: that light carries no project evidence.
    const row = IdentityCatalogue.Shared.Row(project('pike'));
    expect(row[eIdentityFeature.Plume]!.Delta2[project('ravenIIB')]).toBeGreaterThan(0);
    expect(row[eIdentityFeature.Plume]!.Delta2[project('swift')]).toBeGreaterThan(0);
    expect(IdentityCatalogue.Shared.Row(project('swift'))[eIdentityFeature.Plume]!.Delta2[project('trader')]).toBe(0);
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

test('absent RCS or heat features are contradicted instead of matching at log-zero (1 m² / 1.0 IR)', () =>
{
    const table = IdentityCatalogue.Shared;
    const flare = table.IndexOf(eObjectKind.Flare);
    const chaff = table.IndexOf(eObjectKind.Chaff);
    const torpedo = table.IndexOf(eObjectKind.Torpedo);
    const ship = project('burevestnik');
    expect(table.Row(flare)[eIdentityFeature.Size]).toBeNull();
    expect(table.Row(chaff)[eIdentityFeature.Heat]).toBeNull();
    expect(table.Row(torpedo)[eIdentityFeature.Size]!.Delta2[flare]).toBeGreaterThan(0);
    expect(table.Row(ship)[eIdentityFeature.Heat]!.Delta2[chaff]).toBeGreaterThan(0);
    expect(table.Row(flare)[eIdentityFeature.Heat]!.Delta2[chaff]).toBeGreaterThan(0);
});
