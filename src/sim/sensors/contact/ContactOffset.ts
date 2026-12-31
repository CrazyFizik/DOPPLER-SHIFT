import { fromAngle, wrapAngle, type Vec2 } from '../../vec';
import { CmsTuning } from '../units/CmsTuning';

/**
 * Where the mark of a contact lies on its error ellipse, as the error angle of Objects in Space. Only the direction
 * is drawn, once per lifetime. The source always lies on the edge, so alike contacts settle alike.
 */
export class ContactOffset
{
    public readonly Phase: number;
    private readonly _side: Vec2;

    public constructor(phase: number)
    {
        this.Phase = phase;
        const side = fromAngle(phase);
        this._side = { x: CmsTuning.ErrorSigmas * side.x, y: CmsTuning.ErrorSigmas * side.y };
    }

    public Bearing(angle: number, sigma: number): number
    {
        return wrapAngle(angle + this._side.y * sigma);
    }

    public Mark(centre: Vec2, sight: number, along: number, across: number): Vec2
    {
        const { x, y } = fromAngle(sight);
        const forward = this._side.x * along, side = this._side.y * across;
        return { x: centre.x + x * forward - y * side, y: centre.y + y * forward + x * side };
    }

    /** World-frame unit direction anchored to the contact's birth sight line for smooth 2D covariance offsets. */
    public WorldDirection(birthSight: number): Vec2
    {
        return fromAngle(birthSight + this.Phase);
    }
}
