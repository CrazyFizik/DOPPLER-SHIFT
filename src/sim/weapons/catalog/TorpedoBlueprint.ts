import type families from '../../../../data/torpedoes.json';
import type { IEmission } from '../../sensors/signals/Emission';
import type { eGuidanceLaw, eGuidanceMode } from '../enums';

/** A family key survives loading and release. The fitted size selects the actual model. */
export type TorpedoType = keyof typeof families;

/** A seeker receiver's own noise: what its aperture collects against. */
export interface SeekerReceiver
{
    /** Effective receiving aperture, m². */
    readonly aperture_m2: number;
    /** System noise temperature, K. */
    readonly noiseTemperature_K: number;
    /** Total losses, dB. */
    readonly losses_dB: number;
}

/** The channels share a narrow tracking field inside a sector fixed at release. */
export interface SeekerGeometry
{
    /** Half-angle around the current look direction. */
    readonly fov_deg: number;
    /** Maximum pointing angle to either side of the release axis. */
    readonly gimbalLimit_deg: number;
    /** Catalogue value reserved for a rate-limited mount. */
    readonly trackingRate_deg_s: number;
}

/** The head measures the reflected energy from the launcher’s fire-control radar. */
export type SemiActiveSeeker = SeekerReceiver;

/** Its own radar: transmitter, dwell and receiver. */
export interface ActiveSeeker extends SeekerReceiver
{
    /** Peak power of a pulse, kW. */
    readonly peakPower_kW: number;
    /** One dwell on a target, s: the energy each look puts on it. */
    readonly dwell_s: number;
    /** Its radar channel (interference). */
    readonly channel: number;
    /** What it transmits: an ESM hears a homing round by it. */
    readonly emission: IEmission;
}

/** A passive receiver of deliberate RF emissions, with its own intercept threshold. */
export interface AntiRadiationSeeker
{
    /** Effective intercept threshold at the reference 0 dBi receive gain, dBm. */
    readonly sensitivity_dBm: number;
}

/** A plume or flare's heat. */
export interface InfraredSeeker
{
    /**
     * The farthest a full Kestrel plume is picked up, km. Flux falls as 1/R², so a source of
     * brightness b (1: Kestrel at full thrust) is picked up at range·√b.
     */
    readonly range_km: number;
}

/** Fitted guidance receivers, in priority order; an absent component supplies no mode. */
export interface SeekerComponents
{
    readonly semiActive?: SemiActiveSeeker;
    readonly active?: ActiveSeeker;
    readonly antiRadiation?: AntiRadiationSeeker;
    readonly infrared?: InfraredSeeker;
}

/** Frozen ratings of an assembled round. Mutable condition belongs to its installed components. */
export interface TorpedoBlueprint
{
    readonly id: string;
    /** Short code on the weapons panel. */
    readonly code: string;
    readonly name: string;
    /** Installed model, including one loaded position in the sailing inventory. */
    readonly fullMass_kg: number;
    readonly dryMass_kg: number;
    readonly law: eGuidanceLaw;
    /** Fitted closing speed as a fraction of initial Δv. */
    readonly approachFraction: number;
    /** Dimensionless gain for a proportional law. Pursuit computers do not use it. */
    readonly navigationConstant?: number;
    readonly seeker: SeekerComponents;
    readonly seekerGeometry: SeekerGeometry | null;
    readonly seekerMass_kg: number;
    /** The command receiver occupies the same slot as a local seeker. */
    readonly link: { readonly mass_kg: number; readonly mode: eGuidanceMode.Command } | null;
    readonly structure_kg: number;
    readonly computer_kg: number;
    readonly battery_kg: number;
    readonly tank: { readonly propellant_kg: number; readonly shell_kg: number };
    readonly motor: {
        readonly mass_kg: number;
        readonly thrustToWeight: number;
        readonly thrust_kN: number;
        readonly exhaust_kms: number;
        readonly accel_kms2: number;
        readonly deltaV_kms: number;
        /** Approach boost stops at this closing speed. Steering and a final sprint remain available. */
        readonly cruise_kms: number;
    };
    readonly warhead: {
        readonly mass_kg: number;
        readonly fragmentMass_kg: number;
        /** Full-density damage at the common reference speed. */
        readonly damage: number;
        readonly fragmentRadius_km: number;
    };
    readonly fuse: { readonly proximity_km: number; readonly closestApproach_km: number };
    /** Radar cross-section, m². */
    readonly rcs: number;
    /** Full-thrust plume infrared relative to a ship's full plume. Scale by the delivered motor fraction. */
    readonly ir: number;
}
