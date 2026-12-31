import type { IObservation } from '../Observation';
import type { ISignature } from '../signals/Signature';
import type { eSide } from '../../ship/enums';
import { IdentityProfiles, type IHypothesis } from './IdentityProfiles';
import { ChannelPlan } from '../ChannelPlan';
import { eCategory, eEmitterKind, eIdentityFeature, eObjectKind } from '../enums';
import { SensorTuning } from '../SensorTuning';
import { IdentityCaption } from './IdentityCaption';
import type { IDifference, RivalEvidence } from './RivalEvidence';

type Distribution = IHypothesis['rcs'] | undefined;

/** The load-time comparison table. Each receiver can credit only a feature it actually saw. */
export class IdentityCatalogue
{
    private static _shared: IdentityCatalogue | null = null;
    private readonly _rows: readonly (IDifference | null)[][];
    private readonly _projects = new Map<string, number>();
    private readonly _objects = new Map<eObjectKind, number>();

    public readonly Entries: readonly IHypothesis[];
    public readonly LogPrior: Float64Array;
    public readonly OriginPrior: Float64Array;
    private readonly _inversePrior: Float64Array;
    private readonly _confirmation = Math.exp(SensorTuning.classifier.enemyOnly);
    private readonly _reconfirmation = this._confirmation * SensorTuning.classifier.firm / SensorTuning.classifier.show;
    /** A close profile can resolve radar deception. The card does not identify the device. */
    public readonly RadarDecoy: number;
    public readonly Categories;
    public readonly Spectra;
    public readonly Rates;
    public readonly Types;
    public readonly Projects;

    /** First demand follows blueprint validation, after the equipment modules have loaded. */
    public static get Shared(): IdentityCatalogue
    {
        return IdentityCatalogue._shared ??= new IdentityCatalogue();
    }

    private constructor()
    {
        this.Entries = IdentityProfiles.Build();
        this.Categories = IdentityCaption.Group(this.Entries.map(h => h.category ?? undefined));
        this.Spectra = IdentityCaption.Group(this.Entries.map(h => h.spectrum ?? undefined));
        this.Rates = IdentityCaption.Group(this.Entries.map(h => h.rank));
        this.Types = IdentityCaption.Group(this.Entries.map(h => h.ShipType));
        this.Projects = IdentityCaption.Group(this.Entries.map(h => h.ShipClass));
        this.LogPrior = Float64Array.from(this.Entries, h => h.lnPrior);
        this.OriginPrior = Float64Array.from(this.Entries, h => h.ShipType ? h.lnPrior : -Infinity);
        this._inversePrior = this.LogPrior.map(p => Math.exp(-p));
        for (const [i, entry] of this.Entries.entries())
        {
            if (entry.blueprintId)
            {
                this._projects.set(entry.blueprintId, i);
            }
            if (entry.category === eCategory.Rock) this._objects.set(eObjectKind.Asteroid, i);
            if (entry.category === eCategory.Debris) this._objects.set(eObjectKind.Debris, i);
            if (entry.category === eCategory.Decoy) this._objects.set(entry.heat ? eObjectKind.Flare : eObjectKind.Chaff, i);
            if (entry.category === eCategory.Ordnance && !this._objects.has(eObjectKind.Torpedo))
                this._objects.set(eObjectKind.Torpedo, i);
        }
        this.RadarDecoy = this.Entries.findIndex(h => h.category === eCategory.Decoy && !h.heat);
        this._rows = this.Entries.map(source => this.Build(source));
    }

    /** Freeze the signature used to synthesise profile differences at reception, including on replay. */
    public Capture(look: IObservation, source?: Pick<ISignature, 'kind' | 'blueprintId' | 'wreck'>): void
    {
        if (look.Source === null || look.Profile || !look.Plot) return;
        const ghost = 'amplitude' in look.Plot && look.Plot.ghost;
        // An unresolved replay moves the ship's mark. Only a separate echo has a decoy profile.
        if (ghost === 'drfm' && source) return;
        const index = ghost === 'drfm' ? this.RadarDecoy
            : source && !ghost ? this.IndexOf(source.wreck ? eObjectKind.Debris : source.kind, source.blueprintId) : -1;
        if (index >= 0) look.Profile = { Index: index, Unit: look.Source, Origin: ghost ? undefined : source?.blueprintId };
    }

    public IndexOf(kind: eObjectKind, blueprintId?: string): number
    {
        if (kind === eObjectKind.Ship) return blueprintId ? this._projects.get(blueprintId) ?? -1 : -1;
        return this._objects.get(kind) ?? -1;
    }

    /** Only the newly excluded envelopes. A low reading says nothing against a more capable rival. */
    public Exceeded(previous: number, demonstrated: number): number[]
    {
        const exceeded: number[] = [];
        for (const [index, h] of this.Entries.entries())
        {
            const limit = h.maxAccel + (h.translationAccel ?? 0);
            if (previous <= limit && limit < demonstrated) exceeded.push(index);
        }
        return exceeded;
    }

    public Row(index: number): readonly (IDifference | null)[]
    {
        return this._rows[index];
    }

    /** A large prior cannot substitute for observations specific to the inferred navy. */
    public Exclusive(side: eSide, model: RivalEvidence, disputed: boolean): boolean
    {
        let own = 0;
        let other = 0;
        for (let i = 0; i < this.Entries.length; i++)
        {
            const likelihood = model.Probability(i) * this._inversePrior[i];
            if (this.Entries[i].side === side) own = Math.max(own, likelihood);
            else other = Math.max(other, likelihood);
        }
        // Reversing a dispute needs the same relative gain as promoting a tentative caption.
        return own > 0 && own >= other * (disputed ? this._reconfirmation : this._confirmation);
    }

