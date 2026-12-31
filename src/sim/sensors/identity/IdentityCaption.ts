import { SensorTuning } from '../SensorTuning';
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

    public get Value(): T | null { return this._value; }
    public get Support(): number { return this._support; }
    public get Firm(): boolean { return this._firm; }

    public Review(model: RivalEvidence): void
    {
        const { show, firm } = SensorTuning.classifier;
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
        if (leader && best >= show)
        {
            const retained = this._firm && this._value === leader.Value;
            this._value = leader.Value;
            this._support = best;
            this._firm = retained || best >= firm;
            return;
        }
        this._firm = false;
        if (this._value !== null && this._support > 0.5) return;
        this._value = null;
        this._support = best;
    }

    public Clone(): IdentityCaption<T>
    {
        // The selected value must still be one of the same immutable answers.
        const copy = new IdentityCaption(this._answers);
        copy._value = this._value;
        copy._support = this._support;
        copy._firm = this._firm;
        return copy;
    }
}
