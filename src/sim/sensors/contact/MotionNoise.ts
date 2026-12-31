import { designAcceleration, SHIPS } from '../../blueprints';
import { eMotionNoiseModel } from '../enums';
import type { IPrecision } from '../Observation';
import type { ContactRecord } from '../picture/ContactRecord';
import { CmsTuning } from '../units/CmsTuning';
import type { SensorHistory } from './SensorHistory';

/** Single-knob (1 g) uncertainty from target manoeuvres between receiver visits. */
export class MotionNoise
{
    private static _projects?: ReadonlyMap<string, number>;

    private constructor() {}

    /**
     * Match the random age L = T(J + U) of a periodic reading without carrying a filter bank for every scan phase.
     * J counts missed visits before the last hit (geometric with chance p) and U is uniform on [0, 1).
     * Exact moments in terms of mean age a = T(1/p - 1/2):
     *   E[L^2] = 2 a^2 - T^2 / 6
     *   E[L^3] = 6 a^3 - a T^2
     *   E[L^4] = 24 a^4 - 6 a^2 T^2 + T^4 / 5.
     */
    public static Exposure(
        at: IPrecision, period: number, chance: number, distance: number, sigma: number,
        model: eMotionNoiseModel = CmsTuning.MotionModel,
    ): IPrecision
    {
        if (sigma === 0 || !(period > 0) || !(chance > 0)) return at;
        const age = period * (1 / chance - 0.5);
        const a2 = age * age;
        const t2 = period * period;
        let position: number;
        let drift: number;
        let rateExtra: number;
        if (model === eMotionNoiseModel.CwnaRevisit)
        {
            const q = sigma * sigma * period;
            position = q * age * (2 * a2 - t2 / 3);
            drift = q * (a2 - t2 / 12);
            rateExtra = q * age;
        }
        else
        {
            const s2 = sigma * sigma;
            const eL2 = Math.max(0, 2 * a2 - t2 / 6);
            const eL3 = Math.max(0, age * (6 * a2 - t2));
            const eL4 = Math.max(0, 24 * a2 * a2 - 6 * a2 * t2 + t2 * t2 / 5);
            position = 0.25 * s2 * eL4;
            drift = 0.5 * s2 * eL3;
            rateExtra = s2 * eL2;
        }
        const rate = at.Radial + rateExtra;
        const rangeExtra = Math.max(0, position - (Number.isFinite(rate) && rate > 0 ? drift * drift / rate : 0));
        return {
            ...at,
            Range: at.Range + rangeExtra,
            Radial: rate,
            Bearing: at.Bearing + position / (distance * distance),
            Projection: at.Projection && { Angle: at.Projection.Angle, Variance: at.Projection.Variance + rateExtra },
        };
    }

    /**
     * Angular acceleration scale (rad/s²) for a bare bearing without a measured distance.
     * Uses the characteristic RMS radius R_rms = field / sqrt(2) of a uniform passive field disk,
     * requiring no arbitrary burn-duration constant.
     */
    public static AngularSigma(sigma: number, field_km: number): number
    {
        return sigma > 0 && field_km > 0 ? Math.SQRT2 * sigma / field_km : 0;
    }

    /**
     * Effective combined revisit interval T_eff = 1 / Σ(P_d,i / T_i) across engaged receivers for CwnaRevisit.
     * Returns null in silence (no active sensor supports the requested axis).
     */
    public static EffectiveRevisit(holds: ReadonlyMap<unknown, SensorHistory> | undefined, rangingOnly: boolean): number | null
    {
        if (!holds) return null;
        let rate = 0;
        for (const hold of holds.values())
        {
            if (!hold.Engaged || !(hold.Period > 0) || !(hold.Share > 0)) continue;
            if (rangingOnly && !hold.Ranges) continue;
            rate += hold.Share / hold.Period;
        }
        return rate > 0 ? 1 / rate : null;
    }

    /** One standard deviation per axis, km/s². Only a confirmed project replaces the common 1 g capability. Rock, debris and decoys only drift. */
    public static Sigma(record: Pick<ContactRecord, 'designSure' | 'designGuess' | 'nContacts' | 'inert'>): number
    {
        if (record.inert) return 0;
        if (record.designSure && record.designGuess && record.nContacts === 1)
        {
            const known = MotionNoise._projects ??= new Map(Object.values(SHIPS).map(ship => [ship.name, designAcceleration(ship)]));
            const acceleration = known.get(record.designGuess);
            if (acceleration !== undefined) return acceleration / 2;
        }
        return CmsTuning.Acceleration_kms2 / 2;
    }
}
