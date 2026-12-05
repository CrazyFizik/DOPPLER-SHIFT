// A fast, sharp reference radar for tests of sensor, fire-control and identity mechanics. Those
// tests check what the model does, not how fast the game's sets do it, so balance changes in
// data/radars.json do not break them. Pace tests use the game's own sets.
import { KESTREL_BLUEPRINT, type ShipBlueprint } from '../../src/sim/blueprints';
import { type RadarBlueprint } from '../../src/sim/sensors/radarBlueprints';
import { searchRange } from '../../src/sim/sensors/radarEquation';
import { SNR_REF } from '../../src/sim/sensors/signature';
import { hullRcs } from '../../src/sim/sensors/classifier';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';

/** The reference set sees Kestrel in profile half the time at this range on a full frame. */
export const REFERENCE_RANGE_km = 30_000;

/** Kestrel's search radar's transmitter scaled up until it reaches REFERENCE_RANGE_km (R⁴ ∝ P). */
const corvetteReach = searchRange(KESTREL_BLUEPRINT.radar, SENSOR_TUNING.radar.scan_s, hullRcs(KESTREL_BLUEPRINT), SNR_REF);

export const REFERENCE_RADAR: RadarBlueprint = {
  // Keep the fitted catalogue model (and its incidental spectrum); only its test calibration changes.
  ...KESTREL_BLUEPRINT.radar, averagePower_kW: KESTREL_BLUEPRINT.radar.averagePower_kW * (REFERENCE_RANGE_km / corvetteReach) ** 4,
  minRange_km: 0, minUpdate_s: 1, accuracy_km: 0.2, bearingAccuracy_deg: 0.02, refinement: 0.1,
  fireControl: { ...KESTREL_BLUEPRINT.radar.fireControl, lockInterval_s: 2 },
};

/** The Kestrel hull with the reference radar. */
export const REFERENCE_BLUEPRINT: ShipBlueprint = { ...KESTREL_BLUEPRINT, id: 'reference', radar: REFERENCE_RADAR };
