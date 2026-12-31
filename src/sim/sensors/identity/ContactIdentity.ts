import { ContactAffiliation } from '../picture/ContactAffiliation';
import { Transponder } from '../../comms/Transponder';
import { eSide } from '../../ship/enums';
import { SHIP_TYPES, type IffReply } from '../../ship/registry';
import { EmitterCatalogue } from './EmitterCatalogue';
import { eAssessment, eStandardIdentity, eCategory, eEmitterKind, eTrackSource, eTrackStatus } from '../enums';
import type { IObservation } from '../Observation';
import type { ContactRecord } from '../picture/ContactRecord';
import { SensorTuning } from '../SensorTuning';
import { ContactDisclosure, type IConfirmedIdentity, type Registration } from './ContactDisclosure';
import { IdentityInference } from './IdentityInference';
import type { IEmitterParams } from '../signals/Emission';
import type { IRadarBlueprint } from '../catalog/RadarBlueprints';

/** One entry of the hull library: a hull's identity and its emitters as intelligence recorded them. */
export interface IHullFile
{
    /** Private match input for observed profiles. */
    source?: number;
    reply: IffReply;
    blueprintId: string;
    emitters: readonly { kind: eEmitterKind; params: IEmitterParams }[];
}

/** What the classifier needs besides the track: whose CMS this is, and its hull library. */
export interface IClassifierContext
{
    side: eSide;
    library: readonly IHullFile[];
    time: number;
    /** Observer processing capacity for new measurements only. */
    creditRate?: number;
    seed?: number;
    receiver?: IRadarBlueprint;
}

export interface IIdentityPosterior
{
    readonly category: number;
    readonly rank: number;
    readonly shipType: number;
    readonly side: number;
    readonly design: number;
    readonly hull: number;
}

/** Shared by both pictures. An observation belongs to its receiving history, never a borrowed number. */
export class ContactIdentity
{
    private readonly _pending: IObservation[] = [];
    private _through = -Infinity;
    private _inference: IdentityInference | null = null;
    private _learned?: IConfirmedIdentity;
    private _confirmed?: IConfirmedIdentity;
    private _preliminary = false;
    private _statement: IffReply | null = null;
    private _authenticated = false;
    /** A wreck may have lost all of the features that identified its former hull. */
    private _formerHull?: Pick<ContactRecord, 'rankGuess' | 'rankSure' | 'classGuess' | 'classSure' | 'designGuess' | 'designSure'
        | 'hull' | 'hullSure' | 'hullObservedAt' | 'idSide' | 'sideSure' | 'identity'>;
    /** The operator last shown for this subject. A later doubt about its project does not take it back. */
    private _operator?: eSide;
    private _handoff?: Pick<ContactRecord, 'rankGuess' | 'classGuess' | 'designGuess' | 'idSide' | 'pennantGuess'>;

    public constructor(private readonly _record: ContactRecord)
    {
    }

    public get Posterior(): IIdentityPosterior | undefined
    {
        return this._record.posterior;
    }

    public Observe(look: IObservation): void
    {
        if (!look.Detected || !look.Plot || look.Time <= this._through) return;
        // Tentative histories may not have a number or a review yet.
        const pending = this._pending;
        if (pending.length && pending[0].Time < look.Time) pending.length = 0;
        if (pending.length && pending.includes(look)) return;
        pending.push(look);
    }

    /** A continuous lock can suggest a pennant. It transfers no name, reply or confidence. */
    public FollowEcho(previous: ContactRecord): void
    {
        if (previous.category !== eCategory.Vessel) return;
        const { rankGuess, classGuess, designGuess, idSide } = previous;
        const claim = previous.claim;
        const current = claim && Transponder.IsCurrent(claim.time, previous.publishedAt) ? claim.reply : undefined;
        const pennantGuess = (previous.iff ?? current ?? previous.lastIff ?? previous.hull)?.pennant ?? previous.pennantGuess;
        this._handoff = { rankGuess, classGuess, designGuess, idSide, pennantGuess };
    }

    public HearClaim(reply: IffReply, time: number): void
    {
        if (time > (this._record.claim?.time ?? -Infinity)) this._record.claim = { reply: { ...reply }, time };
    }

    /** The same subject has returned. A new echo needs its own proof of identity. */
    public Reacquire(): void
    {
        const declared = this._statement || this._handoff;
        this.WithdrawReply();
        if (!declared) return;
        // The next review republishes the retained evidence before applying any new reply.
        this.Clear();
        this._record.identity = eStandardIdentity.Pending;
        this._record.clues = this.Clues(null);
    }

