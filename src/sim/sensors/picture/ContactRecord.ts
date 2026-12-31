import type { ContactCalls } from './ContactCalls';
import type { Vec2 } from '../../vec';
import type { IffReply, InterrogationReply } from '../../ship/registry';
import type { eShipRank, eSide } from '../../ship/enums';
import type { IHeardSpectrum } from '../SpectrumMatch';
import type { IVelocityProjection } from '../Observation';
import type { IIdentityPosterior } from '../identity/ContactIdentity';
import type { ISignature } from '../signals/Signature';
import type { IEmitterEstimate } from '../signals/Emission';
import type { eStandardIdentity, eSearchStage, eTrackSource, eCategory, eSpectralClass, eEmitterKind, eTrackStatus, eAssessment, eTrackMode } from '../enums';

/** An observer assigns the display number once. A group can borrow it under a separate reference. */
interface IContactLifetime
{
    readonly number: number;
    readonly reference: number;
    /** Creation of this observer's local history, including any time before publication. */
    readonly createdAt: number;
}

/** What was measured, its age and the resulting estimate in world units. */
interface IContactEstimate
{
    /** Simulation time of the published position. Distinct from the last successful observation. */
    readonly publishedAt: number;
    readonly mode: eTrackMode;
    readonly searchStage?: eSearchStage;
    readonly status: eTrackStatus;
    /** One for a single track. Greater than one signals ambiguity without disclosing the number of hidden sources. */
    readonly nContacts: number;
    readonly motionKnown: boolean;
    sources: eTrackSource[];
    sourceSeen: Partial<Record<eTrackSource, number>>;
    readonly pos: Readonly<Vec2> | null;
    readonly vel: Readonly<Vec2>;
    readonly radial: number;
    readonly radialReading?: { value: number; estimated: boolean; sigma?: number; time?: number };
    /** Variance in (km/s)² along the line of sight, even when the transverse rate is unobserved. */
    readonly radialVariance?: number;
    readonly velocityVariance: number;
    /** Spatial quality from the common range and direction errors. A bearing alone can supply at most half. */
    readonly quality?: number;
    readonly datum?: { pos: Vec2; radius: number };
    readonly uncertainty: number;
    /** Absolute error before display smoothing for independent evidence. Kilometres for points, radians for bearings. */
    readonly gateError: number;
    readonly errAlong: number;
    /** All that the shown distance may be off by, km: the range gate of a lock. Only Contact Tracking reports it. */
    readonly rangeError?: number;
    /** Kilometres for a point, radians for a direction. */
    readonly errCross: number;
    readonly errAxis?: number;
    readonly bearing: number;
    /** False when a DR estimate has no useful direction. The position remains available. */
    readonly bearingAvailable?: boolean;
    readonly origin: Readonly<Vec2>;
    /** Angular footprint for publication. Independent of the precision of the centre. */
    readonly bearingHalfWidth?: number;
    readonly unresolvedBearing?: boolean;
    /** A confirmed bearing, frozen at its last observation when the contact was lost. */
    readonly hasBearingHistory?: boolean;
    /** Independent navigation fix, dated by the sender. */
    readonly navigationAt?: number;
    /** A current receiver hold or a valid position report, independent of the displayed mode. */
    readonly supported?: boolean;
    /** A ranging receiver still holds this echo. Mode hysteresis cannot extend a hold. */
    readonly rangeHeld?: boolean;
    /** Shortest active range revisit in seconds. */
    readonly rangePeriod?: number;
    readonly lastRange: number;
    readonly lastBearing: number;
    readonly lastUpdate: number;
    readonly updates: number;
    /** End time, duration (s) and uncertainty margin (km/s²) of a demonstrated lower limit. */
    readonly accelerationAt?: number;
    readonly accelerationSpan?: number;
    readonly accelerationMargin?: number;
    readonly accel?: number;
    readonly lostAt?: number;
}

