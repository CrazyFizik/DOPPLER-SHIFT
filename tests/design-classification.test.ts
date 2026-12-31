import { expect, test } from 'vitest';
import { DEFAULT_DESIGN_TAGS, estimateFlag, estimateHull, estimateLicense, estimatePrefix, estimateOperatingRange, estimateRank, estimateShipType, estimateSize, classifyHullDesign, designPennantNumber } from '../src/sim/ship/designClassification';
import { eDesignFlag, eDesignHull, eOperatingLicense, eDesignPrefix, eOperatingRange, eDesignShipType, eDesignSize } from '../src/sim/ship/designEnums';

const { BrownWater, GreenWater, BlueWater } = eOperatingRange;

test('range, rank, displacement flag and ship type use the design thresholds', () => {
  expect([99, 100, 1499, 1500].map(estimateOperatingRange)).toEqual([BrownWater, GreenWater, GreenWater, BlueWater]);
  const displacement = [499, 500, 1499, 1500, 4999, 5000];
  expect(displacement.map(m => estimateRank(m))).toEqual([4, 3, 3, 2, 2, 1]);
  expect(displacement.map(m => estimateRank(m, GreenWater))).toEqual([4, 3, 3, 3, 3, 3]);
  expect(displacement.map(m => estimateRank(m, BrownWater))).toEqual([4, 4, 4, 4, 4, 4]);
  expect([499, 500, 7499, 7500, 14999, 15000, 29999, 30000].map(estimateFlag))
    .toEqual([eDesignFlag.P, eDesignFlag.F, eDesignFlag.F, eDesignFlag.D, eDesignFlag.D, eDesignFlag.C, eDesignFlag.C, eDesignFlag.R]);
  expect([499, 500, 7999, 8000].map(m => estimateShipType(m)))
    .toEqual([eDesignShipType.Starfighter, eDesignShipType.Starship, eDesignShipType.Starship, eDesignShipType.Starcruiser]);
  expect(estimateShipType(8000, GreenWater)).toBe(eDesignShipType.Starship);
  expect(estimateShipType(8000, BrownWater)).toBe(eDesignShipType.Starfighter);
});

test('hull rules preserve inclusive lengths, speed thresholds and first-match priority', () => {
  const cases: [number, number, number, eOperatingRange, eDesignHull][] = [
    [8000, 150, 0, BlueWater, eDesignHull.Cruiser], [8000, 149, 0, BlueWater, eDesignHull.Frigate],
    [6000, 95, 0, BlueWater, eDesignHull.Destroyer], [6000, 140, 0, BlueWater, eDesignHull.Destroyer],
    [6000, 141, 0, BlueWater, eDesignHull.Frigate], [5999, 100, 0, BlueWater, eDesignHull.Frigate],
    [3000, 75, 0, BlueWater, eDesignHull.Frigate], [3000, 150, 0, BlueWater, eDesignHull.Frigate],
    [3000, 75, 0, GreenWater, eDesignHull.Corvette], [1000, 60, 0, GreenWater, eDesignHull.Corvette],
    [1000, 100, 0, GreenWater, eDesignHull.Corvette], [999, 85, 0, GreenWater, eDesignHull.PatrolShip],
    [500, 45, 0, GreenWater, eDesignHull.PatrolShip], [500, 45, 0, BrownWater, eDesignHull.PatrolBoat],
    [200, 60, 25, BrownWater, eDesignHull.MissileBoat], [200, 30, 35, BrownWater, eDesignHull.MissileBoat],
    [199, 30, 35, BrownWater, eDesignHull.TorpedoBoat], [100, 30, 35, BrownWater, eDesignHull.TorpedoBoat],
    [100, 30, 34, BrownWater, eDesignHull.PatrolBoat], [100, 45, 0, BrownWater, eDesignHull.PatrolBoat],
    [70, 55, 0, BrownWater, eDesignHull.PatrolCraft], [69, 55, 0, BrownWater, eDesignHull.PatrolVessel],
    [1000, 151, 40, BlueWater, eDesignHull.PatrolVessel],
  ];
  for (const [displacement, span_m, speedIndex, range, hull] of cases)
    expect(estimateHull(displacement, span_m, speedIndex, range), [displacement, span_m, speedIndex, range].join('/')).toBe(hull);
  expect(estimateHull(8000)).toBe(eDesignHull.Cruiser);
});