    /** The track number can survive a broken association. The reply and its authority cannot. */
    public BreakAssociation(): void
    {
        this._inference = null;
        this._learned = this._confirmed = undefined;
        this._formerHull = undefined;
        this._preliminary = false;
        this.WithdrawReply();
        this.Clear();
        // A split can be published between review ticks. The old reply leaves every field together.
        this._record.clues = this.Clues(null);
    }

    private WithdrawReply(): void
    {
        const r = this._record;
        r.iff = r.lastIff = r.claim = r.replyAt = undefined;
        this._authenticated = false;
        this._statement = null;
        this._handoff = undefined;
        this._operator = undefined;
    }

    /** Debit the same pending measurements once. Leave the operator and any identification call for admission. */
    public Preview(context: IClassifierContext): void
    {
        if (context.time <= this._through || !this._pending.length) return;
        if (this._record.nContacts === 1 && (context.creditRate ?? 1) > 0 && this.Integrate(context, true))
        {
            this._preliminary = true;
            this._inference!.Review(context, false, false);
            this._inference!.PublishCategory(this._record);
        }
        this._pending.length = 0;
        this._through = context.time;
    }

    public Update(context: IClassifierContext, registration?: Registration): void
    {
        const r = this._record;
        if (r.assessment === eAssessment.Kia)
        {
            this._pending.length = 0;
            return;
        }
        if (this._preliminary)
        {
            // Only a published ordnance hypothesis continues into the numbered threat row.
            // The defence review grants no extra ship identification time before admission.
            if (r.category !== eCategory.Ordnance)
            {
                this._inference = null;
                r.category = r.categorySure = undefined;
            }
            this._preliminary = false;
        }
        if (r.iff) r.claim = undefined;
        const current = r.iff ?? (r.claim && Transponder.IsCurrent(r.claim.time, context.time) ? r.claim.reply : null);
        if (current && r.lastIff && !ContactIdentity.SameShip(current, r.lastIff)) r.lastIff = undefined;
        this.Review(context, current, registration);
        this.ResolveCasualty();
        r.clues = this.Clues(current);
    }

    private RememberHull(): void
    {
        const r = this._record;
        if (r.category !== eCategory.Vessel || !r.idSide || !r.sideSure && !r.assessment) return;
        const { rankGuess, rankSure, classGuess, classSure, designGuess, designSure, hull, hullSure,
            hullObservedAt, idSide, sideSure, identity } = r;
        this._formerHull = { rankGuess, rankSure, classGuess, classSure, designGuess, designSure, hull, hullSure,
            hullObservedAt, idSide, sideSure, identity };
    }

    private ResolveCasualty(): void
    {
        const r = this._record;
        r.inert = !!r.categorySure && (r.category === eCategory.Decoy || r.category === eCategory.Rock || r.category === eCategory.Debris);
        r.wreck = r.inert && r.category === eCategory.Debris && !!this._formerHull;
        if (r.wreck) Object.assign(r, this._formerHull);
        else if (r.inert) r.assessment = r.hitAt = r.miaAt = undefined;
    }

    private static SameShip(a: IffReply, b: IffReply): boolean
    {
        return a.side === b.side && a.pennant === b.pennant && a.name === b.name && a.shipType === b.shipType;
    }