/** Measured characteristics retained for display and classification. */
interface IContactSignals
{
    snr?: number;
    searchSignal?: { snr: number; time: number };
    rcs?: number;
    rcsLooks?: number;
    sizeAt?: number;
    emitter?: eEmitterKind;
    emitterSeen?: Partial<Record<eEmitterKind, number>>;
    emitters?: IEmitterEstimate[];
    /** Equipment leakage peaks in channel order. Zero denotes a channel never heard. */
    peakSnr?: readonly number[];
    broadcastRole?: ISignature['broadcastRole'];
    /** The strongest recent intercept, over the receiver's threshold. */
    esmReceived?: { margin: number; time: number };
    irReceived?: number;
    irRadiant?: number;
    radiantAt?: number;
    plumeAt?: number;
    spectra?: Partial<Record<eSpectralClass, number>>;
}

/** Claims, assessed identity and the times of the supporting evidence. */
interface IContactIdentification
{
    /** A decoded public statement, distinct from a direct interrogation. */
    claim?: { readonly reply: IffReply; readonly time: number };
    /** Latest interrogation result while recent. Null means observed silence, undefined means no usable result. */
    iff?: InterrogationReply | null;
    /** Last attributable answer for this uninterrupted association. Never a new reception. */
    lastIff?: InterrogationReply;
    replyAt?: number;
    assessment?: eAssessment;
    hitAt?: number;
    miaAt?: number;
    ambiguousAt?: number;
    /** Firmly a rock, debris or a decoy: no threat. */
    inert?: boolean;
    /** Debris known for the dead ship it was. It keeps the name, the class and the side of that ship. */
    wreck?: boolean;
    category?: eCategory;
    categorySure?: boolean;
    rankGuess?: eShipRank;
    rankSure?: boolean;
    classGuess?: string;
    classSure?: boolean;
    designGuess?: string;
    designSure?: boolean;
    idSide?: eSide;
    sideSure?: boolean;
    /** Provisional callsign from a continuing FCR return. Never a name or a signed statement. */
    pennantGuess?: string;
    hull?: IffReply;
    hullSure?: boolean;
    /** Times of actual supporting observations, not classifier refreshes. */
    hullObservedAt?: number;
    identity?: eStandardIdentity;
    clues?: string[];
    classifiedThrough?: number;
}

/** Referee attribution, unpublished observations, inference state and announcement memory. */
interface IContactInternals
{
    /** Referee and tests only. Never use this tag to choose a display identity. */
    readonly key: number;
    radialObservations?: Partial<Record<eTrackSource.Radar | eTrackSource.Esm, { value: number; time: number; sigma?: number }>>;
    velocityProjection?: IVelocityProjection & { time: number };
    /** Intercepts expected of each signal beyond the ones that were counted. */
    heardChance?: Record<string, number>;
    heardSpectrum?: IHeardSpectrum;
    /** Probability of each retained answer, or the current leader when the field is blank. */
    posterior?: IIdentityPosterior;
    calls?: ContactCalls;
}

type StationReport = IContactLifetime & IContactEstimate & IContactSignals & IContactIdentification;

/** One flat row per numbered history. These views allocate no copies on a receiver pass. */
export type ContactRecord = StationReport & IContactInternals;

type Writable<T> = { -readonly [Field in keyof T]: T[Field] };

/** Both trackers publish through the same history. Only its owner assigns the number. */
export type ContactWriter = IContactLifetime & Writable<Omit<ContactRecord, keyof IContactLifetime>>;

/** A source describes the estimate and its attribution, never the identity or the number. */
export type EstimateWriter = Writable<IContactEstimate & Pick<IContactInternals, 'key'>>;

/** Receiver folds read the last sample time and can update only signal evidence. */
export type ReceiverEvidence = IContactSignals & Pick<IContactInternals, 'radialObservations' | 'heardSpectrum' | 'heardChance'> &
{
    readonly sourceSeen: Readonly<IContactEstimate['sourceSeen']>;
};

/** The bridge projection is independent of referee attribution and mutable announcement state. */
type StationFact<T> = T extends readonly (infer Item)[] ? readonly StationFact<Item>[]
    : T extends object ? { readonly [Field in keyof T]: StationFact<T[Field]> } : T;

/** A borrowed read-only publication. Private inference state never belongs to a station. */
export type BridgeContact = StationFact<StationReport>;
