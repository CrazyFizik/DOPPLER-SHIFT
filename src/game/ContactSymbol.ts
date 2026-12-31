import { Palette } from './Palette';
import { ContactAffiliation, type AffiliationSource } from '../sim/sensors/picture/ContactAffiliation';
import { eStandardIdentity, eTrackMode } from '../sim/sensors/enums';
import type { eSide } from '../sim/ship/enums';

/** Hue identifies the side. IFF carries confidence. Only a datum dims the symbol. */
export const CONTACT_COLORS = {
    get [eStandardIdentity.Friend](): string { return Palette.Blue; },
    get [eStandardIdentity.AssumedFriend](): string { return Palette.Blue; },
    get [eStandardIdentity.Neutral](): string { return Palette.White; },
    get [eStandardIdentity.Unknown](): string { return Palette.Grey; },
    get [eStandardIdentity.Pending](): string { return Palette.Grey; },
    get [eStandardIdentity.Suspect](): string { return Palette.Red; },
    get [eStandardIdentity.Hostile](): string { return Palette.Red; },
    get OwnTorpedo(): string { return Palette.Amber; },
} satisfies Readonly<Record<eStandardIdentity | 'OwnTorpedo', string>>;

export const CONTACT_MARKS = {
    [eStandardIdentity.Friend]: '○', [eStandardIdentity.AssumedFriend]: '○',
    [eStandardIdentity.Neutral]: '△',
    [eStandardIdentity.Hostile]: '◇', [eStandardIdentity.Suspect]: '◇',
    [eStandardIdentity.Unknown]: '□', [eStandardIdentity.Pending]: '□',
} as const satisfies Record<eStandardIdentity, string>;

/** Keep the standard's serialised values out of bridge prose. */
export const IDENTITY_LABELS = {
    [eStandardIdentity.Pending]: 'UNKNOWN',
    [eStandardIdentity.Unknown]: 'UNKNOWN',
    [eStandardIdentity.AssumedFriend]: 'FRIENDLY?',
    [eStandardIdentity.Friend]: 'FRIENDLY',
    [eStandardIdentity.Neutral]: 'NEUTRAL',
    [eStandardIdentity.Suspect]: 'ENEMY?',
    [eStandardIdentity.Hostile]: 'ENEMY',
} as const satisfies Record<eStandardIdentity, string>;

/** One bridge reading for the chart, contact list and cards. A coloured estimate grants no tactical certainty. */
export class ContactSymbol
{
    public readonly Affiliation: eStandardIdentity;
    public readonly Iff: string;
    public readonly Color: string;

    public constructor(track: AffiliationSource & { readonly wreck?: boolean }, observer: eSide)
    {
        // The captain has to see whose ship is dead. Weapons and captains read ContactAffiliation, where a wreck has no side.
        const reading = new ContactAffiliation(track.wreck ? { ...track, inert: false } : track, observer);
        this.Affiliation = reading.Tactical;
        // HOSTILE tells the captain when an attributed attack changed the tactical reading.
        this.Iff = reading.Tactical !== reading.Operator ? 'HOSTILE' : track.inert && !track.wreck ? '—' : IDENTITY_LABELS[reading.Operator];
        this.Color = CONTACT_COLORS[reading.Tactical];
    }

    /** Keep a track legible through short gaps, including reacquisition and dead reckoning. */
    public static Opacity(mode?: eTrackMode): number
    {
        return mode === eTrackMode.Datum ? 0.75 : 1;
    }

    public get Mark(): string { return CONTACT_MARKS[this.Affiliation]; }
}