    private Review(context: IClassifierContext, current: IffReply | null, registration?: Registration): void
    {
        const r = this._record;
        const live = r.status !== eTrackStatus.Lost && r.status !== eTrackStatus.Tentative;
        const observed = live && this._pending.length > 0 && r.nContacts === 1
            && (context.creditRate ?? 1) > 0 && this.Integrate(context);
        const previous = this._confirmed;
        if (observed && registration)
            this._confirmed = ContactDisclosure.Confirm(previous, r, this._pending, context.time, registration);
        this._pending.length = 0;
        this._through = Math.max(this._through, context.time);
        // A declaration once accepted stays with the subject. Its validity on the air is another matter.
        const reported = r.claim && r.claim.time === r.navigationAt ? r.claim.reply : null;
        const statement = current ?? r.lastIff ?? reported ?? this._statement;
        if (!live)
        {
            if (r.status === eTrackStatus.Tentative || this._statement && !statement || this._handoff)
            {
                this._handoff = undefined;
                this.Clear();
                this._statement = null;
                this._authenticated = false;
                if (r.status === eTrackStatus.Tentative) r.identity = eStandardIdentity.Pending;
            }
            return;
        }

        // A silent interval cannot turn readings taken before a reply into fresh evidence against it.
        const prior = this._statement;
        if (!current && statement && statement === prior && !observed) return;
        const same = !!prior && !!statement && ContactIdentity.SameShip(prior, statement);
        const authenticated = !!r.iff && !r.iff.publicOnly || !!r.lastIff && same && this._authenticated;
        const different = statement !== prior && (!same || prior?.shipClass !== statement?.shipClass || prior?.rank !== statement?.rank);
        const released = !!prior && (!statement || !!prior.shipClass && !statement.shipClass);
        const signed = r.iff && !r.iff.publicOnly;
        const changed = !(signed && current?.shipClass) && this._inference?.Review(context, released, !signed);
        const refresh = different || authenticated !== this._authenticated || !r.identity || r.identity === eStandardIdentity.Pending;
        this._statement = statement;
        this._authenticated = authenticated;
        if (refresh || changed || this._handoff || previous !== this._confirmed)
        {
            r.pennantGuess = undefined;
            if (this._inference) this._inference.Publish(r, context.side);
            else this.Clear();
            this.ApplyHandoff(context.side);
            const previousHull = this._learned?.Individual;
            const renewed = previousHull && r.hullSure && r.hull && ContactIdentity.SameShip(previousHull, r.hull);
            if (this._learned && !renewed) ContactDisclosure.Apply(this._learned, r, context.side);
            if (this._confirmed) ContactDisclosure.Apply(this._confirmed, r, context.side);
            this._learned = ContactDisclosure.Remember(r);
            this.KeepOperator(context.side);
            if (statement)
            {
                if (!signed && this.Contradicts(statement, same))
                {
                    // The intercept remains in the clues. No consumer may present it as the name.
                    r.iff = r.lastIff = r.claim = undefined;
                    this._statement = null;
                    this._authenticated = false;
                }
                else this.Statement(statement, context.side);
            }
        }
        r.classifiedThrough = r.lastUpdate;
    }

    /** Affiliation only grows firmer. Another operator may replace the one shown, the lack of one may not. */
    private KeepOperator(observer: eSide): void
    {
        const r = this._record;
        if (r.idSide === undefined && this._operator !== undefined && r.category === eCategory.Vessel)
        {
            r.idSide = this._operator;
            r.identity = ContactAffiliation.Estimate(observer, r.idSide, r.sideSure = false);
        }
        this._operator = r.idSide;
    }

    /** Whether what the CMS found out for itself refutes a statement. One already accepted yields only to a hard fact. */
    private Contradicts(reply: IffReply, accepted: boolean): boolean
    {
        const r = this._record;
        const registered = this._confirmed?.Individual;
        if (r.category === eCategory.Decoy || r.categorySure && r.category !== eCategory.Vessel
            || registered && !ContactIdentity.SameShip(registered, reply)) return true;
        // A match with a file or a model, however good, cannot revoke what this source has said of itself.
        if (this._authenticated || accepted) return false;
        if (r.hullSure && r.hull && !ContactIdentity.SameShip(r.hull, reply) || r.sideSure && r.idSide !== reply.side) return true;
        return !!r.rankSure && !!reply.rank && reply.rank !== r.rankGuess
            || !!r.classSure && r.classGuess !== SHIP_TYPES[reply.shipType].name
            || !!r.designSure && !!reply.shipClass && reply.shipClass !== r.designGuess;
    }

    private ApplyHandoff(observer: eSide): void
    {
        if (!this._handoff) return;
        const r = this._record;
        // Confirming "vessel" supports a handoff. A contradictory category or rank,
        // an independent type assessment or an operator ends the borrowed hypothesis.
        const compatible = r.category === eCategory.Vessel || !r.categorySure && r.category !== eCategory.Decoy;
        if (r.pos && r.status === eTrackStatus.Confirmed && compatible
            && (!r.rankSure || r.rankGuess === this._handoff.rankGuess) && !r.classGuess && !r.idSide)
        {
            r.category = eCategory.Vessel;
            r.rankGuess = this._handoff.rankGuess ?? r.rankGuess;
            r.classGuess = this._handoff.classGuess;
            r.designGuess = this._handoff.designGuess;
            r.idSide = this._handoff.idSide;
            r.pennantGuess = this._handoff.pennantGuess;
            r.classSure = r.designSure = r.sideSure = false;
            r.identity = IdentityInference.Verdict(observer, r);
        }
        else this._handoff = undefined;
    }

    private Integrate(context: IClassifierContext, preliminary = false): boolean
    {
        let integrated = false;
        for (const look of this._pending)
        {
            if (look.Time !== context.time || !look.Profile) continue;
            if (!preliminary && !this._record.pos && (look.Sensor === eTrackSource.Radar || look.Sensor === eTrackSource.Passive)) continue;
            const { Unit, Index, Origin } = look.Profile;
            if (!this._inference?.IsSample(Unit, Index, Origin))
            {
                this.RememberHull();
                this._learned = this._confirmed = this._operator = undefined;
                this._inference = new IdentityInference(Unit, Index, Origin, context.seed ?? 0, this._record.reference);
            }
            this._inference.Observe(look, this._record, context);
            integrated = true;
        }
        return integrated;
    }

