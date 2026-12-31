import { massBudget, type ShipBlueprint } from '../../sim/blueprints';
import { CRUISE_DISTANCE_km, viewSpeedLimit } from '../../sim/flight/speedLimit';
import { Signature } from '../../sim/sensors/signals/Signature';
import { RadarEquation } from '../../sim/sensors/radar/RadarEquation';
import { Detection } from '../../sim/sensors/signals/Detection';
import { Waveform } from '../../sim/sensors/Waveform';
import { CmsTuning } from '../../sim/sensors/units/CmsTuning';
import { CERES } from './tuning';

/** Fleet planning estimates. The M8 helm still flies the actual journey. */
export class Passage
{
    private constructor() {}

    /** The same for a ship nobody has identified: the thrust that the CMS allows it, one g, over the same distance. */
    public static readonly Unidentified_kms = viewSpeedLimit(CmsTuning.Acceleration_kms2, CRUISE_DISTANCE_km);

    private static Acceleration(bp: ShipBlueprint): number
    {
        return bp.thruster.engine.thrust_kN / massBudget(bp).wet / 1000;
    }

    /** The cruise speed no planned passage exceeds, km/s: √(a·D) at full-load acceleration over the cruise distance. */
    public static Ceiling(bp: ShipBlueprint): number
    {
        return viewSpeedLimit(Passage.Acceleration(bp), CRUISE_DISTANCE_km);
    }

    /**
     * How far the ship's own search radar sees a hull like its own, km: the RADAR SEES ring at the
     * longest instrumented frame. A captain plots no farther than that.
     */
    public static Sight(bp: ShipBlueprint): number
    {
        const radar = bp.radar;
        const frame = Waveform.SearchFrame_s(radar.beamWidth_deg, radar.pulsesPerBeam, radar.maxRange_km);
        return Math.min(radar.maxRange_km, RadarEquation.SearchRange(radar, frame, Signature.HullRcs(bp), Detection.ReferenceSnr));
    }

    /**
     * The limit of an AI order: the highest speed from which the ship accelerates from rest and stops
     * again within its own sight, and never beyond the cruise distance, √(a·R) at full-load acceleration.
     */
    public static Speed(bp: ShipBlueprint): number
    {
        return viewSpeedLimit(Passage.Acceleration(bp), Math.min(CRUISE_DISTANCE_km, Passage.Sight(bp)));
    }

    /** Seconds of full-load burn that reach `speed` from rest. */
    public static Ramp(bp: ShipBlueprint, speed: number): number
    {
        return speed / Passage.Acceleration(bp);
    }

    public static Group(ships: readonly ShipBlueprint[]): number
    {
        return ships.length ? Math.min(...ships.map(bp => Passage.Speed(bp))) : 0;
    }

    /** Remaining ideal delta-v for the available single propellant pool, in km/s. */
    public static Budget(bp: ShipBlueprint, fuel: number): number
    {
        const mass = massBudget(bp);
        return bp.thruster.engine.exhaustVelocity_kms * Math.log1p(Math.max(0, fuel) * mass.propellant / mass.dry);
    }

    /** Starting fuel of ships which have already crossed from their home anchorage. */
    public static AfterPassage(bp: ShipBlueprint, distance: number, speed: number): number
    {
        const mass = massBudget(bp);
        const cost = Passage.Cost(bp, 1, distance, speed);
        return Math.max(0, Math.min(1,
            (mass.wet * Math.exp(-cost / bp.thruster.engine.exhaustVelocity_kms) - mass.dry) / mass.propellant));
    }

    /** Fuel fraction after matching the cruise velocity of a voyage already under way. */
    public static AfterBoost(bp: ShipBlueprint, fuel: number, speed: number): number
    {
        const mass = massBudget(bp);
        const aboard = mass.dry + mass.propellant * fuel;
        const coast = aboard * Math.exp(-speed / bp.thruster.engine.exhaustVelocity_kms);
        return Math.max(0, (coast - mass.dry) / mass.propellant);
    }

    /** Rest-to-rest planning cost at the departure mass. The installed helm owns the actual burns. */
    public static Cost(bp: ShipBlueprint, fuel: number, distance: number, speed: number): number
    {
        // A lighter ship could push harder, but the helm commands at most the full-load acceleration.
        const mass = massBudget(bp);
        const accel = Math.min(bp.thruster.engine.thrust_kN / (mass.dry + mass.propellant * fuel) / 1000, Passage.Acceleration(bp));
        return 2 * Math.min(speed, Passage.Ceiling(bp), Math.sqrt(accel * distance));
    }

    /** Infinity keeps the M8 time-optimal GO TO uninterrupted. Allow an economical return. */
    public static Dispatch(bp: ShipBlueprint, fuel: number, distance: number, normal: number, urgent: boolean): number
    {
        if (!urgent || fuel <= CERES.lowReserve) return normal;
        const remaining = Passage.Budget(bp, fuel);
        const need = Passage.Cost(bp, fuel, distance, Infinity) + 2 * normal;
        return need < CERES.reserveMargin * remaining ? Infinity : normal;
    }

    public static Seconds(distance: number, bp: ShipBlueprint, speed = Passage.Speed(bp)): number
    {
        if (distance <= 0) return 0;
        const a = Passage.Acceleration(bp);
        const peak = Math.min(Math.sqrt(a * distance), speed, Passage.Ceiling(bp));
        return Math.ceil(distance / peak + peak / a);
    }
}
