import { wrapAngle } from '../../vec';
import type { SensorCell } from '../Look';
import type { Kinematics } from './IContactPicture';

/**
 * Resolution as a probability: the chance that one
 * look tells two sources apart falls as a Gaussian of their separation in resolution cells, the
 * shape of a beam (Koch and van Keuk 1997).
 */
export class Resolution
{
    /** Beyond this many cells the chance of not resolving is below the evidence floor (2^−s² < 1e−12). */
    public static readonly MaxCells = Math.sqrt(Math.log2(1e12));

    /** P_res(s) = 1 − 2^(−s²): 0 at no separation, ½ at one cell, 0.94 at two. */
    public static Probability(s: number): number
    {
        return 1 - 2 ** (-s * s);
    }

    /**
     * Two sources' separation in `cell`s seen from `own`: range, bearing and radial speed,
     * each over its cell, in quadrature. A dimension the sensor does not measure adds nothing.
     */
    public static Separation(cell: SensorCell, own: Kinematics, a: Kinematics, b: Kinematics): number
    {
        const ax = a.pos.x - own.pos.x;
        const ay = a.pos.y - own.pos.y;
        const bx = b.pos.x - own.pos.x;
        const by = b.pos.y - own.pos.y;
        const ra = Math.hypot(ax, ay);
        const rb = Math.hypot(bx, by);
        const bearing = wrapAngle(Math.atan2(ay, ax) - Math.atan2(by, bx)) / cell.Bearing_rad;
        let s2 = bearing * bearing;
        if (Number.isFinite(cell.Range_km))
        {
            const range = (ra - rb) / cell.Range_km;
            s2 += range * range;
        }
        if (Number.isFinite(cell.Radial_kms) && ra > 0 && rb > 0)
        {
            const va = ((a.vel.x - own.vel.x) * ax + (a.vel.y - own.vel.y) * ay) / ra;
            const vb = ((b.vel.x - own.vel.x) * bx + (b.vel.y - own.vel.y) * by) / rb;
            const radial = (va - vb) / cell.Radial_kms;
            s2 += radial * radial;
        }
        return Math.sqrt(s2);
    }
}
