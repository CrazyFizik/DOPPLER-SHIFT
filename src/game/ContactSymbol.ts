import { ContactAffiliation, type AffiliationSource } from '../sim/sensors/picture/ContactAffiliation';
import { eAffiliation } from '../sim/sensors/enums';
import { eRelation, type eSide } from '../sim/ship/enums';

const SIDE_MARK = {
    [eAffiliation.Friend]: eRelation.Friendly,
    [eAffiliation.Enemy]: eRelation.Hostile,
    [eAffiliation.Neutral]: eRelation.Neutral,
} as const;

const GLYPH = {
    [eRelation.Friendly]: '○', [eRelation.Neutral]: '△', [eRelation.Hostile]: '◇', [eRelation.Unknown]: '□',
} as const;

/** One bridge reading for the chart, contact list and cards. A coloured estimate grants no tactical certainty. */
export class ContactSymbol
{
    public readonly Relation: eRelation;
    public readonly Iff: string;

    public constructor(track: AffiliationSource, observer: eSide)
    {
        const reading = new ContactAffiliation(track, observer);
        const attack = reading.Relation === eRelation.Hostile && !reading.Verdict;
        const side = attack ? undefined : reading.Side;
        this.Relation = side ? SIDE_MARK[side] : attack ? eRelation.Hostile : eRelation.Unknown;
        this.Iff = side ? side + (reading.Verdict ? '' : '?') : attack ? 'HOSTILE' : track.inert ? '—' : 'UNKNOWN';
    }

    public get Mark(): string { return GLYPH[this.Relation]; }
}