    private Clear(): void
    {
        const r = this._record;
        r.category = r.classGuess = r.designGuess = r.rankGuess = r.idSide = r.hull = r.pennantGuess = undefined;
        r.categorySure = r.rankSure = r.classSure = r.designSure = r.sideSure = r.hullSure = r.inert = false;
        r.hullObservedAt = r.posterior = undefined;
        r.identity = eStandardIdentity.Unknown;
    }

    private Statement(reply: IffReply, observer: eSide): void
    {
        const r = this._record;
        r.category = eCategory.Vessel;
        r.categorySure = true;
        const facts = this._learned;
        r.rankGuess = reply.rank ?? (this._authenticated ? undefined : facts?.Rank);
        r.rankSure = r.rankGuess !== undefined;
        r.classGuess = SHIP_TYPES[reply.shipType].name;
        r.classSure = true;
        r.designGuess = reply.shipClass;
        r.designSure = !!reply.shipClass;
        if (!reply.shipClass)
        {
            if (facts?.Project && facts.Type === r.classGuess && (!reply.rank || reply.rank === facts.Rank))
            {
                r.rankGuess = facts.Rank;
                r.rankSure = true;
                r.designGuess = facts.Project;
                r.designSure = true;
            }
            else this._inference?.CompleteStatement(r, reply);
        }
        if (!r.hull || !ContactIdentity.SameShip(r.hull, reply))
        {
            r.hull = r.hullObservedAt = undefined;
            r.hullSure = false;
        }
        r.posterior = undefined;
        r.inert = false;
        r.idSide = reply.side;
        r.sideSure = true;
        // A public message alone can suggest a friend. It cannot establish one.
        r.identity = ContactAffiliation.Declared(observer, reply.side, this._authenticated);
    }

    /** The card's evidence lines: what each channel measured, and what the source said of itself. */
    private Clues(statement: IffReply | null): string[] | undefined
    {
        const r = this._record;
        if (r.status === eTrackStatus.Tentative || this._through === -Infinity) return undefined;
        const lines: string[] = [];
        if (r.pos && r.rcs && r.rcs > 0) lines.push(`RCS ${r.rcs.toFixed(2)} / ${Math.ceil(r.rcsLooks ?? 0)} looks`);
        if (r.accel) lines.push(`ACCEL ≥ ${(r.accel * 1_000).toFixed(1)} m/s²`);
        if (r.irReceived && this._through - (r.sourceSeen[eTrackSource.Infrared] ?? -Infinity) <= SensorTuning.ir.smoothing_s)
            lines.push(this._through - (r.plumeAt ?? -Infinity) <= SensorTuning.ir.smoothing_s ? 'IR hot spectrum' : 'IR heat');
        if (r.emitters) for (const estimate of r.emitters) lines.push(EmitterCatalogue.Describe(estimate));
        if (statement) lines.push(`${r.iff && !r.iff.publicOnly ? 'IFF' : 'XPDR'} ${statement.pennant} ${statement.side.toUpperCase()}`);
        else if (r.iff === null) lines.push('IFF no reply');
        if (r.hull) lines.push(`${this._confirmed?.Individual ? 'ID' : 'FINGERPRINT'} ${r.hull.pennant} ${r.hull.name}`);
        if (this._through - (r.emitterSeen?.[eEmitterKind.FireControl] ?? -Infinity) <= 2 * SensorTuning.esm.update_s)
            lines.push('FCR ON US');
        return lines;
    }

    public CopyFrom(other: ContactIdentity): void
    {
        this._through = other._through;
        this._preliminary = other._preliminary;
        // Review uses reply identity to tell a remembered statement from new testimony during a silent pass.
        const prior = other._statement;
        if (prior && prior === other._record.lastIff) this._statement = this._record.lastIff!;
        else if (prior && prior === other._record.iff) this._statement = this._record.iff!;
        else if (prior && prior === other._record.claim?.reply) this._statement = this._record.claim!.reply;
        else this._statement = structuredClone(prior);
        this._authenticated = other._authenticated;
        this._operator = other._operator;
        this._handoff = structuredClone(other._handoff);
        this._formerHull = structuredClone(other._formerHull);
        this._learned = structuredClone(other._learned);
        this._confirmed = structuredClone(other._confirmed);
        this._inference = other._inference?.Clone() ?? null;
        this._pending.splice(0, this._pending.length, ...structuredClone(other._pending));
    }

}
