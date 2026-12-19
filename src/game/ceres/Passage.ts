import { massBudget, type ShipBlueprint } from '../../sim/blueprints';
import { solarEscapeExcess } from '../../sim/flight/speedLimit';
import { CERES } from './tuning';

/** Every route order in the sector is capped at the level's escape ceiling (speedLimit.ts). */
const CEILING = solarEscapeExcess(CERES.sunMu, CERES.semiMajorAxis, CERES.eccentricity);

/** Fleet planning estimates. The M8 helm still flies the actual journey. */
export class Passage
{
    private constructor() {}

    private static Acceleration(bp: ShipBlueprint): number
    {
        return bp.thruster.engine.thrust_kN / massBudget(bp).wet / 1000;
    }

    /** The level's speed ceiling in km/s. No planned passage may exceed it. */
    public static get Ceiling(): number { return CEILING; }

    /** Rated full-load acceleration in km/s², applied for e times the reference interval, within the ceiling. */
    public static Speed(bp: ShipBlueprint): number
    {
        return Math.min(CEILING, Passage.Acceleration(bp) * Math.E * CERES.burnScale_s);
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
        const mass = massBudget(bp);
        const accel = bp.thruster.engine.thrust_kN / (mass.dry + mass.propellant * fuel) / 1000;
        return 2 * Math.min(speed, CEILING, Math.sqrt(accel * distance));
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
        const peak = Math.min(Math.sqrt(a * distance), speed, CEILING);
        return Math.ceil(distance / peak + peak / a);
    }
}
