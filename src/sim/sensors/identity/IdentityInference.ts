import { ContactAffiliation } from '../picture/ContactAffiliation';
import { cloneRng, createRng, mix } from '../../rng';
import { SHIP_TYPES, type IffReply } from '../../ship/registry';
import { eSide } from '../../ship/enums';
import { ChannelPlan } from '../ChannelPlan';
import { EmitterCatalogue } from './EmitterCatalogue';
import type { IClassifierContext } from './ContactIdentity';
import { eStandardIdentity, eCategory, eEmitterKind, eIdentityFeature, eObjectKind, eSpectralClass, type eSpectralGroup, eTrackSource } from '../enums';
import type { IBearingPlot, IObservation } from '../Observation';
import type { IRadarPlot } from '../radar/RadarEcho';
import type { ContactRecord } from '../picture/ContactRecord';
import { Detection } from '../signals/Detection';
import { IdentityFeatures } from './IdentityFeatures';
import { SensorTuning } from '../SensorTuning';
import { HullIdentification } from './HullIdentification';
import { IdentityCaption } from './IdentityCaption';
import { IdentityCatalogue } from './IdentityCatalogue';
import { RivalEvidence } from './RivalEvidence';

/** Evidence for a single resolved lifetime. A profile is the only feature with unlimited design precision. */
export class IdentityInference
{
    private readonly _model: RivalEvidence;
    private readonly _category = new IdentityCaption(IdentityCatalogue.Shared.Categories);
    private readonly _rate = new IdentityCaption(IdentityCatalogue.Shared.Rates);
    private readonly _type = new IdentityCaption(IdentityCatalogue.Shared.Types);
    private readonly _project = new IdentityCaption(IdentityCatalogue.Shared.Projects);
    private readonly _random: () => number;
    private readonly _normal: () => number;
    private readonly _individual: HullIdentification | null;
    private _profileAt = Infinity;
    private _inspectedAt?: number;
    private _interval_s = 0;
    private _credited_s = 0;
    private _examined_s = 0;
    private _origin: RivalEvidence | null = null;
    private _immediate = false;
    private _nextReview = -Infinity;
    private _firstRadio: number | null = null;
    private _size = false;
    private _profile = false;
    private _detail = false;
    private _infrared = false;
    private _lastOperator?: eSide;
    private _disputed = false;
    private _demonstrated = 0;
    private _received = false;
    private readonly _spectrumEvidence: Partial<Record<eSpectralGroup, number>> = {};

    private readonly _source: number;
    private readonly _index: number;
    private readonly _blueprintId: string | undefined;

    public constructor(...args: [source: number, index: number, blueprintId: string | undefined, seed: number, reference: number]
        | [previous: IdentityInference])
    {
        this._normal = () => Detection.Gaussian(this._random);
        if (args.length === 1)
        {
            const [previous] = args;
            this._source = previous._source;
            this._index = previous._index;
            this._blueprintId = previous._blueprintId;
            this._random = cloneRng(previous._random);
            this._model = previous._model.Clone();
            this._individual = previous._individual?.Clone() ?? null;
            this._category = previous._category.Clone();
            this._rate = previous._rate.Clone();
            this._type = previous._type.Clone();
            this._project = previous._project.Clone();
            this._origin = previous._origin?.Clone() ?? null;
            this._profileAt = previous._profileAt;
            this._inspectedAt = previous._inspectedAt;
            this._interval_s = previous._interval_s;
            this._credited_s = previous._credited_s;
            this._examined_s = previous._examined_s;
            this._immediate = previous._immediate;
            this._nextReview = previous._nextReview;
            this._firstRadio = previous._firstRadio;
            this._size = previous._size;
            this._profile = previous._profile;
            this._detail = previous._detail;
            this._infrared = previous._infrared;
            this._lastOperator = previous._lastOperator;
            this._disputed = previous._disputed;
            this._demonstrated = previous._demonstrated;
            this._received = previous._received;
            Object.assign(this._spectrumEvidence, previous._spectrumEvidence);
            return;
        }
        const [source, index, blueprintId, seed, reference] = args;
        this._source = source;
        this._index = index;
        this._blueprintId = blueprintId;
        const catalogue = IdentityCatalogue.Shared;
        const local = mix(seed, reference);
        this._random = createRng(local);
        this._individual = catalogue.Entries[index].ShipType && blueprintId ? new HullIdentification(blueprintId, source, local) : null;
        this._model = new RivalEvidence(index, catalogue.LogPrior, catalogue.Row(index), this._normal);
    }

    public IsSample(source: number, index: number, blueprintId?: string): boolean
    {
        return this._source === source && this._index === index && this._blueprintId === blueprintId;
    }

