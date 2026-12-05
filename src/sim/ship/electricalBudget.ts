import type { ShipBlueprint } from '../blueprints';
import { SENSOR_TUNING } from '../sensors/tuning';

/** Fitted loads at their operating-average ratings; this is a design budget, not a power allocator. */
export interface ElectricalBudget {
  available_MW: number;
  hotel_MW: number;
  radar_MW: number;
  fireControl_MW: number;
  jammer_MW: number;
  iff_MW: number;
  transponder_MW: number;
  burstReserve_MW: number;
  maximum_MW: number;
  spare_MW: number;
}

/** Emitters operating during this sample. Omitted channels are off; the hotel load remains. */
export interface EmitterActivity {
  radar?: boolean;
  fireControl?: boolean;
  jammer?: boolean;
  iff?: boolean;
  transponder?: boolean;
}

/**
 * Maximum simultaneous demand includes search, fire control, jamming and both identification
 * bursts. The largest navy's IFF draw reserves capacity for any operator of the design.
 */
export function electricalBudget(bp: ShipBlueprint): ElectricalBudget {
  const available_MW = bp.powerPlant.electric_MW;
  const hotel_MW = SENSOR_TUNING.ir.hotelShare * available_MW;
  const radar_MW = bp.radar.emission.draw_MW;
  const fireControl_MW = bp.radar.fireControl.emission.draw_MW;
  const jammer_MW = bp.ew.jammer.power_kW > 0 ? bp.ew.emission.draw_MW : 0;
  const iff_MW = Math.max(...Object.values(SENSOR_TUNING.iff.interrogator).map((emission) => emission.draw_MW));
  const transponder_MW = SENSOR_TUNING.iff.transponder.draw_MW;
  const burstReserve_MW = iff_MW + transponder_MW;
  const maximum_MW = hotel_MW + radar_MW + fireControl_MW + jammer_MW + burstReserve_MW;
  return { available_MW, hotel_MW, radar_MW, fireControl_MW, jammer_MW, iff_MW, transponder_MW,
    burstReserve_MW, maximum_MW, spare_MW: available_MW - maximum_MW };
}

/**
 * Relative IR intensity for the active electrical loads. The calibrated coefficient includes
 * the effective thermal and receiver-band response; it is not a conversion from jet MW to IR MW.
 * The caller handles wrecks and unavailable units before selecting the active channels.
 */
export function radiatorIntensity(bp: ShipBlueprint, active: EmitterActivity = {}): number {
  const load = electricalBudget(bp);
  const draw = load.hotel_MW + (active.radar ? load.radar_MW : 0)
    + (active.fireControl ? load.fireControl_MW : 0) + (active.jammer ? load.jammer_MW : 0)
    + (active.iff ? load.iff_MW : 0) + (active.transponder ? load.transponder_MW : 0);
  return draw * SENSOR_TUNING.ir.radiator_perMW;
}

/** Coasting IR envelope, from hotel-only operation to every fitted emitter and both IFF bursts. */
export function radiatorIntensityRange(bp: ShipBlueprint): readonly [number, number] {
  const load = electricalBudget(bp);
  const scale = SENSOR_TUNING.ir.radiator_perMW;
  return [load.hotel_MW * scale, load.maximum_MW * scale];
}
