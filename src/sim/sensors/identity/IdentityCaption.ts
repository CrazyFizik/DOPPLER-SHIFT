import { SENSOR_TUNING } from '../tuning';
import type { RivalEvidence } from './RivalEvidence';

export interface IAnswer<T>
{
    readonly Value: T;
    readonly Indices: readonly number[];
}

/** One question on the card. Sum all compatible catalogue entries before comparing answers. */
export class IdentityCaption<T>
{
    private _value: T | null = null;
    private _support = 0;
    private _firm = false;

    public constructor(private readonly _answers: readonly IAnswer<T>[])
    {
    }

    public static Group<T>(values: readonly (T | undefined)[]): readonly IAnswer<T>[]
    {
        const groups = new Map<T, number[]>();
        for (let i = 0; i < values.length; i++)
        {
            const value = values[i];
            if (value === undefined) continue;
            const indices = groups.get(value);
            if (indices) indices.push(i);
            else groups.set(value, [i]);
        }
        return Array.from(groups, ([value, indices]) => ({ Value: value, Indices: indices }));
    }

    /** Withdraw a disputed caption as soon as it loses its majority. */
    public get Value(): T | null { return this._support > 0.5 ? this._value : null; }
    public get Support(): number { return this._support; }
    public get Firm(): boolean { return this._firm; }

    public Review(model: RivalEvidence): void
    {
        const { show, firm } = SENSOR_TUNING.classifier;
        let leader: IAnswer<T> | null = null;
        let best = 0;
        for (const answer of this._answers)
        {
            let p = 0;
            for (const i of answer.Indices) p += model.Probability(i);
            if (answer.Value === this._value) this._support = p;
            if (p <= best) continue;
            best = p;
            leader = answer;
        }
        if (!leader)
        {
            this._firm = false;
            this._support = 0;
            return;
        }
        if (this._value === null) this._support = best;
        if (this._value !== leader.Value && best >= show && (this._value === null || model.Stable(leader.Indices)))
        {
            this._value = leader.Value;
            this._support = best;
            this._firm = false;
        }
        this._firm = this._value === leader.Value && best >= (this._firm ? show : firm);
    }
}
