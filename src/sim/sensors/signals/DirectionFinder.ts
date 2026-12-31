import { RadiansPerDegree } from './Signature';
import { RadarEquation } from '../radar/RadarEquation';

/** Direction and angular precision of a direct radio arrival. */
export class DirectionFinder
{
    private constructor() {}

    /** One spiral antenna's beam in an amplitude-comparison direction finder of `antennas`, 360°/N, rad. */
    public static Beam_rad(antennas: number): number
    {
        return 2 * Math.PI / antennas;
    }

    /**
     * Direction-finder quality is calibrated in multiples of the intercept threshold.
     * Only Heard converts this margin back to receiver power SNR for a detection trial.
     */
    public static Error_rad(antennas: number, floor_deg: number, margin: number): number
    {
        return RadarEquation.BearingSigma_rad(DirectionFinder.Beam_rad(antennas), floor_deg * RadiansPerDegree, margin);
    }
}