    public Observe(look: IObservation, record: ContactRecord, context: IClassifierContext): void
    {
        const plot = look.Plot;
        const snr = look.Snr;
        // A look counts by its chance, as it does for the place.
        const rate = (context.creditRate ?? 1) * look.Chance;
        if (!plot || !(snr > 0 && rate > 0)) return;
        const quality = 1 / (1 + 1 / snr);
        const weight = rate * quality ** 2;
        this._received = true;
        if (record.accel && record.accel > this._demonstrated && record.accelerationSpan !== undefined)
        {
            const excluded = IdentityCatalogue.Shared.Exceeded(this._demonstrated, record.accel);
            const risk = SensorTuning.classifier.epsilon.accel;
            this._model.Report(excluded, Math.log(risk / (1 - risk)));
            this._demonstrated = record.accel;
            if (excluded.length) this._immediate = this._detail = true;
        }
        if ('amplitude' in plot) this.ReadEcho(look, plot, record, context, weight);
        else if (look.Sensor === eTrackSource.Infrared) this.ReadInfrared(look, plot, record, rate, snr, weight);
        else if (look.Sensor === eTrackSource.Esm) this.ReadRadio(look, plot, record, rate, snr, weight);
    }

    /** A single frame can resolve shape or spectrum. It cannot establish how the return evolves.
     * Count at most one revisit across a gap and the best view of each overlapping interval. */
    private Inspect(look: IObservation, quality: number): void
    {
        if (look.Time !== this._inspectedAt)
        {
            this._interval_s = this._inspectedAt === undefined ? 0 : look.Time - this._inspectedAt;
            this._inspectedAt = look.Time;
            this._credited_s = 0;
        }
        const span = Math.min(this._interval_s, look.Cell.Revisit_s, SensorTuning.classifier.decoy_s);
        const credit = span * Math.min(1, quality);
        if (credit <= this._credited_s) return;
        this._examined_s += credit - this._credited_s;
        this._credited_s = credit;
    }

    private ReadEcho(look: IObservation, plot: IRadarPlot, record: ContactRecord, context: IClassifierContext, weight: number): void
    {
        // A strong detection can still carry little detail. Use the receiver's usable
        // share of the return for both the apparent size and the resolved profile.
        const detail = weight * (plot.profileQuality ?? 1);
        if (!(detail > 0)) return;
        this._immediate = true;
        // Replayed amplitude belongs to the illuminator path. Only repeated resolved
        // profiles can distinguish this apparent point from the ship it resembles.
        if (plot.ghost !== 'drfm' && plot.perRcs > 0 && (record.rcs === undefined || record.rcs > 0))
        {
            this._model.Add(eIdentityFeature.Size, detail);
            this._size = true;
        }
        if (look.Sensor === eTrackSource.Radar && context.receiver && plot.range > 0)
        {
            const set = plot.lock ? context.receiver.fireControl : context.receiver;
            const ratio = set.profileRange_km / plot.range;
            if (ratio > 1)
            {
                this.Inspect(look, detail * (1 - 1 / ratio ** 2));
                // One return establishes a reference. Subsequent independent returns expose detail.
                if (look.Time > this._profileAt)
                {
                    const precision = detail * (ratio ** 2 - 1);
                    this._profile = this._detail = true;
                    this._model.Add(eIdentityFeature.Profile, precision);
                    this._individual?.Add(eIdentityFeature.Profile, precision, look.Time);
                    if (IdentityCatalogue.Shared.Entries[this._index].category === eCategory.Debris)
                        this.ObserveOrigin(precision);
                }
                this._profileAt = Math.min(this._profileAt, look.Time);
            }
        }
    }

    /** Relative variance in source power combines the measured level and the error in squared distance. */
    private static LevelVariance(record: ContactRecord, plot: IBearingPlot, snr: number): number
    {
        if (!record.pos) return Infinity;
        const range = Math.hypot(record.pos.x - plot.origin.x, record.pos.y - plot.origin.y);
        return range > 0 ? 1 / snr + (2 * record.errAlong / range) ** 2 : Infinity;
    }

