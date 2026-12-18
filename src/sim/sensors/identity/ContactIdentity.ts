import { Transponder } from '../../comms/Transponder';
import { eSide, eStandardIdentity } from '../../ship/enums';
import { SHIP_TYPES, type IffReply } from '../../ship/registry';
import { describeEmitter, type ClassifierContext, type IdentityPosterior } from '../classifier';
import { eCategory, eEmitterKind, eObjectKind, eTrackSource, eTrackStatus } from '../enums';
import type { Look } from '../Look';
import type { ContactRecord } from '../picture/ContactRecord';
import { SENSOR_TUNING } from '../tuning';
import { IdentityCatalogue } from './IdentityCatalogue';
import { IdentityInference } from './IdentityInference';

/** Shared by both pictures. An observation belongs to its receiving history, never a borrowed number. */
export class ContactIdentity
{
    private readonly _pending: Look[] = [];
    private _through = -Infinity;
    private _inference: IdentityInference | null = null;
    private _statement: IffReply | null = null;
    private _authenticated = false;
    private _handoff?: Pick<ContactRecord, 'rankGuess' | 'classGuess' | 'designGuess' | 'idSide' | 'pennantGuess'>;

    public constructor(private readonly _record: ContactRecord)
    {
    }

    public get Posterior(): IdentityPosterior | undefined
    {
        return this._record.posterior;
    }

    public Observe(look: Look): void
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

    /** The track number can survive a broken association. The reply and its authority cannot. */
    public BreakAssociation(): void
    {
        const r = this._record;
        if (!this._statement && !this._handoff && !r.lastIff && !r.claim && !r.iff) return;
        r.iff = r.lastIff = r.claim = r.replyAt = undefined;
        this._statement = null;
        this._authenticated = false;
        this._handoff = undefined;
        this.Clear();
        // A split can be published between review ticks. The old reply leaves every field together.
        r.clues = this.Clues(null);
    }

    public Update(context: ClassifierContext): void
    {
        const r = this._record;
        if (r.iff) r.claim = undefined;
        const current = r.iff ?? (r.claim && Transponder.IsCurrent(r.claim.time, context.time) ? r.claim.reply : null);
        if (current && r.lastIff && !ContactIdentity.SameShip(current, r.lastIff)) r.lastIff = undefined;
        this.Review(context, current);
        r.clues = this.Clues(current);
    }

    private static SameShip(a: IffReply, b: IffReply): boolean
    {
        return a.side === b.side && a.pennant === b.pennant && a.name === b.name && a.shipType === b.shipType;
    }

    private Review(context: ClassifierContext, current: IffReply | null): void
    {
        const r = this._record;
        const live = r.status !== eTrackStatus.Lost && r.status !== eTrackStatus.Tentative;
        const observed = live && this._pending.length > 0 && r.nContacts === 1
            && (context.creditRate ?? 1) > 0 && this.Integrate(context);
        this._pending.length = 0;
        this._through = Math.max(this._through, context.time);
        const statement = current ?? r.lastIff ?? null;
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
        const changed = !current?.shipClass && this._inference?.Review(context, released, !current);
        const refresh = different || authenticated !== this._authenticated || !r.identity || r.identity === eStandardIdentity.Pending;
        this._statement = statement;
        this._authenticated = authenticated;
        if (refresh || changed || this._handoff)
        {
            r.pennantGuess = undefined;
            if (current) this.Statement(current, context.side);
            else
            {
                if (this._inference) this._inference.Publish(r, context.side);
                else this.Clear();
                if (r.lastIff)
                {
                    if (this.Contradicts(r.lastIff))
                    {
                        r.lastIff = r.claim = undefined;
                        this._statement = null;
                        this._authenticated = false;
                    }
                    else this.Statement(r.lastIff, context.side);
                }
            }
            this.ApplyHandoff(context.side);
        }
        r.classifiedThrough = r.lastUpdate;
    }

    private Contradicts(reply: IffReply): boolean
    {
        const r = this._record;
        return r.category === eCategory.Decoy || !!r.categorySure && r.category !== eCategory.Vessel
            || !!r.hullSure && !!r.hull && !ContactIdentity.SameShip(r.hull, reply)
            || !!r.sideSure && r.idSide !== reply.side;
    }

