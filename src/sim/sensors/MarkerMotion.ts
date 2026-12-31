import { length, sub, type Vec2 } from '../vec';
import { SensorTuning } from './SensorTuning';
import { Signature, type IDrfmGhost, type ISignature } from './signals/Signature';

/** The same transmitted delay and velocity for search, fire control and seekers. */
export class MarkerMotion
{
    private constructor()
    {
    }

    /**
     * Effective repeater cross-section, m². A healthy repeater matches the ship's broadside return
     * unless close-range radar illumination exceeds its saturated EIRP (physical burn-through).
     */
    public static Power(source: ISignature, range_km?: number, radarEirp_W?: number): number
    {
        const nominal = source.rcs * (source.markerMotion?.power ?? 1);
        const eirp = source.markerMotion?.eirp_W;
        if (!(eirp && eirp > 0 && range_km && range_km > 0 && radarEirp_W && radarEirp_W > 0)) return nominal;
        const r = range_km * 1_000;
        const burnThrough = 4 * Math.PI * r * r * eirp / radarEirp_W;
        return Math.min(nominal, burnThrough);
    }

    private static Dominant(source: ISignature, from: Vec2, radarEirp_W?: number): IDrfmGhost | undefined
    {
        const first = source.drfm?.[0];
        if (!first) return;
        const power = MarkerMotion.Power(source, length(sub(source.pos, from)), radarEirp_W);
        if (power > 0 && power >= Signature.CrossSection(source, from)) return first;
    }

    /** One scheduled channel captures the original track. Other channels can only add separate returns. */
    public static Capture(source: ISignature, from: Vec2, radarEirp_W?: number): IDrfmGhost | undefined
    {
        return source.markerMotion ? MarkerMotion.Dominant(source, from, radarEirp_W) : undefined;
    }

    /** A seeker hears one bearing per transmitter. Extra delayed copies carry no other direction. */
    public static Signal(source: ISignature, from: Vec2, radarEirp_W?: number): IDrfmGhost | null
    {
        const first = MarkerMotion.Dominant(source, from, radarEirp_W);
        return first ? MarkerMotion.Sample(first, source.markerMotion) : null;
    }

    /**
     * Tactical RGPO/VGPO pull-off profile: smoothstep acceleration over `ramp_s` (default 30 s) so
     * capture begins inside one cell and clears a 5 km proximity fuse within terminal flight,
     * followed by steady pull-off velocity clamped to the travel allowance.
     */
    public static Sample(marker: IDrfmGhost, motion: ISignature['markerMotion']): IDrfmGhost | null
    {
        if (!motion) return marker;
        const { age_s: age, duration_s: duration } = motion;
        if (age <= 0 || age >= duration) return null;
        const ramp = Math.min(duration, SensorTuning.drfm.ramp_s);
        const travel = marker.range_km;
        const effectiveTime = duration - ramp / 2;
        const endSpeed = effectiveTime > 0
            ? Math.sign(travel) * Math.min(Math.abs(marker.radial_kms), Math.abs(travel) / effectiveTime) : 0;
        let distance: number;
        let speed: number;
        if (age < ramp)
        {
            const s = age / ramp;
            distance = endSpeed * ramp * s * s * s * (1 - s / 2);
            speed = endSpeed * s * s * (3 - 2 * s);
        }
        else
        {
            distance = endSpeed * (age - ramp / 2);
            speed = endSpeed;
        }
        if (!distance) return null;
        return { ...marker, range_km: distance, radial_kms: speed, bearing: 0 };
    }
}
