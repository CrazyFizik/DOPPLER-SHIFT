// Electronic warfare suites as built. A ship blueprint names its suite; the ship
// installs an EW unit from it (ship/units.ts): the noise jammer and the DRFM.
// Plain data, one entry per suite. How a jammer's noise and a DRFM's ghosts behave stays in the
// sensor tuning (jamming, drfm).

import ew from '../../../../data/ew.json';
import { checkShape, withIds } from '../../data';
import { Emission, type IEmission } from '../signals/Emission';
import type { INoiseJammer } from '../radar/RadarEquation';
import { TransmitterPower } from '../TransmitterPower';

export interface IEwBlueprint
{
    id: string;
    description: string;
    /** Name on the damage board. */
    name: string;
    /** Installed mass, t (carved out of the blueprint's sensors mass). */
    mass_t: number;
    /**
     * The noise jammer (RadarEquation.JamToNoise): transmitter power, kW, antenna gain toward the
     * victim, dBi, and the band it spreads its noise over, MHz. Power 0: no jammer.
     */
    jammer: INoiseJammer;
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
    /** What the noise jammer transmits: its band and, derived on load, the power it draws; no pulses. */
    emission: IEmission;
}

/** The sets as built: data/ew.json, one entry per set; its key is its id (edit there). */
checkShape('ew.json', ew, ew.corvette);
export const EwBlueprints: Readonly<Record<keyof typeof ew, IEwBlueprint>> = Object.fromEntries(Object.entries(withIds(ew))
    .map(([id, suite]) => [id, { ...suite, emission: Emission.Check('ew.json', `${id}.emission`, { ...suite.emission,
    // A noise jammer transmits continuously: its average output is its power.
        draw_MW: TransmitterPower.Draw_MW(suite.jammer.power_kW, suite.transmitterEfficiency, suite.hotel_kW) }) }])) as Record<keyof typeof ew, IEwBlueprint>;
