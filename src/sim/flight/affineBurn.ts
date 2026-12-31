import { add, angleOf, dot, length, scale, wrapAngle, type Vec2 } from '../vec';

/** The acceleration at powered tick k is c1 + c2 (n - k - 1/2) dt.
 * The controller chooses the powered intervals and the coefficients. */
export interface AffineBurn
{
    c1: Vec2;
    c2: Vec2;
    n: number;
    dt: number;
}

/** Consecutive powered ticks [from, to). */
interface Arc
{
    from: number;
    to: number;
}

export function pushAt(p: AffineBurn, k: number): Vec2
{
    return add(p.c1, scale(p.c2, (p.n - k - 0.5) * p.dt));
}

export function turnAt(p: AffineBurn, k: number): number
{
    return wrapAngle(angleOf(pushAt(p, k + 1)) - angleOf(pushAt(p, k)));
}

/** The weakest push is where the bearing swings fastest. */
export function swingTick(p: AffineBurn, arc: Arc): number
{
    const b2 = dot(p.c2, p.c2);
    const s = b2 > 0 ? -dot(p.c1, p.c2) / b2 : 0;
    return Math.min(arc.to - 1, Math.max(arc.from, Math.round(p.n - 0.5 - s / p.dt)));
}

/** For an affine push the bearing rate peaks at closest approach to zero.
 * Its derivative has extrema at distances |a_min| / (sqrt(3) |c2|) on
 * either side. Check the discrete turns around each of those times. */
export function arcSwing(p: AffineBurn, arc: Arc): { turn: number; step: number }
{
    const b2 = dot(p.c2, p.c2);
    if (arc.to - arc.from < 2 || b2 === 0) return { turn: 0, step: 0 };
    const s = -dot(p.c1, p.c2) / b2;
    const offset = length(add(p.c1, scale(p.c2, s))) / Math.sqrt(3 * b2);
    let turn = 0;
    let step = 0;
    for (const time of [s, s - offset, s + offset])
    {
        // Clamp to a valid turn before looking at neighbours. A peak beyond
        // the arc must still test the last pair, starting at to - 3 and to - 2.
        const tick = Math.floor(p.n - 0.5 - time / p.dt);
        const centre = Number.isFinite(tick) ? Math.min(arc.to - 2, Math.max(arc.from, tick)) : arc.from;
        const first = Math.max(arc.from, centre - 2);
        const last = Math.min(arc.to - 2, centre + 2);
        for (let k = first; k <= last; k++)
        {
            const here = turnAt(p, k);
            turn = Math.max(turn, Math.abs(here));
            if (k + 2 < arc.to) step = Math.max(step, Math.abs(turnAt(p, k + 1) - here));
        }
    }
    return { turn, step };
}
