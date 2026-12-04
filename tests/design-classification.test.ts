import { expect, test } from 'vitest';
import {
  DesignFlag, DesignHull, OperatingLicense, DesignPrefix, OperatingRange, DesignShipType, DesignSize, DEFAULT_DESIGN_TAGS,
  estimateFlag, estimateHull, estimateLicense, estimatePrefix, estimateOperatingRange,
  estimateRank, estimateShipType, estimateSize, classifyHullDesign, designPennantNumber,
} from '../src/sim/ship/designClassification';

const { BrownWater, GreenWater, BlueWater } = OperatingRange;

test('range, rank, displacement flag and ship type use the design thresholds', () => {
  expect([99, 100, 1499, 1500].map(estimateOperatingRange)).toEqual([BrownWater, GreenWater, GreenWater, BlueWater]);
  const displacement = [499, 500, 1499, 1500, 4999, 5000];
  expect(displacement.map(m => estimateRank(m))).toEqual([4, 3, 3, 2, 2, 1]);
  expect(displacement.map(m => estimateRank(m, GreenWater))).toEqual([4, 3, 3, 3, 3, 3]);
  expect(displacement.map(m => estimateRank(m, BrownWater))).toEqual([4, 4, 4, 4, 4, 4]);
  expect([499, 500, 7499, 7500, 14999, 15000, 29999, 30000].map(estimateFlag))
    .toEqual([DesignFlag.P, DesignFlag.F, DesignFlag.F, DesignFlag.D, DesignFlag.D, DesignFlag.C, DesignFlag.C, DesignFlag.R]);
  expect([499, 500, 7999, 8000].map(m => estimateShipType(m)))
    .toEqual([DesignShipType.Starfighter, DesignShipType.Starship, DesignShipType.Starship, DesignShipType.Starcruiser]);
  expect(estimateShipType(8000, GreenWater)).toBe(DesignShipType.Starship);
  expect(estimateShipType(8000, BrownWater)).toBe(DesignShipType.Starfighter);
});

test('hull rules preserve inclusive lengths, speed thresholds and first-match priority', () => {
  const cases: [number, number, number, OperatingRange, DesignHull][] = [
    [8000, 150, 0, BlueWater, DesignHull.Cruiser], [8000, 149, 0, BlueWater, DesignHull.Frigate],
    [6000, 95, 0, BlueWater, DesignHull.Destroyer], [6000, 140, 0, BlueWater, DesignHull.Destroyer],
    [6000, 141, 0, BlueWater, DesignHull.Frigate], [5999, 100, 0, BlueWater, DesignHull.Frigate],
    [3000, 75, 0, BlueWater, DesignHull.Frigate], [3000, 150, 0, BlueWater, DesignHull.Frigate],
    [3000, 75, 0, GreenWater, DesignHull.Corvette], [1000, 60, 0, GreenWater, DesignHull.Corvette],
    [1000, 100, 0, GreenWater, DesignHull.Corvette], [999, 85, 0, GreenWater, DesignHull.PatrolShip],
    [500, 45, 0, GreenWater, DesignHull.PatrolShip], [500, 45, 0, BrownWater, DesignHull.PatrolBoat],
    [200, 60, 25, BrownWater, DesignHull.MissileBoat], [200, 30, 35, BrownWater, DesignHull.MissileBoat],
    [199, 30, 35, BrownWater, DesignHull.TorpedoBoat], [100, 30, 35, BrownWater, DesignHull.TorpedoBoat],
    [100, 30, 34, BrownWater, DesignHull.PatrolBoat], [100, 45, 0, BrownWater, DesignHull.PatrolBoat],
    [70, 55, 0, BrownWater, DesignHull.PatrolCraft], [69, 55, 0, BrownWater, DesignHull.PatrolVessel],
    [1000, 151, 40, BlueWater, DesignHull.PatrolVessel],
  ];
  for (const [displacement, span_m, speedIndex, range, hull] of cases)
    expect(estimateHull(displacement, span_m, speedIndex, range), [displacement, span_m, speedIndex, range].join('/')).toBe(hull);
  expect(estimateHull(8000)).toBe(DesignHull.Cruiser);
});