test('prefixes use the declared hull, including the numeric PG fallback for capital hulls', () => {
  const cases: [number, eDesignHull, eDesignPrefix][] = [
    [25000, eDesignHull.Cruiser, eDesignPrefix.BC], [24999, eDesignHull.Cruiser, eDesignPrefix.CG],
    [15000, eDesignHull.Cruiser, eDesignPrefix.CG], [14999, eDesignHull.Cruiser, eDesignPrefix.CL],
    [6500, eDesignHull.Cruiser, eDesignPrefix.CL], [6499, eDesignHull.Cruiser, eDesignPrefix.PG],
    [6000, eDesignHull.Destroyer, eDesignPrefix.DD], [3000, eDesignHull.Frigate, eDesignPrefix.FF],
    [1000, eDesignHull.Corvette, eDesignPrefix.FS], [500, eDesignHull.PatrolShip, eDesignPrefix.PG],
    [30000, eDesignHull.Carrier, eDesignPrefix.PG], [30000, eDesignHull.Battleship, eDesignPrefix.PG],
    [200, eDesignHull.MissileBoat, eDesignPrefix.PT], [100, eDesignHull.TorpedoBoat, eDesignPrefix.PT],
    [100, eDesignHull.PatrolBoat, eDesignPrefix.PB], [0, eDesignHull.PatrolCraft, eDesignPrefix.PC],
    [499, eDesignHull.PatrolShip, eDesignPrefix.PP], [0, eDesignHull.PatrolVessel, eDesignPrefix.PP],
  ];
  for (const [displacement, hull, prefix] of cases) expect(estimatePrefix(displacement, hull)).toBe(prefix);
});

test('size and license follow hull type, including the Small and Private fallbacks', () => {
  expect([1249, 1250, 3499, 3500].map(m => estimateSize(m, eDesignShipType.Starship)))
    .toEqual([eDesignSize.Small, eDesignSize.Medium, eDesignSize.Medium, eDesignSize.Large]);
  expect([7499, 7500, 24999, 25000].map(m => estimateSize(m, eDesignShipType.Starcruiser)))
    .toEqual([eDesignSize.Small, eDesignSize.Light, eDesignSize.Light, eDesignSize.Heavy]);
  expect(estimateSize(30000, eDesignShipType.Starfighter)).toBe(eDesignSize.Small);
  expect(estimateLicense(eDesignHull.Cruiser)).toBe(eOperatingLicense.Authority);
  for (const hull of [eDesignHull.Destroyer, eDesignHull.Frigate, eDesignHull.Corvette, eDesignHull.MissileBoat, eDesignHull.TorpedoBoat])
    expect(estimateLicense(hull)).toBe(eOperatingLicense.Military);
  for (const hull of [eDesignHull.PatrolShip, eDesignHull.PatrolBoat, eDesignHull.Carrier, eDesignHull.Battleship])
    expect(estimateLicense(hull)).toBe(eOperatingLicense.Private);
});

const ship = { displacement: 8000, powerRating: 100, planDimensions_m: [150, 80], antennaArray: [10, 10], antennaChannels: 2, techLevel: 2, level: 1 } as const;

test('a design assessment recomputes the range, rank and flag and respects assigned tags unless forced', () => {
  const forced = classifyHullDesign(ship, DEFAULT_DESIGN_TAGS, true);
  expect(forced).toEqual({
    span_m: 150, speedIndex: 25, rangeIndex: 1600, range: BlueWater, rank: 1, flag: eDesignFlag.D, shipType: eDesignShipType.Starcruiser,
    hull: eDesignHull.Cruiser, sizeType: eDesignSize.Light, prefix: eDesignPrefix.CL, license: eOperatingLicense.Authority, modelDesignation: 'CL-21',
  });
  expect(classifyHullDesign(ship)).toEqual({
    ...forced, ...DEFAULT_DESIGN_TAGS, modelDesignation: 'PB-21',
  });
  expect(classifyHullDesign(ship, {
    shipType: eDesignShipType.None, hull: eDesignHull.Unknown, sizeType: eDesignSize.None, prefix: eDesignPrefix.IX, license: eOperatingLicense.Private,
  })).toEqual(forced);
  expect(designPennantNumber(forced.flag, 2)).toBe('D12');
});

test('speed index ties round to even and use single-precision inputs', () => {
  expect(classifyHullDesign({ ...ship, displacement: 1024, powerRating: 11.875 }).speedIndex).toBe(25);
  expect(classifyHullDesign({ ...ship, displacement: 1024, powerRating: 13.125 }).speedIndex).toBe(25);
  expect(estimateRank(5000 - 0.00001)).toBe(1);
});
