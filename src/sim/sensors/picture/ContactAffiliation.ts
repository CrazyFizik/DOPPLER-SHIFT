import { eSide } from '../../ship/enums';
import { eStandardIdentity } from '../enums';
import type { BridgeContact } from './ContactRecord';

export type AffiliationSource = Pick<BridgeContact, 'identity' | 'idSide' | 'sideSure' | 'inert' | 'iff' | 'lastIff'>
    & { readonly hostileAction?: boolean };

/** One operator estimate for both cards, the captain and defence. An attack is a separate observation. */
export class ContactAffiliation
{
    /** Observed operator estimate. A current attack never rewrites the CMS evidence. */
    public readonly Operator: eStandardIdentity;
    /** Current tactical reading for the observer, including an attributed attack. */
    public readonly Tactical: eStandardIdentity;

    public constructor(track: AffiliationSource, observer: eSide)
    {
        this.Operator = ContactAffiliation.Read(track, observer);
        this.Tactical = track.hostileAction && this.Operator !== eStandardIdentity.Friend ? eStandardIdentity.Hostile : this.Operator;
    }

    /** An identification report needs firm operator evidence, even during an attributed attack. */
    public get Verdict(): eStandardIdentity | undefined { return ContactAffiliation.Confirmed(this.Operator); }

    public static Confirmed(value: eStandardIdentity): eStandardIdentity | undefined
    {
        if (value === eStandardIdentity.Friend || value === eStandardIdentity.Neutral || value === eStandardIdentity.Hostile) return value;
        return undefined;
    }

    /** Only an authenticated reply establishes a friend. A public statement can identify an opponent. */
    public static Declared(observer: eSide, operator: eSide, authenticated: boolean): eStandardIdentity
    {
        if (operator === observer && observer !== eSide.Neutral && authenticated) return eStandardIdentity.Friend;
        return ContactAffiliation.Estimate(observer, operator, true);
    }

    public static Estimate(observer: eSide, operator?: eSide, firm = false): eStandardIdentity
    {
        if (operator === undefined) return eStandardIdentity.Unknown;
        if (operator === eSide.Neutral) return firm ? eStandardIdentity.Neutral : eStandardIdentity.Unknown;
        if (observer === eSide.Neutral) return eStandardIdentity.Unknown;
        if (operator === observer) return eStandardIdentity.AssumedFriend;
        return firm ? eStandardIdentity.Hostile : eStandardIdentity.Suspect;
    }

    private static Read(track: AffiliationSource, observer: eSide): eStandardIdentity
    {
        if (track.inert || track.identity === eStandardIdentity.Pending) return eStandardIdentity.Unknown;
        if (track.identity === undefined)
        {
            const reply = track.iff ?? track.lastIff;
            if (reply) return ContactAffiliation.Declared(observer, reply.side, !reply.publicOnly);
        }
        if (track.identity && track.identity !== eStandardIdentity.Unknown) return track.identity;
        return ContactAffiliation.Estimate(observer, track.idSide, track.sideSure);
    }
}
