import { TorpedoComponent } from './TorpedoComponent';
import { eTorpedoComponent } from '../enums';
import type { SpaceObject } from '../../environment';
import { eObjectKind } from '../../sensors/enums';
import { SensorTuning } from '../../sensors/SensorTuning';
import { sub, type Vec2 } from '../../vec';
import { ChaffPass } from '../physics/ChaffPass';
import type { RoundState } from './RoundState';
import { spherePass } from '../physics/stepGeometry';
import { WEAPON_TUNING } from '../tuning';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';

export interface BodyPath
{
    readonly id: number;
    readonly start: Readonly<Vec2>;
    readonly end: Readonly<Vec2>;
    readonly destroyed: boolean;
}

/** Physical paths include decoys which expired before the end-of-step receiver snapshot. */
export interface FuseScene
{
    readonly ships: readonly BodyPath[];
    readonly objects: readonly SpaceObject[];
}

type NearPass = NonNullable<RoundState['closest']>[number];

interface FuseFlight
{
    readonly ownerId: number;
    readonly ArmingDistance: number;
}

export class ProximityFuse extends TorpedoComponent
{
    private readonly _proximity: number;
    private readonly _approach: number;
    private _armed: boolean;
    private _previous: readonly NearPass[] | null = null;
    private _closest: NearPass[] | null;
    private _armedAt = Infinity;

    public constructor(model: TorpedoBlueprint['fuse'], state: Readonly<RoundState>)
    {
        super(eTorpedoComponent.Fuse);
        this._proximity = model.proximity_km;
        this._approach = model.closestApproach_km;
        this._armed = state.armed ?? false;
        this._closest = state.closest ? state.closest.map(item => Object.freeze({ ...item })) : null;
    }

    public get Armed(): boolean { return this._armed; }
    public get ProximityRadius(): number { return this._proximity; }
    public get ClosestApproachRadius(): number { return this._approach; }
    public get ArmedAt(): number { return this._armedAt; }
    public get Closest(): readonly NearPass[] | null { return this._closest ? Object.freeze([...this._closest]) : null; }

    /** A fragment can destroy a departing round before its predicted clearance. */
    public Truncate(at: number): void
    {
        this._armed = this._armedAt <= at;
        this._closest = null;
    }

    /** Clearance from the moving launcher at which the fuse can first act. */
    public static ArmingRange(field_km: number): number
    {
        return field_km * WEAPON_TUNING.fuse.armMargin;
    }

    /** Only the part after clearance may trip the fuse. The launcher's fragments are resolved separately. */
    public Sample(before: Vec2, after: Vec2, flight: FuseFlight, time: number, dt: number,
        scene: FuseScene, draw: () => number): number
    {
        const owner = scene.ships.find(ship => ship.id === flight.ownerId);
        const armedAt = this._armed || !owner ? 0 : spherePass(sub(before, owner.start), sub(after, owner.end),
            flight.ArmingDistance).exit;
        this._armedAt = armedAt;
        this._armed ||= armedAt <= 1;
        if (!this._armed) return Infinity;

        this._previous = this._closest;
        this._closest = null;
        let first = Infinity;
        for (const ship of scene.ships)
        {
            if (ship.id !== flight.ownerId) first = Math.min(first, this.Vessel(before, after, ship));
        }
        return this.Objects(before, after, time, dt, scene.objects, first, draw);
    }

    /** Each live vessel can trip either gate. Wrecks remain solid. A new release only exists at t = 1. */
    public Vessel(before: Vec2, after: Vec2, other: BodyPath, presentFrom = 0): number
    {
        const from = Math.max(this._armedAt, presentFrom);
        if (from > 1) return Infinity;
        const pass = spherePass(sub(before, other.start), sub(after, other.end), this._proximity, from);
        if (pass.entry <= 1 || other.destroyed || from === 1 || pass.distance > this._approach) return pass.entry;

        // Endpoints subtracted at sector scale can differ by a few ulps even in parallel flight.
        // Bound the subtraction error by the sum of the absolute coordinate scales.
        const tolerance = Number.EPSILON * (ProximityFuse.Scale(before) + ProximityFuse.Scale(after)
            + ProximityFuse.Scale(other.start) + ProximityFuse.Scale(other.end));
        if (pass.travelSquared <= tolerance * tolerance) return Infinity;
        if (pass.closest === 1)
        {
            (this._closest ??= []).push(Object.freeze({ vesselId: other.id, distance: pass.distance }));
            return Infinity;
        }
        if (pass.closest > from) return pass.closest;
        // At a step boundary only the same vessel, previously closing and now opening, counts.
        const opening = from === 0 && pass.opening && this._previous?.some(previous =>
            previous.vesselId === other.id && pass.distance + tolerance >= previous.distance);
        return opening ? 0 : Infinity;
    }

    private static Scale(point: Vec2): number
    {
        return Math.max(Math.abs(point.x), Math.abs(point.y));
    }

    private Objects(before: Vec2, after: Vec2, time: number, dt: number, objects: readonly SpaceObject[],
        first: number, draw: () => number): number
    {
        const clouds: ChaffPass[] = [];
        const cloud = SensorTuning.chaffCloud;
        for (const object of objects)
        {
            const from = object.born === undefined ? this._armedAt : Math.max(this._armedAt, 1 + (object.born - time) / dt);
            const expiry = object.expires === undefined ? Infinity : 1 + (object.expires - time) / dt;
            if (from > 1 || from >= expiry) continue;
            const start = { x: object.pos.x - object.vel.x * dt, y: object.pos.y - object.vel.y * dt };
            const relativeStart = sub(before, start);
            const relativeEnd = sub(after, object.pos);
            const core = spherePass(relativeStart, relativeEnd, this._proximity + (object.radius_km ?? 0), from);
            if (core.entry < expiry) first = Math.min(first, core.entry);
            if (!cloud.on || object.kind !== eObjectKind.Chaff || core.distance > cloud.maxRadius_km) continue;
            const pass = ChaffPass.Trace(object, relativeStart, relativeEnd, time, dt,
                from, Math.min(1, expiry, first), this._proximity);
            if (pass) clouds.push(pass);
        }
        // A later entry can trigger first when clouds overlap. Draw once per eligible cloud.
        clouds.sort((a, b) => a.Entry - b.Entry || a.Id - b.Id);
        for (const candidate of clouds)
        {
            if (candidate.Entry >= first) break;
            first = Math.min(first, candidate.Trigger(draw(), first));
        }
        return first;
    }
}
