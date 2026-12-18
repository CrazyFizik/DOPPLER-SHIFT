import { add, dot, length, normalize, scale, type Vec2 } from '../vec';

/** A course-fixed V. Each pair occupies one row astern of the leader. */
export class Formation
{
    private _axis: Vec2 = { x: 1, y: 0 };
    private _side = 1;

    public constructor(axis: Vec2, private readonly _spacing_km: number)
    {
        if (length(axis) > 0) this._axis = normalize(axis);
    }

    /** A braking flip is not a new leg. On a sharp reversal keep the wings on their physical sides. */
    public Align(course: Vec2): void
    {
        if (length(course) === 0) return;
        const next = normalize(course);
        if (dot(this._axis, next) < -Math.SQRT1_2) this._side *= -1;
        this._axis = next;
    }

    /** A single escort can choose either flank, even if the last turn is unfinished. */
    public NearestFlank(relative: Vec2): void
    {
        const across = this._axis.x * relative.y - this._axis.y * relative.x;
        if (across !== 0) this._side = Math.sign(across);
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