    private Build(source: IHypothesis): (IDifference | null)[]
    {
        const columns: (IDifference | null)[] = new Array(eIdentityFeature.Line + 2 * ChannelPlan.Channels).fill(null);
        const compare = (difference: (other: IHypothesis) => number, variance: (other: IHypothesis) => number): IDifference =>
            ({ Delta2: Float64Array.from(this.Entries, other => difference(other) ** 2),
                Variance: Float64Array.from(this.Entries, variance) });
        // A discrete distinction with outlier share e has a finite log likelihood ratio.
        const distinction = (differs: (other: IHypothesis) => boolean, error: number): IDifference =>
            compare(h => Number(differs(h)), () => error > 0 ? 1 / (2 * Math.log((1 - error) / error)) : 0);
        const { epsilon } = SensorTuning.classifier;
        const absentVariance = (error: number): number => error > 0 ? 1 / (2 * Math.log((1 - error) / error)) : 0;
        const distribution = (read: (entry: IHypothesis) => Distribution, absentError: number): IDifference | null =>
        {
            const observed = read(source);
            if (!observed) return null;
            const srcCentre = IdentityCatalogue.Centre(observed);
            const srcVar = IdentityCatalogue.Variance(observed);
            const missingVar = absentVariance(absentError);
            const delta2 = new Float64Array(this.Entries.length);
            const variance = new Float64Array(this.Entries.length);
            const rivalVar = new Float64Array(this.Entries.length);
            for (let j = 0; j < this.Entries.length; j++)
            {
                const other = read(this.Entries[j]);
                if (!other)
                {
                    // A hypothesis that produces no signature on this channel is contradicted, not scored at 0 (1 m² / 1.0 IR).
                    delta2[j] = 1;
                    variance[j] = missingVar;
                    rivalVar[j] = srcVar;
                    continue;
                }
                const diff = srcCentre - IdentityCatalogue.Centre(other);
                const otherVar = IdentityCatalogue.Variance(other);
                delta2[j] = diff * diff;
                variance[j] = (srcVar + otherVar) / 2;
                rivalVar[j] = otherVar;
            }
            return { Delta2: delta2, Variance: variance, Spread: { Source: srcVar, Rival: rivalVar } };
        };
        columns[eIdentityFeature.Size] = distribution(h => h.rcs, epsilon.esm);
        columns[eIdentityFeature.Heat] = distribution(h => h.heat, epsilon.ir);
        // The drive's power in the receiver band distinguishes engines only when the range is known.
        columns[eIdentityFeature.Plume] = compare(h => source.jet && h.jet ? Math.log(source.jet / h.jet) : 0,
            () => SensorTuning.classifier.irSigma ** 2);
        columns[eIdentityFeature.Profile] = distinction(h => h !== source, 0);
        if (Object.keys(source.emitters).length > 0)
            columns[eIdentityFeature.Radio] = distinction(h => Object.keys(h.emitters).length === 0, epsilon.esm);
        const model = (kind: eEmitterKind): IDifference =>
        {
            const observed = source.emitters[kind];
            return distinction(h => !!observed && !observed.some(a => h.emitters[kind]?.some(b =>
                a.band_GHz === b.band_GHz && a.prf_kHz === b.prf_kHz && a.pulse_us === b.pulse_us)), epsilon.esm);
        };
        columns[eIdentityFeature.Search] = model(eEmitterKind.Radar);
        columns[eIdentityFeature.Tracking] = model(eEmitterKind.FireControl);
        columns[eIdentityFeature.Jammer] = model(eEmitterKind.Jammer);
        columns[eIdentityFeature.Interrogator] = model(eEmitterKind.Iff);
        columns[eIdentityFeature.Transponder] = model(eEmitterKind.Transponder);
        columns[eIdentityFeature.Link] = model(eEmitterKind.Datalink);
        if (source.design)
        {
            for (let k = 0; k < ChannelPlan.Channels; k++)
            {
                if (!ChannelPlan.Has(source.design.coast.Mask, k)) continue;
                const channel = eIdentityFeature.Line + k;
                columns[channel] = distinction(h => !h.design || !ChannelPlan.Has(h.design.coast.Mask, k), epsilon.esm);
                // Without a throttle estimate, count only the level gap common to both power states.
                const design = source.design;
                const level = compare(h =>
                {
                    const rival = h.design;
                    if (!rival || !ChannelPlan.Has(rival.coast.Mask, k)) return 0;
                    const a = 10 * Math.log10(design.coast.Power[k] / rival.coast.Power[k]);
                    const b = 10 * Math.log10(design.burn.Power[k] / rival.burn.Power[k]);
                    return a * b > 0 ? Math.min(Math.abs(a), Math.abs(b)) : 0;
                }, () => SensorTuning.classifier.spectrum.unit_dB ** 2);
                if (level.Delta2.some(d => d > 0)) columns[channel + ChannelPlan.Channels] = level;
            }
        }
        return columns;
    }

    private static Centre(distribution: Distribution): number
    {
        if (!distribution) return 0;
        return 'mean' in distribution ? distribution.mean : (distribution.lo + distribution.hi) / 2;
    }

    private static Variance(distribution: Distribution): number
    {
        if (!distribution) return 0;
        return 'spread' in distribution ? distribution.spread ** 2 : (distribution.hi - distribution.lo) ** 2 / 12;
    }
}
