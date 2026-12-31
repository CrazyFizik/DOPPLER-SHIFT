// A fast, sharp reference radar for tests of sensor, fire-control and identity mechanics. Those
// tests check what the model does, not how fast the game's sets do it, so balance changes in
// data/radars.json do not break them. Pace tests use the game's own sets.
import { KESTREL_BLUEPRINT, type ShipBlueprint } from '../../src/sim/blueprints';
import type { IRadarBlueprint } from '../../src/sim/sensors/catalog/RadarBlueprints';
import { RadarEquation } from '../../src/sim/sensors/radar/RadarEquation';
import { Detection } from '../../src/sim/sensors/signals/Detection';
import { Signature } from '../../src/sim/sensors/signals/Signature';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import type { SpaceShip } from '../../src/sim/ship/spaceShip';

/** The reference set sees Kestrel in profile half the time at this range on a full frame. */
export const REFERENCE_RANGE_km = 30_000;

/** Kestrel's search radar's transmitter scaled up until it reaches REFERENCE_RANGE_km (R⁴ ∝ P). */
const corvetteReach = RadarEquation.SearchRange(KESTREL_BLUEPRINT.radar, SensorTuning.radar.scan_s, Signature.HullRcs(KESTREL_BLUEPRINT), Detection.ReferenceSnr);

/** The reference set's own carrier, aperture and two-pulse X-band burst (keeps ~80 s full frame / <1 s at 500 km). */
const REFERENCE_BAND_GHz = 9.4;
const REFERENCE_ARRAY_m = 0.45;

export const REFERENCE_RADAR: IRadarBlueprint = {
  // Keep the fitted catalogue model (and its incidental spectrum); only its test calibration changes.
  ...KESTREL_BLUEPRINT.radar, emission: { ...KESTREL_BLUEPRINT.radar.emission, band_GHz: REFERENCE_BAND_GHz },
  arrayWidth_m: REFERENCE_ARRAY_m,
  beamWidth_deg: RadarEquation.BeamWidth_deg(REFERENCE_ARRAY_m, REFERENCE_BAND_GHz), pulsesPerBeam: 2,
  mtiNotchShare: 0.4,
  averagePower_kW: KESTREL_BLUEPRINT.radar.averagePower_kW * (REFERENCE_RANGE_km / corvetteReach) ** 4,
  minRange_km: 0, accuracy_km: 0.2, bearingAccuracy_deg: 0.02, refinement: 0.1,
  fireControl: { ...KESTREL_BLUEPRINT.radar.fireControl, lockInterval_s: 2 },
};

/**
 * Give a ship's own search set the reference carrier, beam and boresight, at its own power and frame
 * energy: for scenes that need a sharp mark within a minute or two and test what follows from it.
 */
export function sharpen(ship: SpaceShip): void {
  const { radar } = ship.sensors;
  radar.spec = { ...radar.spec, arrayWidth_m: REFERENCE_RADAR.arrayWidth_m, pulsesPerBeam: 2, beamWidth_deg: REFERENCE_RADAR.beamWidth_deg,
    mtiNotchShare: REFERENCE_RADAR.mtiNotchShare, bearingAccuracy_deg: 0.1, emission: { ...radar.spec.emission, band_GHz: REFERENCE_BAND_GHz } };
}

/** The Kestrel hull with the reference radar. */
export const REFERENCE_BLUEPRINT: ShipBlueprint = { ...KESTREL_BLUEPRINT, id: 'reference', radar: REFERENCE_RADAR };
