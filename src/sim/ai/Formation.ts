import { blueprintSummary, designAcceleration, type ShipBlueprint } from '../blueprints';
import { add, dot, length, normalize, scale, sub, type Vec2 } from '../vec';
import { ProximityFuse } from '../weapons/torpedo/ProximityFuse';
import { TorpedoCatalogue, TORPEDO_TYPES } from '../weapons/catalog/TorpedoCatalogue';

const Tuning = {
    // Two 5 km station errors towards each other still leave 2 km between the edges.
    HoldingMargin_km: 12,
    // Reserve room for the guide to accelerate while the slower wing turns onto the new leg.
    TurningMargin: 0.15,
    TurnLead_rad: 0.65,
    // A turning guide may use one eighth of a station interval during the slowest wing's flip.
    TurnTravelShare: 0.125,
    // Bring in the full radial correction after consuming the inner third of the turn margin.
    InwardDrift: 0.05,
} as const;

/** A course-fixed V. Each pair occupies one row astern of the leader. */
export class Formation
{
    private _axis: Vec2 = { x: 1, y: 0 };
    private _side = 1;
    private _turningLeg = false;

    private readonly _spacing_km: number;
    private readonly _turnShare: number;

    public constructor(axis: Vec2, minimum_km: number, designs: readonly ShipBlueprint[])
    {
        if (length(axis) > 0) this._axis = normalize(axis);
        const travel = Formation.TurnTravel(designs);
        this._spacing_km = Formation.Row(minimum_km, designs, travel);
        const allowance = Tuning.TurnTravelShare * Math.SQRT2 * this._spacing_km;
        this._turnShare = travel > 0 ? allowance / travel : 1;
    }

    /** Largest displacement a wing could gain under axial thrust while reversing its engine. */
    private static TurnTravel(designs: readonly ShipBlueprint[]): number
    {
        let travel = 0;
        for (const wing of designs.slice(1))
        {
            const turn_s = Math.ceil(blueprintSummary(wing).flipTime_s);
            const distance = designAcceleration(wing) * turn_s * turn_s / 2;
            if (Number.isFinite(distance)) travel = Math.max(travel, distance);
        }
        return travel;
    }

    /** Use the fitted group at full issue. Depletion and damage must not move the stations. */
    public static Clearance(designs: readonly ShipBlueprint[], turnTravel_km?: number): number
    {
        if (designs.length < 2) return 0;
        const radii = designs.map(bp => bp.pds.mounts ? bp.pds.range_km : 0).sort((a, b) => b - a);
        const zones = radii[0] + radii[1];
        let separation = zones;
        for (const bp of designs)
        {
            for (const family of TORPEDO_TYPES)
            {
                if (!(bp.loadout[family] && bp.tubes)) continue;
                const field = TorpedoCatalogue.Get(family, bp.tubeSize).warhead.fragmentRadius_km;
                separation = Math.max(separation, ProximityFuse.ArmingRange(field) + field);
            }
        }
        const fixed = separation + Tuning.HoldingMargin_km;
        if (turnTravel_km === undefined) return fixed;
        // A slow wing can still be reversing when the next course arrives.
        return Math.max(fixed, zones + Tuning.TurningMargin * (zones + turnTravel_km));
    }

    /** Fixed guard stations keep their bearings. A missing or coincident layout gets a V. */
    public static Fixed(designs: readonly ShipBlueprint[], offsets: readonly Vec2[], guarded?: ShipBlueprint): Vec2[]
    {
        const all = guarded ? [guarded, ...designs] : designs;
        const slots = guarded ? [{ x: 0, y: 0 }, ...offsets] : offsets;
        let closest = Infinity;
        for (const [index, slot] of slots.entries())
        {
            for (let i = 0; i < index; i++) closest = Math.min(closest, length(sub(slot, slots[i])));
        }
        if (slots.length !== all.length || closest === 0)
        {
            const fallback = new Formation({ x: 1, y: 0 }, 0, all);
            return Array.from(designs.keys(), i => fallback.Offset(i + (guarded ? 1 : 0)));
        }
        const factor = Math.max(1, Formation.Clearance(all) / closest);
        return offsets.map(offset => scale(sub(offset, slots[0]), factor));
    }

    /** The outermost wing can face the merchant as the group swings round. */
    public static ScreenDistance(designs: readonly ShipBlueprint[], minimum_km: number, carrier: ShipBlueprint): number
    {
        const radius = Math.ceil((designs.length - 1) / 2) * Math.SQRT2 * Formation.Row(minimum_km, designs);
        const gap = Math.max(0, ...designs.map(bp => Formation.Clearance([carrier, bp])));
        return radius + gap;
    }

    private static Row(minimum_km: number, designs: readonly ShipBlueprint[], travel = Formation.TurnTravel(designs)): number
    {
        return Math.max(minimum_km, Math.ceil(Formation.Clearance(designs, travel) / Math.SQRT2));
    }

    /** A straight chord to a new flank cuts through the leader. Aim along the tangent as the wing turns. */
    public static Approach(offset: Vec2, relative: Vec2): Vec2
    {
        const radius = length(offset);
        const range = length(relative);
        if (!radius || !range) return offset;
        const radial = scale(relative, 1 / range);
        const tangent = { x: -radial.y, y: radial.x };
        const angle = Math.atan2(dot(offset, tangent), dot(offset, radial));
        const lead = Math.max(-Tuning.TurnLead_rad, Math.min(Tuning.TurnLead_rad, angle));
        // Compensate the inward chord. Push harder only while cutting inside the ordered
        // radius, otherwise a wing spends much of its passage budget flying out and back.
        const inward = Math.min(1, Math.max(0, (radius - range) / (radius * Tuning.InwardDrift)));
        const outward = radius * (1 + (0.5 + 1.5 * inward) * lead * lead);
        return add(scale(radial, outward), scale(tangent, radius * lead));
    }

    /** A turning leg reserves time for the wings to reorient. Quick-turning escorts keep their ordinary pace. */
    public GuideShare(normal: number): number
    {
        return this._turningLeg ? Math.min(normal, this._turnShare) : normal;
    }

    /** A braking flip is not a new leg. On a sharp reversal keep the wings on their physical sides. */
    public Align(course: Vec2): void
    {
        if (length(course) === 0) return;
        const next = normalize(course);
        this._turningLeg = length(sub(this._axis, next)) * Math.SQRT2 * this._spacing_km > Tuning.HoldingMargin_km;
        if (dot(this._axis, next) < -Math.SQRT1_2) this._side *= -1;
        this._axis = next;
    }

    /** A single escort can choose either flank, even if the last turn is unfinished. */
    public NearestFlank(relative: Vec2): void
    {
        const across = this._axis.x * relative.y - this._axis.y * relative.x;
        if (across !== 0) this._side = Math.sign(across);
    }

    /** At commissioning the berth is at the middle of the V's length. Only the origin moves. */
    public Berths(count: number): Vec2[]
    {
        const rows = Math.ceil((count - 1) / 2);
        const guide = scale(this._axis, rows * this._spacing_km / 2);
        const slots: Vec2[] = [];
        for (let i = 0; i < count; i++) slots.push(add(guide, this.Offset(i)));
        return slots;
    }

    public Offset(index: number): Vec2
    {
        if (index === 0) return { x: 0, y: 0 };
        const row = Math.ceil(index / 2) * this._spacing_km;
        const port = { x: -this._axis.y, y: this._axis.x };
        const side = index % 2 === 1 ? this._side : -this._side;
        return add(scale(this._axis, -row), scale(port, row * side));
    }
}