test('prefixes use the declared hull, including the numeric PG fallback for capital hulls', () => {
  const cases: [number, DesignHull, DesignPrefix][] = [
    [25000, DesignHull.Cruiser, DesignPrefix.BC], [24999, DesignHull.Cruiser, DesignPrefix.CG],
    [15000, DesignHull.Cruiser, DesignPrefix.CG], [14999, DesignHull.Cruiser, DesignPrefix.CL],
    [6500, DesignHull.Cruiser, DesignPrefix.CL], [6499, DesignHull.Cruiser, DesignPrefix.PG],
    [6000, DesignHull.Destroyer, DesignPrefix.DD], [3000, DesignHull.Frigate, DesignPrefix.FF],
    [1000, DesignHull.Corvette, DesignPrefix.FS], [500, DesignHull.PatrolShip, DesignPrefix.PG],
    [30000, DesignHull.Carrier, DesignPrefix.PG], [30000, DesignHull.Battleship, DesignPrefix.PG],
    [200, DesignHull.MissileBoat, DesignPrefix.PT], [100, DesignHull.TorpedoBoat, DesignPrefix.PT],
    [100, DesignHull.PatrolBoat, DesignPrefix.PB], [0, DesignHull.PatrolCraft, DesignPrefix.PC],
    [499, DesignHull.PatrolShip, DesignPrefix.PP], [0, DesignHull.PatrolVessel, DesignPrefix.PP],
  ];
  for (const [displacement, hull, prefix] of cases) expect(estimatePrefix(displacement, hull)).toBe(prefix);
});

test('size and license follow hull type, including the Small and Private fallbacks', () => {
  expect([1249, 1250, 3499, 3500].map(m => estimateSize(m, DesignShipType.Starship)))
    .toEqual([DesignSize.Small, DesignSize.Medium, DesignSize.Medium, DesignSize.Large]);
  expect([7499, 7500, 24999, 25000].map(m => estimateSize(m, DesignShipType.Starcruiser)))
    .toEqual([DesignSize.Small, DesignSize.Light, DesignSize.Light, DesignSize.Heavy]);
  expect(estimateSize(30000, DesignShipType.Starfighter)).toBe(DesignSize.Small);
  expect(estimateLicense(DesignHull.Cruiser)).toBe(OperatingLicense.Royal);
  for (const hull of [DesignHull.Destroyer, DesignHull.Frigate, DesignHull.Corvette, DesignHull.MissileBoat, DesignHull.TorpedoBoat])
    expect(estimateLicense(hull)).toBe(OperatingLicense.Military);
  for (const hull of [DesignHull.PatrolShip, DesignHull.PatrolBoat, DesignHull.Carrier, DesignHull.Battleship])
    expect(estimateLicense(hull)).toBe(OperatingLicense.Private);
});

const ship = { displacement: 8000, powerRating: 100, planDimensions_m: [150, 80], antennaArray: [10, 10], antennaChannels: 2, techLevel: 2, level: 1 } as const;

test('a design assessment recomputes the range, rank and flag and respects assigned tags unless forced', () => {
  const forced = classifyHullDesign(ship, DEFAULT_DESIGN_TAGS, true);
  expect(forced).toEqual({
    span_m: 150, speedIndex: 25, rangeIndex: 1600, range: BlueWater, rank: 1, flag: DesignFlag.D, shipType: DesignShipType.Starcruiser,
    hull: DesignHull.Cruiser, sizeType: DesignSize.Light, prefix: DesignPrefix.CL, license: OperatingLicense.Royal, modelDesignation: 'CL-21',
  });
  expect(classifyHullDesign(ship)).toEqual({
    ...forced, ...DEFAULT_DESIGN_TAGS, modelDesignation: 'PB-21',
  });
  expect(classifyHullDesign(ship, {
    shipType: DesignShipType.None, hull: DesignHull.Unknown, sizeType: DesignSize.None, prefix: DesignPrefix.IX, license: OperatingLicense.Private,
  })).toEqual(forced);
  expect(designPennantNumber(forced.flag, 2)).toBe('D12');
});

test('speed index ties round to even and use single-precision inputs', () => {
  expect(classifyHullDesign({ ...ship, displacement: 1024, powerRating: 11.875 }).speedIndex).toBe(25);
  expect(classifyHullDesign({ ...ship, displacement: 1024, powerRating: 13.125 }).speedIndex).toBe(25);
  expect(estimateRank(5000 - 0.00001)).toBe(1);
});