    private ApplyHandoff(observer: eSide): void
    {
        if (!this._handoff) return;
        const r = this._record;
        if (r.pos && r.status === eTrackStatus.Confirmed && !r.categorySure
            && !r.classGuess && !r.idSide && r.category !== eCategory.Decoy)
        {
            // Apparent size alone cannot overturn continuity. A competing identification can.
            r.category = eCategory.Vessel;
            r.rankGuess = this._handoff.rankGuess;
            r.classGuess = this._handoff.classGuess;
            r.designGuess = this._handoff.designGuess;
            r.idSide = this._handoff.idSide;
            r.pennantGuess = this._handoff.pennantGuess;
            r.categorySure = r.rankSure = r.classSure = r.designSure = r.sideSure = false;
            r.identity = IdentityInference.Verdict(observer, r);
        }
        else this._handoff = undefined;
    }

    private Integrate(context: ClassifierContext): boolean
    {
        let last: number | null = null;
        let inference: IdentityInference | null = null;
        for (const look of this._pending)
        {
            if (look.Time !== context.time || look.Source === null) continue;
            // A bearing can own a tentative echo before it owns a position. Wait for the ranged channel.
            if (!this._record.pos && (look.Sensor === eTrackSource.Radar || look.Sensor === eTrackSource.Passive)) continue;
            if (look.Source !== last)
            {
                const sample = context.samples?.get(look.Source);
                const catalogue = IdentityCatalogue.Shared;
                const image = look.Plot && 'amplitude' in look.Plot && look.Plot.ghost === 'drfm';
                const index = sample ? catalogue.IndexOf(sample.wreck ? eObjectKind.Debris : sample.kind, sample.blueprintId)
                    : image ? catalogue.RadarDecoy : -1;
                if (index < 0) continue;
                if (!this._inference?.IsSample(look.Source, index, sample?.blueprintId))
                    this._inference = new IdentityInference(look.Source, index, sample?.blueprintId, context.seed ?? 0, this._record.reference);
                last = look.Source;
                inference = this._inference;
            }
            inference!.Observe(look, this._record, context);
        }
        return inference !== null;
    }

    private static KnownSide(side: eSide, observer: eSide): eStandardIdentity
    {
        if (side === eSide.Neutral) return eStandardIdentity.Neutral;
        if (side === observer) return eStandardIdentity.Friend;
        return observer === eSide.Neutral ? eStandardIdentity.Unknown : eStandardIdentity.Hostile;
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
        r.rankGuess = reply.rank;
        r.rankSure = reply.rank !== undefined;
        r.classGuess = SHIP_TYPES[reply.shipType].name;
        r.classSure = true;
        r.designGuess = reply.shipClass;
        r.designSure = !!reply.shipClass;
        if (!reply.shipClass) this._inference?.CompleteStatement(r, reply);
        r.hull = r.hullObservedAt = r.posterior = undefined;
        r.hullSure = false;
        r.inert = false;
        r.idSide = reply.side;
        r.sideSure = true;
        // A public message alone can suggest a friend. It cannot establish one.
        r.identity = !this._authenticated && reply.side === observer && observer !== eSide.Neutral
            ? eStandardIdentity.AssumedFriend : ContactIdentity.KnownSide(reply.side, observer);
    }

    /** The card's evidence lines: what each channel measured, and what the source said of itself. */
    private Clues(statement: IffReply | null): string[] | undefined
    {
        const r = this._record;
        if (r.status === eTrackStatus.Tentative || this._through === -Infinity) return undefined;
        const lines: string[] = [];
        if (r.pos && r.rcs && r.rcs > 0) lines.push(`RCS ${r.rcs.toFixed(2)} / ${r.rcsLooks} looks`);
        if (r.accel) lines.push(`ACCEL ≥ ${(r.accel * 1_000).toFixed(1)} m/s²`);
        if (r.irReceived && this._through - (r.sourceSeen[eTrackSource.Infrared] ?? -Infinity) <= SENSOR_TUNING.ir.smoothing_s)
            lines.push(this._through - (r.plumeAt ?? -Infinity) <= SENSOR_TUNING.ir.smoothing_s ? 'IR drive' : 'IR heat');
        if (r.emitters) for (const estimate of r.emitters) lines.push(describeEmitter(estimate));
        if (statement) lines.push(`${r.iff && !r.iff.publicOnly ? 'IFF' : 'XPDR'} ${statement.pennant} ${statement.side.toUpperCase()}`);
        else if (r.iff === null) lines.push('IFF no reply');
        if (r.hull) lines.push(`FINGERPRINT ${r.hull.pennant} ${r.hull.name}`);
        if (this._through - (r.emitterSeen?.[eEmitterKind.FireControl] ?? -Infinity) <= 2 * SENSOR_TUNING.esm.update_s)
            lines.push('FCR ON US');
        return lines;
    }
}
