import { describe, expect, it } from 'vitest';
import { blueprintSummary, massBudget, readShipBlueprints, SHIPS } from '../src/sim/blueprints';
import raw from '../data/ships.json';
import { eFleetClass, eService } from '../src/sim/ship/enums';
import { classifyPatrolHull } from '../src/sim/ship/fleetClassification';

describe('opening fleet roles', () => {
  it.each([
    ['swift', eFleetClass.Boat, eService.Formation],
    ['pike', eFleetClass.PatrolShip, eService.Formation],
    ['burevestnik', eFleetClass.Corvette, eService.Independent],
    ['sentinel', eFleetClass.Frigate, eService.Independent],
  ] as const)('%s fits its actual full-load class and service', (id, fleetClass, service) => {
    const bp = SHIPS[id];
    expect(bp.service).toBe(service);
    expect(bp.fleetClass).toBe(fleetClass);
    expect(classifyPatrolHull(massBudget(bp).wet, bp.service)).toBe(fleetClass);
    const deltaV = blueprintSummary(bp).deltaV_kms;
    if (service === eService.Formation) {
      expect(deltaV).toBeGreaterThanOrEqual(10);
      expect(deltaV).toBeLessThanOrEqual(100);
    } else expect(deltaV).toBeGreaterThanOrEqual(200);
  });

  it('keeps the boat strictly below 500 tonnes and exposes unsupported gaps', () => {
    expect(classifyPatrolHull(499, eService.Formation)).toBe(eFleetClass.Boat);
    expect(classifyPatrolHull(500, eService.Formation)).toBe(eFleetClass.PatrolShip);
    expect(classifyPatrolHull(500, eService.Independent)).toBe(eFleetClass.Corvette);
    expect(classifyPatrolHull(1750, eService.Independent)).toBeUndefined();
    expect(classifyPatrolHull(0, eService.Formation)).toBeUndefined();
    expect(classifyPatrolHull(Infinity, eService.Independent)).toBeUndefined();
  });

  it('rejects a contradictory fleet service at the JSON boundary', () => {
    const invalid = structuredClone(raw.ships);
    invalid.burevestnik.service = eService.Formation;
    expect(() => readShipBlueprints(invalid)).toThrow(/service/);
  });
});
