import { eContactActivation } from './enums';
import { CmsTuning } from './units/CmsTuning';

const { Run } = CmsTuning;

/** Analytic admission and retention of a receiver hold. Neither draws a sample or retires the contact. */
export class LookChain
{
    /** Chances that the latest looks are a run of 1, 2 … detections with no full run before. */
    private readonly _runs = new Float64Array(Run - 1);
    /** Chances that the latest looks missed, the last one first. */
    private readonly _misses = new Float64Array(Run).fill(1);
    private _looks = 0;
    /** Chance that a full run has come. */
    private _opened = 0;
    /** Chance of at least one detection. */
    private _seen = 0;

    public constructor(
        private readonly _activation: eContactActivation = CmsTuning.Activation,
        /** Reset the run history when three misses drop Alive (used by directed FCR STT/ICW locks). */
        private readonly _reacquireOnLoss = false,
    ) {}

    /** The set still sees the source. */
    public get Alive(): boolean
    {
        let missed = 1;
        for (let i = 0; i < Run; i++) missed *= this._misses[i];
        return missed < 0.5 || (this._activation === eContactActivation.MedianLook && this._misses[0] <= 0.5);
    }

    /** Whether the activation threshold (3-of-3 run or median look) has been passed. */
    public get Opened(): boolean { return this._opened >= 0.5; }
    public get Held(): boolean { return this._opened >= 0.5 && this.Alive; }
    /** One detection has more likely come than not. */
    public get Seen(): boolean { return this._seen >= 0.5; }

    /** Count one look with chance `p` of a detection. */
    public Add(p: number): void
    {
        const misses = this._misses;
        if (this._activation === eContactActivation.MedianLook)
        {
            if (p >= 0.5) this.Confirm();
        }
        else
        {
            const runs = this._runs;
            let broken = 1 - this._opened;
            for (let i = 0; i < runs.length; i++) broken -= runs[i];
            this._opened += runs[runs.length - 1] * p;
            for (let i = runs.length - 1; i > 0; i--) runs[i] = runs[i - 1] * p;
            runs[0] = Math.max(0, broken) * p;
        }
        this._seen += (1 - this._seen) * p;
        // The looks before the first are taken to be like it.
        if (this._looks++ === 0) misses.fill(1 - p);
        for (let i = Run - 1; i > 0; i--) misses[i] = misses[i - 1];
        misses[0] = 1 - p;
        if (this._reacquireOnLoss && !this.Alive)
        {
            this._runs.fill(0);
            this._opened = 0;
        }
    }

    /** A message that was read, or a beam handed over, needs no run of its own. */
    public Confirm(chance = 1): void
    {
        this._opened = Math.max(this._opened, chance);
    }

    /** One detection is enough. */
    public ConfirmSeen(): void { this.Confirm(this._seen); }

    public Reset(): void
    {
        this._runs.fill(0);
        this._misses.fill(1);
        this._looks = this._opened = this._seen = 0;
    }

    public Clone(): LookChain
    {
        return Object.assign(new LookChain(this._activation, this._reacquireOnLoss), this,
            { _runs: this._runs.slice(), _misses: this._misses.slice() });
    }
}
