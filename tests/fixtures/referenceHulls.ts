import { KESTREL_BLUEPRINT, type ShipBlueprint } from '../../src/sim/blueprints';
import { engineModel } from '../../src/sim/ship/equipment';
import { RadarBlueprints } from '../../src/sim/sensors/catalog/RadarBlueprints';
import { EwBlueprints } from '../../src/sim/sensors/catalog/EwBlueprints';
import { PDS_SETS } from '../../src/sim/weapons/catalog/pdsBlueprints';

/** Historical 515 t dry, 35 km/s hydrogen fit for guidance and radar-pace regressions; not a commissioned design. */
export const HYDROGEN_REFERENCE_BLUEPRINT: ShipBlueprint = {
  ...KESTREL_BLUEPRINT,
  id: 'hydrogen-reference', name: 'Hydrogen reference hull', role: 'Historical regression fixture', layout: 'corvette',
  thruster: {
    engine: { ...engineModel('openGas5000', 'hydrogen reference'), mass_t: 200, thrust_kN: 3500, exhaustVelocity_kms: 35 },
    tanks_t: 103,
    rcs: { mass_t: 5, angularAccel_degs2: 1, maxTurnRate_degs: 6, translationThrust_kN: 450, exhaustVelocity_kms: 3 },
  },
  powerPlant: { mass_t: 25, electric_MW: 10 },
  propellant: { kind: 'Liquid hydrogen', capacity_t: 1030 },
  massGeometry: { dryLength_m: 160, tankLength_m: 130, tankRadius_m: 6 },
  structure: { bow_t: 34, mid_t: 44, stern_t: 34 },
  payload: { crew: 6, habitat_t: 20, command_t: 5, sensors_t: 15, weapons_t: 30, cargo_t: 0 },
  radar: RadarBlueprints.Fit(RadarBlueprints.Search.nsr400L, RadarBlueprints.FireControl.fcr200Ku), ew: EwBlueprints.patrol, pds: PDS_SETS.corvette,
  loadout: { sarh: 10, arm: 3 }, tubes: 2,
};

/** A fitted fusion engine exercises thermal source classification without adding a fleet project. */
export const FUSION_REFERENCE_BLUEPRINT: ShipBlueprint = {
  ...KESTREL_BLUEPRINT,
  id: 'fusion-reference', name: 'Fusion reference hull', role: 'Thermal source regression fixture',
  thruster: { ...KESTREL_BLUEPRINT.thruster, engine: engineModel('zPinch36000', 'fusion reference') },
};