    private ReadInfrared(look: IObservation, plot: IBearingPlot, record: ContactRecord, rate: number, snr: number, weight: number): void
    {
        const interval = look.Cell.Revisit_s;
        const correlation = plot.correlation_s ?? 0;
        const independent = correlation > 0 ? Math.tanh(interval / (2 * correlation)) : 1;
        const resolved = IdentityFeatures.ReadsSpectrum(plot);
        if (resolved)
        {
            this.Inspect(look, weight);
            this._infrared = true;
            const group = IdentityFeatures.SpectrumGroup(plot.spectral);
            const compatible = IdentityCatalogue.Shared.Spectra.find(answer => answer.Value === group);
            const outlier = SensorTuning.classifier.epsilon.ir;
            const error = Math.max(outlier, Math.exp(-snr / SensorTuning.ir.spectralSnr));
            const step = rate * independent * Math.log((1 - error) / error);
            if (compatible && step > 0)
            {
                // Bound accumulated spectral log-odds at two independent outlier bounds so steady 1 Hz IR
                // cannot diverge to infinity and drown out contrary multi-sensor evidence.
                const cap = 2 * Math.log((1 - outlier) / outlier);
                const prev = this._spectrumEvidence[group] ?? 0;
                const next = prev + step;
                this._spectrumEvidence[group] = next;
                const delta = cap * (next / (cap + next) - prev / (cap + prev));
                if (delta > 0) this._model.Report(compatible.Indices, delta);
            }
        }
        if (resolved && record.pos && plot.spectral === eSpectralClass.Radiator)
        {
            const variance = SensorTuning.classifier.irSigma ** 2 + IdentityInference.LevelVariance(record, plot, snr);
            if (Number.isFinite(variance))
            {
                this._model.Add(eIdentityFeature.Heat, rate * independent / variance);
                this._detail = true;
            }
        }
        if (resolved && (plot.spectral === eSpectralClass.Ntr || plot.spectral === eSpectralClass.Fusion))
        {
            if (record.pos && plot.intensity)
            {
                const variance = IdentityInference.LevelVariance(record, plot, snr);
                if (Number.isFinite(variance))
                {
                    this._model.Add(eIdentityFeature.Plume, rate * independent / variance);
                    this._detail = true;
                }
            }
        }
    }

    private ReadRadio(look: IObservation, plot: IBearingPlot, record: ContactRecord, rate: number, snr: number, weight: number): void
    {
        if (plot.emitter === 'plume') return;
        if (!plot.params)
        {
            this._model.Add(eIdentityFeature.Radio, weight);
            return;
        }
        const kind = plot.emitter;
        const file = HullIdentification.Feature(kind);
        const channel = kind === eEmitterKind.Equipment ? eIdentityFeature.Line + ChannelPlan.ChannelOf(plot.params.carrier_GHz)
            : kind === eEmitterKind.Jammer ? eIdentityFeature.Jammer : file;
        if (channel === null)
        {
            this._model.Add(eIdentityFeature.Radio, weight);
            return;
        }
        this._firstRadio ??= channel;
        // A search set and its own interrogation can be heard together far beyond a useful view of the hull.
        if (channel !== this._firstRadio && (channel >= eIdentityFeature.Line || this._firstRadio >= eIdentityFeature.Line))
            this._detail = true;
        this._model.Add(channel, weight);
        if (channel >= eIdentityFeature.Line && record.pos)
        {
            const variance = (10 / Math.LN10) ** 2 * IdentityInference.LevelVariance(record, plot, snr);
            this._model.Add(channel + ChannelPlan.Channels, rate / variance);
        }
        if (file !== null && plot.params.prf_kHz > 0 && plot.params.sigma > 0)
            this._individual?.Add(file, rate / plot.params.sigma ** 2, look.Time);
    }

    /** A fragment's origin is a separate conditional question. No living hull file participates. */
    private ObserveOrigin(precision: number): void
    {
        if (!this._origin)
        {
            const catalogue = IdentityCatalogue.Shared;
            const sample = catalogue.IndexOf(eObjectKind.Ship, this._blueprintId);
            if (sample < 0) return;
            this._origin = new RivalEvidence(sample, catalogue.OriginPrior, catalogue.Row(sample), this._normal);
        }
        this._origin.Add(eIdentityFeature.Profile, precision);
    }

    /** Apparent size alone can suggest a family but cannot resolve a design or operator. */
    private get HasDetail(): boolean
    {
        return this._detail || this._infrared && this._firstRadio !== null
            || this._size && (this._infrared || this._firstRadio !== null);
    }

    public Review(context: IClassifierContext, released: boolean, needName: boolean): boolean
    {
        // A current reply already names the hull. Retain its readings for when the reply expires.
        const register = needName && this._project.Firm && this._individual?.NeedsReview(context.library);
        if (!this._received && !released) return register ? this._individual!.Review(context.library) : false;
        let changed = false;
        this._received = false;
        // Always integrate precision. Repeated passive samples share a CMS review. New channels,
        // position fixes and close profiles are published on their own pass.
        if (!released && !register && !this._immediate && !this._model.NewChannel && context.time < this._nextReview) return false;
        this._immediate = false;
        this._nextReview = context.time + SensorTuning.classifier.refresh_s;
        if (this._model.Review())
        {
            changed = true;
            this._category.Review(this._model);
            if (this._origin)
            {
                if (this._origin.Review()) this._project.Review(this._origin);
            }
            else if (this.HasDetail)
            {
                this._rate.Review(this._model);
                this._type.Review(this._model);
                this._project.Review(this._model);
            }
        }
        if (needName && this._project.Firm && this._individual?.Review(context.library)) changed = true;
        return changed;
    }

