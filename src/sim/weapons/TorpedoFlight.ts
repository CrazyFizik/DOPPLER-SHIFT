import { add, scale, sub, type Vec2 } from '../vec';
import { eGuidanceLaw, ePastEstimate } from './enums';
import { spherePass } from './fuse';
import { guidance, guidanceLaw, hasSeekerTarget, stepTorpedo, type AimPoint, type Torpedo } from './torpedo';
import { WEAPON_TUNING } from './tuning';

/** Motion reads the last completed observation. The next snapshot can then sample every body at one time. */
export class TorpedoFlight
{
    private constructor() {}

    /** Follow the reported fix. A jump to a decoy looks like any other change of velocity. */
    public static Observe(round: Torpedo, fix: AimPoint, time: number, dt: number): void
    {
        const previous = round.aim;
        const aim: Torpedo['aim'] = { pos: { ...fix.pos }, vel: { ...fix.vel }, time };
        if (guidanceLaw(round) === eGuidanceLaw.Augmented && Math.abs(time - previous.time - dt) < 1e-8)
        {
            const gain = -Math.expm1(-dt / WEAPON_TUNING.guidance.accelerationTau_s);
            const measured = scale(sub(aim.vel, previous.vel), 1 / dt);
            const prior = previous.acceleration ?? { x: 0, y: 0 };
            aim.acceleration = add(prior, scale(sub(measured, prior), gain));
        }
        round.aim = aim;
        round.held = true;
    }

    /** Reading a prediction cannot refresh the last observation or the loss clock. */
    public static Estimate(round: Torpedo, time: number): AimPoint
    {
        const { pos, vel, time: observed } = round.aim;
        const age = time - observed;
        return { pos: { x: pos.x + vel.x * age, y: pos.y + vel.y * age }, vel,
            acceleration: Math.abs(age) < 1e-8 ? round.aim.acceleration : undefined };
    }

    public static Advance(round: Torpedo, time: number, dt: number): void
    {
        const aim = TorpedoFlight.Estimate(round, time - dt);
        const tuning = WEAPON_TUNING.guidance;
        const coast = round.passed === true && !hasSeekerTarget(round) && tuning.pastEstimate === ePastEstimate.Coast;
        stepTorpedo(round, coast ? { x: 0, y: 0 } : guidance(round, aim, dt), dt);
    }

    /** Classify the completed step after observation. Sample one estimate at both ends.
     * A newly observed contact must never inherit the old estimate's result. */
    public static Passed(round: Torpedo, start: Vec2, time: number, dt: number, checkFrom = 0): boolean
    {
        if (!round.seekerOn || checkFrom >= 1) return false;
        const from = TorpedoFlight.Estimate(round, time - dt).pos;
        const to = TorpedoFlight.Estimate(round, time).pos;
        const radius = WEAPON_TUNING.guidance.pastCheck_km;
        const pass = spherePass(sub(from, start), sub(to, round.pos), radius, checkFrom);
        return pass.passed && pass.distance < radius;
    }
}
