import { ContactAffiliation } from './ContactAffiliation';
import { eStandardIdentity, eContactCall, eTrackStatus } from '../enums';
import { eSide } from '../../ship/enums';
import { SHIP_TYPES } from '../../ship/registry';
import { angleOf, sub, type Vec2 } from '../../vec';
import { reportCombat, type BridgeReports, type CombatDetail } from '../../weapons/reports/combatReport';
import type { BridgeContact } from './ContactRecord';

type Call = Omit<Extract<CombatDetail, { kind: 'contact' }>, 'kind' | 'track' | 'reference'>;

/** The presence of a public number can outlive the facts stated about a shared row. */
export class ContactCalls
{
    private _presence = { Announced: false, Lost: false };
    private _classified?: string;
    private _identified?: ContactAffiliation['Verdict'];

    /** Borrow a number without repeating NEW. Subsequent shared labels stay with the group. */
    public Fork(): ContactCalls
    {
        const group = new ContactCalls();
        group._presence = this._presence;
        group._classified = this._classified;
        group._identified = this._identified;
        return group;
    }

    public Update(track: BridgeContact, observer: eSide, origin: Vec2, time: number, reports: BridgeReports, shipId: number): void
    {
        if (track.status === eTrackStatus.Tentative) return;
        const emit = (detail: Call): void =>
        {
            reportCombat(reports, shipId, time, { kind: 'contact', track: track.number, reference: track.reference, ...detail });
        };
        if (track.status === eTrackStatus.Lost)
        {
            if (this._presence.Announced && !this._presence.Lost) emit({ call: eContactCall.Lost });
            this._presence.Lost = this._presence.Announced;
            return;
        }
        if (track.status !== eTrackStatus.Confirmed) return;
        const label = track.classSure && track.classGuess !== this._classified ? track.classGuess : undefined;
        const reading = new ContactAffiliation(track, observer);
        const identified = reading.Verdict !== undefined && reading.Verdict !== this._identified;
        // Adjacent calls are independent unless the same fresh declaration supplied both new facts.
        const fromStatement = label && identified && ContactCalls.Declared(track, observer, time) ? true : undefined;
        if (!this._presence.Announced)
        {
            this._presence.Announced = true;
            const bearing = track.pos ? angleOf(sub(track.pos, origin)) : track.bearing;
            emit({ call: eContactCall.New, bearing, fromStatement });
        }
        else if (this._presence.Lost)
        {
            this._presence.Lost = false;
            emit({ call: eContactCall.Recovered });
        }
        if (label)
        {
            this._classified = label;
            emit({ call: eContactCall.Classified, label, fromStatement });
        }
        if (identified)
        {
            this._identified = reading.Verdict;
            emit({ call: eContactCall.Identified, identity: reading.Verdict, fromStatement });
        }
    }

    private static Declared(track: BridgeContact, observer: eSide, time: number): boolean
    {
        if (track.unresolvedBearing) return false;
        const reply = track.iff ? track.replyAt === time ? track.iff : undefined
            : track.claim?.time === time ? track.claim.reply : undefined;
        if (!reply || !reply.name || !reply.pennant || track.idSide !== reply.side
            || SHIP_TYPES[reply.shipType].name !== track.classGuess) return false;
        if (track.identity === eStandardIdentity.Friend) return !!track.iff && reply.side === observer;
        return track.identity === eStandardIdentity.Neutral && reply.side === eSide.Neutral;
    }

    /** Borrowed numbers share one announcement latch within a branch. */
    public Clone(presences: WeakMap<object, ContactCalls>): ContactCalls
    {
        const owner = presences.get(this._presence);
        const copy = owner ? owner.Fork() : new ContactCalls();
        if (!owner)
        {
            Object.assign(copy._presence, this._presence);
            presences.set(this._presence, copy);
        }
        copy._classified = this._classified;
        copy._identified = this._identified;
        return copy;
    }
}