    /** A reply without a project can coexist with an independent, compatible estimate. */
    public CompleteStatement(record: ContactRecord, reply: IffReply): void
    {
        const project = this._project.Value;
        const rank = this._rate.Value;
        if (!project || !rank || this._category.Value !== eCategory.Vessel || this._type.Value !== reply.shipType) return;
        if (reply.rank && rank !== reply.rank) return;
        if (!IdentityCatalogue.Shared.Entries.some(h => h.ShipClass === project && h.rank === rank
            && h.ShipType === reply.shipType && (!h.side || h.side === reply.side))) return;
        record.rankGuess = rank;
        record.rankSure = !!reply.rank || this._rate.Firm;
        record.designGuess = project;
        record.designSure = record.rankSure && this._project.Firm;
    }

    /** The same category threshold applies before and after number allocation. */
    public PublishCategory(record: ContactRecord): number
    {
        const { show, firm, decoy_s } = SensorTuning.classifier;
        const candidateCategory = this._category.Value;
        // Apply the same test to every decoy hypothesis, including a mistaken one.
        const supportLimit = candidateCategory === eCategory.Decoy ? -Math.expm1(-this._examined_s / decoy_s) : 1;
        const category = supportLimit >= show ? candidateCategory : null;
        record.category = category ?? undefined;
        record.categorySure = supportLimit >= firm && this._category.Firm && (!this._size || this.HasDetail);
        return supportLimit;
    }

    public Publish(record: ContactRecord, observer: eSide): void
    {
        const { show, firm } = SensorTuning.classifier;
        const supportLimit = this.PublishCategory(record);
        const category = record.category;
        const vessel = category === eCategory.Vessel;
        record.rankGuess = vessel ? this._rate.Value ?? undefined : undefined;
        record.rankSure = vessel && record.categorySure && this._rate.Firm;
        const type = this._type.Value;
        const catalogue = IdentityCatalogue.Shared;
        const compatible = vessel && type && record.rankGuess && catalogue.Entries.some(h => h.rank === record.rankGuess && h.ShipType === type);
        record.classGuess = compatible ? SHIP_TYPES[type].name : undefined;
        record.classSure = !!compatible && record.rankSure && this._type.Firm;
        const project = this._project.Value;
        const design = compatible && project
            ? catalogue.Entries.find(h => h.ShipClass === project && h.ShipType === type && h.rank === record.rankGuess) : undefined;
        record.designGuess = design?.ShipClass;
        record.designSure = !!design && record.classSure && this._project.Firm;
        const name = this._individual;
        const match = name && record.designSure && catalogue.Entries[this._index].ShipClass === record.designGuess ? name : null;
        const hull = match ? this._project.Support * match.Support : 0;
        const candidate = match?.Name;
        // A tentative pennant can survive a shallow dip only while that same file
        // still outweighs all alternatives together. A tie reopens the question.
        const retained = !!candidate && record.hull === candidate;
        record.hull = candidate && (hull >= show || retained && hull > 1 - hull) ? candidate : undefined;
        record.hullSure = !!record.hull && this._profile && hull >= (retained && record.hullSure ? show : firm);
        record.hullObservedAt = record.hull ? match!.Last : undefined;
        const support = this._origin ? this._category.Support * this._project.Support : this._project.Support;
        if (category === eCategory.Debris && record.categorySure && this._origin && project && support >= show)
        {
            record.designGuess = project;
            record.designSure = this._project.Firm && support >= firm;
        }
        // An early guess at the project is no ground to call a ship an enemy. Its type has to be settled first.
        // A public project says nothing about its current operator. A matching individual file
        // can name one. A measured fleet mode is evidence of traffic, never authentication.
        const restricted = record.classSure ? design?.side : undefined;
        const licence = !!restricted && record.designSure && catalogue.Exclusive(restricted, this._model,
            this._disputed && restricted === this._lastOperator);
        if (licence) this._lastOperator = restricted;
        this._disputed = !licence && this._lastOperator !== undefined;
        record.idSide = record.hull?.side ?? restricted ?? (vessel && this.HasDetail ? EmitterCatalogue.RadioHint(record.emitters) : undefined);
        record.sideSure = record.hullSure || licence && restricted === record.idSide;
        record.posterior = { category: Math.min(supportLimit, this._category.Support), rank: this._rate.Support, shipType: this._type.Support,
            side: restricted ? support : record.hull ? hull : 0, design: support, hull };
        record.identity = IdentityInference.Verdict(observer, record);
    }

    public static Verdict(observer: eSide, record: ContactRecord): eStandardIdentity
    {
        return ContactAffiliation.Estimate(observer, record.idSide, record.sideSure);
    }

    public Clone(): IdentityInference
    {
        return new IdentityInference(this);
    }
}
