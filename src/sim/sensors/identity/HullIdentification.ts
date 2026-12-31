import { createRng, mix } from '../../rng';
import { Detection } from '../signals/Detection';
import type { IffReply } from '../../ship/registry';
import type { IHullFile } from './ContactIdentity';
import { eEmitterKind, eIdentityFeature } from '../enums';
import { SensorTuning } from '../SensorTuning';
import { IdentityCaption } from './IdentityCaption';
import { RivalEvidence, type IDifference } from './RivalEvidence';

/** Conditional distribution within one project. The last entry represents a hull absent from the register. */
export class HullIdentification
{
    private _model?: RivalEvidence;
    private _name?: IdentityCaption<IffReply>;
    private _files: readonly IHullFile[] = [];
    private _library?: readonly IHullFile[];
    private readonly _precision = new Float64Array(eIdentityFeature.Profile + 1);
    private _first = Infinity;
    private _last = -Infinity;

    public constructor(private readonly _project: string, private readonly _source: number, private readonly _seed: number)
    {
    }

    /** Compare the retained unit readings only after the design is supported. */
    private Compare(files: readonly IHullFile[]): void
    {
        this._files = files;
        const index = files.findIndex(file => file.source === this._source);
        const sample = index < 0 ? files.length : index;
        const count = files.length + 1;
        const missing = SensorTuning.classifier.hullUnlisted;
        const prior = new Float64Array(count).fill(Math.log((1 - missing) / Math.max(1, files.length)));
        prior[files.length] = Math.log(missing);
        const channels: (IDifference | null)[] = new Array(eIdentityFeature.Profile + 1).fill(null);
        const profile = new Float64Array(count).fill(1);
        profile[sample] = 0;
        channels[eIdentityFeature.Profile] = { Delta2: profile, Variance: new Float64Array(count) };
        const unit = files[sample];
        if (unit)
        {
            for (const emitter of unit.emitters)
            {
                const feature = HullIdentification.Feature(emitter.kind);
                const a = emitter.params;
                if (feature === null || !(a.prf_kHz > 0 && a.pulse_us > 0)) continue;
                const tolerance = SensorTuning.esm.fingerprint;
                const delta = new Float64Array(count).fill(tolerance.prf ** 2 + tolerance.pulse ** 2);
                for (let j = 0; j < files.length; j++)
                {
                    const b = files[j].emitters.find(item => item.kind === emitter.kind)?.params;
                    if (b) delta[j] = (b.prf_kHz / a.prf_kHz - 1) ** 2 + (b.pulse_us / a.pulse_us - 1) ** 2;
                }
                channels[feature] = { Delta2: delta, Variance: new Float64Array(count) };
            }
        }
        // A change in the list order cannot reroll an existing candidate.
        this._model = new RivalEvidence(sample, prior, channels,
            j => Detection.Gaussian(createRng(mix(this._seed, files[j]?.source ?? 0))));
        for (let c = 0; c < this._precision.length; c++) this._model.Add(c, this._precision[c]);
        this._name = new IdentityCaption(IdentityCaption.Group(files.map(file => file.reply)));
    }

    public NeedsReview(library: readonly IHullFile[]): boolean
    {
        return this._first < Infinity && library !== this._library;
    }

    private static SameFile(a: IHullFile, b: IHullFile): boolean
    {
        if (a === b) return true;
        if (a.source !== b.source || a.reply.pennant !== b.reply.pennant || a.reply.name !== b.reply.name
            || a.reply.side !== b.reply.side || a.reply.shipType !== b.reply.shipType || a.reply.rank !== b.reply.rank
            || a.reply.shipClass !== b.reply.shipClass || a.emitters.length !== b.emitters.length) return false;
        return a.emitters.every((emitter, i) =>
        {
            const other = b.emitters[i];
            return emitter.kind === other.kind && emitter.params.prf_kHz === other.params.prf_kHz
                && emitter.params.pulse_us === other.params.pulse_us;
        });
    }

    public static Feature(kind: eEmitterKind): eIdentityFeature | null
    {
        switch (kind)
        {
            case eEmitterKind.Radar: return eIdentityFeature.Search;
            case eEmitterKind.FireControl: return eIdentityFeature.Tracking;
            case eEmitterKind.Iff: return eIdentityFeature.Interrogator;
            case eEmitterKind.Transponder: return eIdentityFeature.Transponder;
            case eEmitterKind.Datalink: return eIdentityFeature.Link;
            default: return null;
        }
    }

    public Add(feature: eIdentityFeature, precision: number, time: number): void
    {
        if (!(precision > 0) || !Number.isFinite(precision)) return;
        this._precision[feature] += precision;
        this._model?.Add(feature, precision);
        this._first = Math.min(this._first, time);
        this._last = Math.max(this._last, time);
    }

    public Review(library: readonly IHullFile[]): boolean
    {
        if (this._first === Infinity) return false;
        let changed = false;
        if (library !== this._library)
        {
            this._library = library;
            const files = library.filter(file => file.blueprintId === this._project);
            // The sector rebuilds the whole register for an unrelated arrival or departure.
            if (!this._model || files.length !== this._files.length || files.some((file, i) =>
                !HullIdentification.SameFile(file, this._files[i])))
            {
                this.Compare(files);
                changed = true;
            }
        }
        if (!this._model?.Review()) return changed;
        this._name!.Review(this._model);
        return true;
    }

    public get Name(): IffReply | null { return this._last > this._first ? this._name?.Value ?? null : null; }
    public get Support(): number { return this._name?.Support ?? 0; }
    public get Last(): number { return this._last; }

    public Clone(): HullIdentification
    {
        const copy = new HullIdentification(this._project, this._source, this._seed);
        copy._model = this._model?.Clone();
        copy._name = this._name?.Clone();
        copy._precision.set(this._precision);
        copy._first = this._first;
        copy._last = this._last;
        copy._files = this._files;
        copy._library = this._library;
        return copy;
    }
}
