import type { DrfmGhost, Signature } from './signature';

/** The same transmitted delay and velocity for search, fire control and seekers. */
export class MarkerMotion
{
    private constructor()
    {
    }

    /** A point inside its parent's range cell has no separate entry or extra evidence. */
    public static Sample(marker: DrfmGhost, motion: Signature['markerMotion'], cell = 0): DrfmGhost | null
    {
        if (!motion) return marker;
        const { age_s: age, duration_s: duration } = motion;
        if (age <= 0 || age >= duration) return null;
        const u = age / duration;
        const travel = marker.range_km;
        // Cubic smoothstep in speed. Its integral over the episode is half the final speed times duration.
        const endSpeed = Math.sign(travel) * Math.min(Math.abs(marker.radial_kms), 2 * Math.abs(travel) / duration);
        const distance = endSpeed * duration * u * u * u * (1 - u / 2);
        if (Math.abs(distance) <= cell) return null;
        return { ...marker, range_km: distance, radial_kms: endSpeed * u * u * (3 - 2 * u), bearing: 0 };
    }
}
