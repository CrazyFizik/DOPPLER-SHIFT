import { chaffEnvelope, type SpaceObject } from '../../environment';
import { SensorTuning } from '../../sensors/SensorTuning';
import { sub, type Vec2 } from '../../vec';
import { positionAt, spherePass } from './stepGeometry';

/** Exposure to a drifting cloud between two positions in the cloud frame. Times are step fractions. */
export class ChaffPass
{
    private constructor(public readonly Entry: number, public readonly Id: number,
        private readonly _until: number, private readonly _age_s: number, private readonly _dt: number,
        private readonly _travel_km: number, private readonly _strength: number, private readonly _life_s?: number) {}

    public static Trace(object: SpaceObject, start: Vec2, end: Vec2, time: number, dt: number,
        from: number, until: number, core_km: number): ChaffPass | null
    {
        const cloud = SensorTuning.chaffCloud;
        if (object.born === undefined || cloud.bloom_kms <= 0 || cloud.maxRadius_km <= core_km) return null;
        const age = time - dt - object.born;
        // Inside the core the proximity fuse is certain. Only an outer shell adds exposure.
        const first = Math.max(from, (core_km / cloud.bloom_kms - age) / dt);
        if (first >= until) return null;
        // The physical cloud is the intersection of the expanding sphere and its fixed cap.
        const cap = spherePass(start, end, cloud.maxRadius_km, first);
        let entry = cap.entry;
        let exit = Math.min(until, cap.insideUntil);
        if (entry >= exit || cap.travelSquared === 0) return null;
        const radius = cloud.bloom_kms * (age + entry * dt);
        if (radius < cloud.maxRadius_km)
        {
            // Solve |p + v t|² <= (r + growth t)² from the clipped entry.
            const p = positionAt(start, end, entry);
            const v = sub(end, start);
            const growth = cloud.bloom_kms * dt;
            const a = cap.travelSquared - growth * growth;
            const b = p.x * v.x + p.y * v.y - radius * growth;
            const c = p.x * p.x + p.y * p.y - radius * radius;
            const discriminant = b * b - a * c;
            if (discriminant < 0) return null;
            const root = Math.sqrt(discriminant);
            // A round no faster than the growing edge cannot exit through that edge.
            if (a > 0) exit = Math.min(exit, entry + (root - b) / a);
            if (c > 0)
            {
                if (a >= 0 && b >= 0) return null;
                entry += b < 0 ? c / (root - b) : (-b - root) / a;
            }
            if (entry >= exit) return null;
        }
        // Timed kits follow the same envelope as the sensor return. Fixed reflectors keep their given strength.
        const life = object.expires !== undefined && object.initial !== undefined ? object.expires - object.born : undefined;
        const strength = life === undefined && object.initial ? object.rcs / object.initial : 1;
        if (strength <= 0) return null;
        return new ChaffPass(entry, object.id, exit, age, dt, Math.sqrt(cap.travelSquared), strength, life);
    }

    /** Invert the integrated hazard for one draw, including any transition to the radius cap. */
    public Trigger(draw: number, limit: number): number
    {
        const cloud = SensorTuning.chaffCloud;
        const cap = (cloud.maxRadius_km / cloud.bloom_kms - this._age_s) / this._dt;
        const end = Math.min(limit, this._until);
        let threshold = -Math.log1p(-draw);
        let start = this.Entry;
        while (start < end)
        {
            const stop = cap > start ? Math.min(cap, end) : end;
            const exposure = this.Exposure(start, stop);
            if (threshold < exposure)
            {
                if (threshold === 0) return start;
                // Only a successful encounter needs a timestamp. Bisect the monotone cumulative exposure.
                let lo = start;
                let hi = stop;
                for (let i = 0; i < 40; i++)
                {
                    const mid = (lo + hi) / 2;
                    if (this.Exposure(start, mid) < threshold) lo = mid;
                    else hi = mid;
                }
                return (lo + hi) / 2;
            }
            threshold -= exposure;
            start = stop;
        }
        return Infinity;
    }

    private Exposure(start: number, end: number): number
    {
        // Simpson's rule on one smooth part of the bloom curve, at most one simulation step.
        return (end - start) * (this.Rate(start) + 4 * this.Rate((start + end) / 2) + this.Rate(end)) / 6;
    }

    private Rate(fraction: number): number
    {
        const cloud = SensorTuning.chaffCloud;
        const age = this._age_s + fraction * this._dt;
        const radius = Math.min(cloud.maxRadius_km, cloud.bloom_kms * age);
        const strength = this._life_s === undefined ? this._strength : chaffEnvelope(age, this._life_s);
        return cloud.fuseDensity * this._travel_km * strength / (Math.PI * radius * radius);
    }
}
