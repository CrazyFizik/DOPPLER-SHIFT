import { eRelation, eSide, eStandardIdentity } from '../../ship/enums';
import { eAffiliation } from '../enums';
import type { BridgeContact } from './ContactRecord';

export type AffiliationSource = Pick<BridgeContact, 'identity' | 'idSide' | 'sideSure' | 'inert' | 'iff' | 'lastIff'>
    & { readonly hostileAction?: boolean };

/** One assessment for reports, both cards, the plot and the captain. Only Verdict identifies an operator. */
export class ContactAffiliation
{
    public readonly Side?: eAffiliation;
    public readonly Verdict?: eAffiliation;
    public readonly Relation: eRelation = eRelation.Unknown;

    public constructor(track: AffiliationSource, observer: eSide)
    {
        if (track.inert) return;
        const identity = track.identity;
        // A partial report may contain only a reply. A reviewed track owns its decision even after silence.
        const reply = identity === undefined ? track.iff ?? track.lastIff : undefined;
        const side = reply?.side ?? track.idSide;
        if (identity === eStandardIdentity.Neutral || side === eSide.Neutral)
        {
            this.Side = eAffiliation.Neutral;
            if (identity === eStandardIdentity.Neutral || reply) this.Verdict = this.Side;
        }
        else if (identity === eStandardIdentity.Friend || identity === eStandardIdentity.AssumedFriend)
        {
            this.Side = eAffiliation.Friend;
            if (identity === eStandardIdentity.Friend) this.Verdict = this.Side;
        }
        else if (side && observer !== eSide.Neutral)
        {
            this.Side = side === observer ? eAffiliation.Friend : eAffiliation.Enemy;
            const confirmed = identity === eStandardIdentity.Hostile && track.sideSure !== false;
            if (reply && !reply.publicOnly || this.Side === eAffiliation.Enemy && (reply || confirmed)) this.Verdict = this.Side;
        }
        // A present, attributed attack permits self-defence. It supplies no flag or permanent report.
        if (this.Verdict === eAffiliation.Friend) this.Relation = eRelation.Friendly;
        else if (this.Verdict === eAffiliation.Neutral) this.Relation = eRelation.Neutral;
        else if (this.Verdict === eAffiliation.Enemy || track.hostileAction) this.Relation = eRelation.Hostile;
        else if (observer === eSide.Neutral && side) this.Relation = eRelation.Neutral;
    }
}
