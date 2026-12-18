import { describe, expect, it } from 'vitest';
import { eBaseKind } from '../src/game/enums';
import { generateSectorMap, readSectorTemplate, SECTOR_TEMPLATE, segmentDistance, validateSectorMap } from '../src/game/sectorMap';
import { eSide } from '../src/sim/ship/enums';

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('sector chart', () => {
  it('is valid and drawn at random for every seed, never the fixed layout', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const map = generateSectorMap(seed);
      expect(validateSectorMap(map), `seed ${seed}`).toEqual([]);
      expect(map.fallback, `seed ${seed}`).toBe(false);
    }
  });

  it('is the same for the same seed and differs between seeds', () => {
    const a = generateSectorMap(7);
    expect(generateSectorMap(7)).toEqual(a);
    expect(generateSectorMap(8).bases.map(b => b.pos)).not.toEqual(a.bases.map(b => b.pos));
  });

  it('puts every Royal base beyond the search radar of New Khiva and the ports on the flanks', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const map = generateSectorMap(seed);
      expect(map.bases[0]).toMatchObject({ name: 'New Khiva', side: eSide.Blue, pos: { x: 0, y: 0 } });
      for (const base of map.bases.slice(1)) {
        const spec = SECTOR_TEMPLATE.kinds[base.kind];
        expect(base.side).toBe(spec.side);
        const r = dist(base.pos, map.bases[0].pos);
        expect(r).toBeGreaterThanOrEqual(spec.range_km[0] - 1e-6);
        expect(r).toBeLessThanOrEqual(spec.range_km[1] + 1e-6);
        if (base.side === eSide.Red) expect(r).toBeGreaterThan(60_000);
        const off = Math.abs(Math.atan2(Math.sin(Math.atan2(base.pos.y, base.pos.x) - map.axis), Math.cos(Math.atan2(base.pos.y, base.pos.x) - map.axis))) * 180 / Math.PI;
        expect(off).toBeGreaterThanOrEqual(spec.offAxis_deg[0] - 1e-6);
        expect(off).toBeLessThanOrEqual(spec.offAxis_deg[1] + 1e-6);
      }
      expect(map.bases.filter(b => b.kind === eBaseKind.FleetBase)).toHaveLength(1);
    }
  });

  it('garrisons Royal bases with Swift squadrons, a Raven and the far frigate', () => {
    const map = generateSectorMap(3);
    for (const base of map.bases) {
      if (base.side !== eSide.Red) expect(base.garrison).toEqual([]);
      for (const group of base.garrison) expect(group.length).toBeGreaterThanOrEqual(1);
    }
    const fleet = map.bases.find(b => b.kind === eBaseKind.FleetBase)!;
    expect(fleet.garrison[0]).toEqual(['frigate']);
    const outpost = map.bases.find(b => b.kind === eBaseKind.Outpost)!;
    const squadron = Array(4).fill('patrolBoat');
    expect(outpost.garrison).toEqual([squadron]);
    expect(fleet.garrison[1]).toEqual(['patrolShip', ...squadron]);
  });

  it('keeps every trade lane clear of New Khiva and joins the trading bases', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const map = generateSectorMap(seed);
      expect(map.lanes.length).toBeGreaterThan(0);
      for (const lane of map.lanes) {
        const a = map.bases[lane.from];
        const b = map.bases[lane.to];
        expect(segmentDistance(map.bases[0].pos, a.pos, b.pos)).toBeGreaterThanOrEqual(SECTOR_TEMPLATE.laneClear_km);
        expect(a.kind).not.toBe(eBaseKind.Outpost);
        expect(b.kind).not.toBe(eBaseKind.Outpost);
      }
      for (const port of map.bases.filter(b => b.kind === eBaseKind.Port)) {
        expect(map.lanes.some(l => l.from === port.id || l.to === port.id), `seed ${seed} ${port.name}`).toBe(true);
      }
    }
  });

  it('falls back to a valid fixed layout when no draw is allowed', () => {
    // No random attempts: the fixed layout, rotated to each seed's axis.
    const fixed = { ...SECTOR_TEMPLATE, retries: 0 };
    for (let seed = 0; seed < 24; seed++) {
      const map = generateSectorMap(seed, fixed);
      expect(map.fallback).toBe(true);
      expect(validateSectorMap(map), `seed ${seed}`).toEqual([]);
    }
  });

  it('rejects a misspelt template', () => {
    expect(() => readSectorTemplate({ ...rawTemplate(), radius: 1 })).toThrow(/unknown field/);
    const bad = rawTemplate();
    (bad.kinds as Record<string, Record<string, unknown>>).outpost.garrison = [['dreadnought']];
    expect(() => readSectorTemplate(bad)).toThrow(/outpost\.garrison\[0\]\[0\]/);
  });
});

function rawTemplate(): Record<string, unknown> {
  return JSON.parse(JSON.stringify({
    radius_km: SECTOR_TEMPLATE.radius_km, spacing_km: SECTOR_TEMPLATE.spacing_km, laneClear_km: SECTOR_TEMPLATE.laneClear_km,
    laneMax_km: SECTOR_TEMPLATE.laneMax_km, retries: SECTOR_TEMPLATE.retries, home: SECTOR_TEMPLATE.home,
    kinds: SECTOR_TEMPLATE.kinds, names: SECTOR_TEMPLATE.names,
  }));
}
