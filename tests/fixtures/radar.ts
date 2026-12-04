// A fast, sharp reference radar for tests of sensor, fire-control and identity mechanics. Those
// tests check what the model does, not how fast the game's sets do it, so balance changes in
// src/sim/sensors/radarBlueprints.ts do not break them. Pace tests use the game's own sets.
import { KESTREL_BLUEPRINT, type ShipBlueprint } from '../../src/sim/blueprints';
import { RADARS, type RadarBlueprint } from '../../src/sim/sensors/radarBlueprints';

export const REFERENCE_RADAR: RadarBlueprint = {
  // Keep the fitted catalogue model (and its incidental spectrum); only its test calibration changes.
  ...RADARS.corvette, sensitivity: 1, minRange_km: 0, minUpdate_s: 1,
  accuracy_km: 0.2, bearingAccuracy_deg: 0.02, refinement: 0.1, lockInterval_s: 2, lockGain: 20,
};

/** The Kestrel hull with the reference radar. */
export const REFERENCE_BLUEPRINT: ShipBlueprint = { ...KESTREL_BLUEPRINT, id: 'reference', radar: REFERENCE_RADAR };
