import type { IRangeSample } from './DefencePicture';
import type { InterrogationReply } from '../../ship/registry';
import type { Registration } from '../identity/ContactDisclosure';
import type { IClassifierContext } from '../identity/ContactIdentity';
import type { eObservationChannel, eTrackStatus } from '../enums';
import type { MissReceiver } from '../Observation';
import type { ContactRecord } from './ContactRecord';
import type { IContactPicture } from './IContactPicture';

/** A single decoded response. Its source can veto an association inside the picture only. */
export interface IIffResponse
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
    readonly Range: IRangeSample | null;
    readonly Status: eTrackStatus;
    /** When a cooperative report last placed it, s (−∞: never). */
    readonly LastReport: number;
    /** Associate an answer with its position, preserving silence and ambiguity separately. */
    AcceptReply(response: IIffResponse | null | undefined, time: number): void;
    /** Classify it from the evidence held, after the pass's looks are in. */
    Preview(context: IClassifierContext): void;
    Identify(context: IClassifierContext, registration?: Registration): void;
}

/** The contact picture as the CMS drives it: the published contract plus what only the CMS reads. */
export interface ICmsPicture extends IContactPicture
{
    Clone(random: () => number): ICmsPicture;
    readonly Miss: MissReceiver;
    /** The tracks the CMS works with: every published track once; a track hidden in another's is not among them. */
    readonly Preliminary: readonly ICmsTrack[];
    readonly Tracks: readonly ICmsTrack[];
    /** A unit leaving service ends its holds without counting a failed observation. */
    Release(channel: eObservationChannel): void;
    /** Withdraw the whole picture. Recovery can reuse identities within the loss interval. */
    Suspend(time: number): void;
}
