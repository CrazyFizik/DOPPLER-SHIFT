import type { Environment, SpaceObject } from './environment';
import { eObjectKind, eSpectralClass } from './sensors/enums';
import type { ISignature } from './sensors/signals/Signature';
import { dustIntensity } from './ship/thermalSignature';
import { add, fromAngle, scale, type Vec2 } from './vec';

/** One scripted episode. */
export interface IParticleEjection
{
    readonly Start_s: number;
    readonly Lifetime_s: number;
    readonly Bearing_rad: number;
    readonly Speed_kms: number;
    /** The radar cross-section of the ejected fragments, m². */
    readonly Area_m2: number;
    /** The dust's total geometric cross-section, m²: what radiates its heat, at the body's temperature. */
    readonly DustArea_m2: number;
}

/** A drifting rock sheds one diffuse patch. It has no solid body or radio of its own. */
export class ActiveAsteroid
{
    private readonly _bodyId: number;
    private readonly _normal: Vec2;
    private readonly _episode: IParticleEjection;
    private _cloud: ISignature | null = null;

    public constructor(body: Pick<SpaceObject, 'kind' | 'id'>, episode: IParticleEjection)
    {
        if (body.kind !== eObjectKind.Asteroid) throw new TypeError('ActiveAsteroid requires an asteroid');
        this._bodyId = body.id;
        this._episode = episode;
        this._normal = fromAngle(episode.Bearing_rad, 1);
    }

    public get BodyId(): number
    {
        return this._bodyId;
    }

    public get Start_s(): number
    {
        return this._episode.Start_s;
    }

    public get Cloud(): ISignature | null
    {
        return this._cloud;
    }

    /** Sample the episode after the environment moves. A coarse step may skip the whole event. */
    public Advance(environment: Environment, time: number): void
    {
        const event = this._episode;
        const age = time - event.Start_s;
        if (age < 0 || age >= event.Lifetime_s)
        {
            this._cloud = null;
            return;
        }
        const rock = environment.objects.find(body => body.id === this._bodyId);
        if (!rock)
        {
            this._cloud = null;
            return;
        }
        const offset = scale(this._normal, (rock.radius_km ?? 0) + age * event.Speed_kms);
        const left = 1 - age / event.Lifetime_s;
        this._cloud = {
            id: this._cloud?.id ?? environment.nextId++,
            kind: eObjectKind.Ejecta,
            pos: add(rock.pos, offset),
            vel: add(rock.vel, scale(this._normal, event.Speed_kms)),
            heading: 0,
            rcs: event.Area_m2 * left,
            aspectDependent: false,
            ir: dustIntensity(event.DustArea_m2 * left),
            irClass: eSpectralClass.Body,
            throttle: 0,
            radar: null,
            jammer: 0,
            drfm: null,
        };
    }

    public Clone(): ActiveAsteroid
    {
        const copy = new ActiveAsteroid({ id: this._bodyId, kind: eObjectKind.Asteroid }, { ...this._episode });
        copy._cloud = structuredClone(this._cloud);
        return copy;
    }
}
