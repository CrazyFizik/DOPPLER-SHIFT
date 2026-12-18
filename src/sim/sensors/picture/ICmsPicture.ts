import type { InterrogationReply } from '../../ship/registry';
import type { Vec2 } from '../../vec';
import type { ClassifierContext } from '../classifier';
import type { eTrackStatus } from '../enums';
import type { MissReceiver } from '../Look';
import type { ContactRecord } from './ContactRecord';
import type { IContactPicture } from './IContactPicture';

/** A single decoded response. Its source can veto an association inside the picture only. */
export interface IffResponse
{
    readonly Source: number;
    readonly Reply: InterrogationReply;
}

/** A track as the CMS handles it: it identifies the track and attributes IFF replies to it. */
export interface ICmsTrack
{
    /** The display number; 0 while unnumbered. */
    readonly Number: number;
    readonly Record: ContactRecord;
    readonly Status: eTrackStatus;
    /** When a cooperative report last placed it, s (−∞: never). */
    readonly LastReport: number;
    /** Associate an answer with its position, preserving silence and ambiguity separately. */
    AcceptReply(response: IffResponse | null | undefined, time: number): void;
    /** Classify it from the evidence held, after the pass's looks are in. */
    Identify(context: ClassifierContext): void;
}

/** The contact picture as the CMS drives it: the published contract plus what only the CMS reads. */
export interface ICmsPicture extends IContactPicture
{
    /** Omitted by a core that replays a full journal, including misses. */
    readonly Miss?: MissReceiver;
    /** The tracks the CMS works with: every published track once; a track hidden in another's is not among them. */
    readonly Tracks: readonly ICmsTrack[];
    /** Where the numbered contact a source reads as is estimated at `time`: where its echo is drawn. */
    EstimateOf(source: number, time: number): Vec2 | null;
}
