import { expect, test } from 'vitest';
import { SHIPS, type ShipBlueprint } from '../../src/sim/blueprints';
import { chaffEnvelope } from '../../src/sim/environment';
import { IdentityProfiles } from '../../src/sim/sensors/identity/IdentityProfiles';
import { eObjectKind } from '../../src/sim/sensors/enums';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { stepEncounter } from '../../src/sim/ship/encounter';
import { duel } from '../fixtures/weapons';

test('a chaff cloud blooms within seconds, then disperses to a tenth at the end of its life', () => {
  const { bloom_s, dispersal_s, life_s } = SensorTuning.chaff;
  expect(chaffEnvelope(0)).toBe(0);
  expect(chaffEnvelope(5 * bloom_s)).toBeGreaterThan(0.99);
  expect(chaffEnvelope(dispersal_s)).toBeCloseTo(Math.exp(-1), 3);
  expect(chaffEnvelope(life_s)).toBeCloseTo(SensorTuning.classifier.faded, 3);
});

test('each CMEE sets its own cloud peak independent of hull and heading', () =>
{
    const release = (design: ShipBlueprint, heading: number) =>
    {
        const { player, encounter, order, step } = duel(4205, SHIPS.swift, design);
        player.helm.s.heading = heading;
        order({ kind: 'chaff' });
        step(design.cmee.interval_s);
        const cloud = encounter.environment.objects.find(o => o.kind === eObjectKind.Chaff)!;
        return cloud.initial;
    };
    for (const design of Object.values(SHIPS))
    {
        expect(release(design, 0)).toBe(design.cmee.rcs_m2);
        expect(release(design, Math.PI / 2)).toBe(design.cmee.rcs_m2);
    }
});

test('successive charges keep their rated peak and independent bloom times as the launcher turns', () =>
{
    const { player, encounter, order } = duel(4205, SHIPS.swift, SHIPS.burevestnik);
    const stock = player.Cmee.Packs;
    const { charges, interval_s, rcs_m2 } = player.blueprint.cmee;
    const period = (charges + 1) * interval_s;
    for (const heading of [0, Math.PI / 2, Math.PI])
    {
        player.helm.s.heading = heading;
        order({ kind: 'chaff' });
        for (let s = 0; s < period; s++) stepEncounter(encounter, 1);
    }
    const clouds = encounter.environment.objects.filter(o => o.kind === eObjectKind.Chaff);
    expect(player.Cmee.Packs).toBe(stock - 3);
    expect(clouds).toHaveLength(3 * charges);
    for (const [i, cloud] of clouds.entries())
    {
        const born = period * Math.floor(i / charges) + interval_s * (1 + i % charges);
        expect(cloud.born).toBe(born);
        expect(cloud.initial).toBe(rcs_m2);
        expect(cloud.rcs).toBeCloseTo(rcs_m2 * chaffEnvelope(3 * period - born), 8);
    }
});

test('the chaff hypothesis covers faded small kits and fresh large kits without identifying the launcher', () =>
{
    const kits = Object.values(SHIPS).map(bp => bp.cmee.rcs_m2);
    const chaff = IdentityProfiles.Build().filter(h => h.label === 'Chaff');
    expect(chaff).toHaveLength(1);
    const span = chaff[0].rcs as { lo: number; hi: number };
    expect(Math.exp(span.lo)).toBeCloseTo(Math.min(...kits) * SensorTuning.classifier.faded, 8);
    expect(Math.exp(span.hi)).toBeCloseTo(Math.max(...kits), 8);
});
