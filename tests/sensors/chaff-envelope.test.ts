import { expect, test } from 'vitest';
import { SHIPS, type ShipBlueprint } from '../../src/sim/blueprints';
import { SIM_DT } from '../../src/sim/clock';
import { chaffEnvelope } from '../../src/sim/environment';
import { allHypotheses, hullRcs } from '../../src/sim/sensors/classifier';
import { eObjectKind } from '../../src/sim/sensors/enums';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { stepEncounter } from '../../src/sim/ship/encounter';
import { duel } from '../fixtures/weapons';

test('a chaff cloud blooms within seconds, then disperses to a tenth at the end of its life', () => {
  const { bloom_s, dispersal_s, life_s } = SENSOR_TUNING.chaff;
  expect(chaffEnvelope(0)).toBe(0);
  expect(chaffEnvelope(5 * bloom_s)).toBeGreaterThan(0.99);
  expect(chaffEnvelope(dispersal_s)).toBeCloseTo(Math.exp(-1), 3);
  expect(chaffEnvelope(life_s)).toBeCloseTo(SENSOR_TUNING.classifier.faded, 3);
});

test('a kit scales with the fitted hull, independent of its heading at release', () =>
{
    const release = (design: ShipBlueprint, heading: number) =>
    {
        const { player, encounter, order, step } = duel(4205, SHIPS.swift, design);
        player.helm.s.heading = heading;
        order({ kind: 'chaff' });
        step(SIM_DT);
        const cloud = encounter.environment.objects.find(o => o.kind === eObjectKind.Chaff)!;
        return cloud.initial! / hullRcs(design);
    };
    const draw = release(SHIPS.burevestnik, 0);
    expect(draw).toBeGreaterThanOrEqual(0.5);
    expect(draw).toBeLessThanOrEqual(0.75);
    for (const design of Object.values(SHIPS).filter(bp => bp.ew.decoyKits > 0))
    {
        expect(release(design, Math.PI / 2)).toBeCloseTo(draw, 10);
    }
});

test('successive releases keep independent peaks and bloom times as the launcher turns', () =>
{
    const { player, encounter, order } = duel(4205, SHIPS.swift, SHIPS.burevestnik);
    const stock = player.ew.chaff;
    for (const heading of [0, Math.PI / 2, Math.PI])
    {
        player.helm.s.heading = heading;
        order({ kind: 'chaff' });
        for (let s = 0; s < 15; s++) stepEncounter(encounter, 1);
    }
    const clouds = encounter.environment.objects.filter(o => o.kind === eObjectKind.Chaff);
    expect(player.ew.chaff).toBe(stock - 3);
    expect(clouds).toHaveLength(3);
    expect(new Set(clouds.map(c => c.initial)).size).toBe(3);
    for (const [i, cloud] of clouds.entries())
    {
        expect(cloud.rcs).toBeCloseTo(cloud.initial! * chaffEnvelope(44 - i * 15), 8);
    }
});

test('the chaff hypothesis covers faded small kits and fresh large kits without identifying the launcher', () =>
{
    const kits = Object.values(SHIPS).filter(bp => bp.ew.decoyKits > 0).map(hullRcs);
    const chaff = allHypotheses().filter(h => h.label === 'Chaff');
    expect(chaff).toHaveLength(1);
    const span = chaff[0].rcs as { lo: number; hi: number };
    expect(Math.exp(span.lo)).toBeCloseTo(Math.min(...kits) * 0.5 * SENSOR_TUNING.classifier.faded, 8);
    expect(Math.exp(span.hi)).toBeCloseTo(Math.max(...kits) * 0.75, 8);
});
