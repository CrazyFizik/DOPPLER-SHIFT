import type { IffReply } from '../../ship/registry';
import type { Vec2 } from '../../vec';
import type { IObservation } from '../Observation';
import type { ContactCalls } from './ContactCalls';
import type { BridgeContact, ContactRecord } from './ContactRecord';

/** Where a body is and how it moves: own ship, or the source behind a look (internal only). */
export interface IKinematics
{
    readonly pos: Vec2;
    readonly vel: Vec2;
}

/**
 * A report a source sends of itself: a transponder reply or a fleet-net report, from its
 * own navigation, exact at the time it was sent; its only error is its age.
 */
export interface ICooperativeReport
{
    /** When it was sent, s. */
    readonly Time: number;
    readonly Pos: Vec2;
    readonly Vel: Vec2;
    /** Only an open message carries this claim. */
    readonly Identity?: IffReply;
}

/** A source as the simulation knows it, and its transponder's reply on the air, if any. */
export interface ISourceState extends IKinematics
{
    readonly reply?: ICooperativeReport;
}

/** The source behind a look as the simulation knows it: the picture's internal side channel. */
export type TruthLookup = (source: number) => ISourceState | undefined;

/** A report heard on the fleet net: the sender's own word of where it is. */
export interface INetReport
{
    readonly Source: number;
    readonly Report: ICooperativeReport;
}

/**
 * One observer's contact picture as the CMS, the bridge, the AI captain and the referee read it.
 * The core behind it is replaceable; these members and the published records are the contract.
 */
export interface IContactPicture
{
    /** CMS capacity in use. A single displayed group can hold several individual numbers. */
    readonly OccupiedSlots: number;
    /** Records used by the CMS and other simulation consumers. */
    readonly Records: readonly ContactRecord[];
    /** The records with their published directions, read after classification. */
    readonly BridgeRecords: readonly BridgeContact[];
    /** Which visible row draws a retained reference's direction. */
    readonly BearingOwners: ReadonlyMap<number, number>;

    RecordByNumber(number: number): ContactRecord | undefined;
    /** Visible row for a measured source. Only the CMS may follow a current echo this way in simulation. */
    RecordByKey(source: number): ContactRecord | undefined;
    /** Records whose predicted direction from `origin` matches `bearing` within `err`. */
    OnBearing(origin: Vec2, bearing: number, err: number, time: number,
        accept?: (record: ContactRecord) => boolean): ContactRecord[];
    /** The number of the contact a flash on this bridge belongs to, if any. */
    AssessBlast(origin: Vec2, pos: Vec2, time: number, bearing: number, error: number, source: number): number | undefined;
    CallsFor(row: BridgeContact): ContactCalls;

    /** Reserve display numbers held by retained frames elsewhere on the bridge. */
    SetReservations(numbers: ReadonlySet<number>): void;
    /** Publish one pass and return the echo followed by the beam, if any. */
    Integrate(incoming: readonly IObservation[], time: number, own: IKinematics, truth: TruthLookup, reports?: readonly INetReport[],
        lock?: number | null): number | null;
    /** CLR: discard only the stale positions `keep` refuses while a newer direction exists. */
    ClearStale(keep: (record: ContactRecord) => boolean): void;
    /** Forget every numbered contact whose record `keep` refuses. */
    Retain(keep: (record: ContactRecord) => boolean, allowDirection?: boolean): void;
}
