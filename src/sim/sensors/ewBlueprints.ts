// Electronic warfare suites as built. A ship blueprint names its suite; the ship
// installs an EW unit from it (ship/units.ts): the noise jammer, the DRFM and the decoy dispensers.
// Plain data, one entry per suite. How a jammer's noise and a DRFM's ghosts behave stays in the
// sensor tuning (jamming, drfm, chaff, flare); a suite says how much of each a ship carries.

import ew from '../../../data/ew.json';
import { checkShape, withIds } from '../data';
import { checkEmission, type Emission } from './emission';
import type { NoiseJammer } from './radarEquation';
import { TransmitterPower } from './TransmitterPower';

export interface EwBlueprint {
  id: string;
  description: string;
  /** Name on the damage board. */
  name: string;
  /** Installed mass, t (carved out of the blueprint's sensors mass). */
  mass_t: number;
  /**
   * The noise jammer (radarEquation.jamToNoise): transmitter power, kW, antenna gain toward the
   * victim, dBi, and the band it spreads its noise over, MHz. Power 0: no jammer.
   */
  jammer: NoiseJammer;
  /** The jammer transmitter's efficiency; its continuous output over it is the draw (TransmitterPower.Draw_MW). */
  transmitterEfficiency: number;
  /** DRFM, receiver, processor and cooling load while jamming, kW. */
  hotel_kW: number;
  /** DRFM false targets per activation (0: no DRFM). */
  drfmGhosts: number;
  /** How long the false targets are transmitted, s. */
  drfmActive_s: number;
  /** Reload after an activation ends, s. */
  drfmReload_s: number;
  /** Paired chaff and flare kits in the dispensers. */
  decoyKits: number;
  /** What the noise jammer transmits: its band and, derived on load, the power it draws; no pulses. */
  emission: Emission;
}

/** The sets as built: data/ew.json, one entry per set; its key is its id (edit there). */
checkShape('ew.json', ew, ew.corvette);
export const EW_SUITES: Readonly<Record<keyof typeof ew, EwBlueprint>> = Object.fromEntries(Object.entries(withIds(ew))
  .map(([id, suite]) => [id, { ...suite, emission: checkEmission('ew.json', `${id}.emission`, { ...suite.emission,
    // A noise jammer transmits continuously: its average output is its power.
    draw_MW: TransmitterPower.Draw_MW(suite.jammer.power_kW, suite.transmitterEfficiency, suite.hotel_kW) }) }])) as Record<keyof typeof ew, EwBlueprint>;
