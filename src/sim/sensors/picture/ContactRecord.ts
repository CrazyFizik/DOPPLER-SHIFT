import type { ContactCalls } from './ContactCalls';
import type { Vec2 } from '../../vec';
import type { IffReply, InterrogationReply } from '../../ship/registry';
import type { eShipRank, eSide, eStandardIdentity } from '../../ship/enums';
import type { HeardSpectrum } from '../SpectrumMatch';
import type { VelocityProjection } from '../observation';
import type { IdentityPosterior } from '../classifier';
import type { Signature } from '../signature';
import type { EmitterEstimate } from '../emission';
import type { eSearchStage, eTrackSource, eCategory, eSpectralClass, eEmitterKind, eTrackStatus, eAssessment, eTrackMode } from '../enums';

/** An observer assigns the display number once. A group can borrow it under a separate reference. */
interface ContactLifetime
{
    readonly number: number;
    readonly reference: number;
    /** Creation of this observer's local history, including any time before publication. */
    readonly createdAt: number;
}

/** What was measured, its age and the resulting estimate in world units. */
interface ContactEstimate
{
    /** Simulation time of the published position. Distinct from the last successful observation. */
    readonly publishedAt: number;
    readonly mode: eTrackMode;
    readonly searchStage?: eSearchStage;
    readonly status: eTrackStatus;
    /** How many contacts, one per physical source, the track holds: 1 for a single one, N for a merged group. */
    readonly nContacts: number;
    readonly motionKnown: boolean;
    sources: eTrackSource[];
    sourceSeen: Partial<Record<eTrackSource, number>>;
    readonly pos: Readonly<Vec2> | null;
    readonly vel: Readonly<Vec2>;
    readonly radial: number;
    readonly radialReading?: { value: number; estimated: boolean; sigma?: number };
    readonly velocityVariance: number;
    readonly datum?: { pos: Vec2; radius: number };
    readonly uncertainty: number;
    /** Absolute error before display smoothing for independent evidence. Kilometres for points, radians for bearings. */
    readonly gateError: number;
    readonly errAlong: number;
    /** Kilometres for a point, radians for a direction. */
    readonly errCross: number;
    readonly errAxis?: number;
    readonly bearing: number;
    readonly origin: Readonly<Vec2>;
    /** Angular footprint for publication. Independent of the precision of the centre. */
    readonly bearingHalfWidth?: number;
    readonly unresolvedBearing?: boolean;
    /** A confirmed bearing, frozen at its last observation when the contact was lost. */
    readonly hasBearingHistory?: boolean;
    readonly lastRange: number;
    readonly lastBearing: number;
    readonly lastUpdate: number;
    readonly updates: number;
    accelerationAt?: number;
    readonly accel?: number;
    readonly lostAt?: number;
}

/** Measured characteristics retained for display and classification. */
interface ContactSignals
{
    snr?: number;
    searchSignal?: { snr: number; time: number };
    rcs?: number;
    rcsLooks?: number;
    sizeAt?: number;
    emitter?: eEmitterKind;
    emitterSeen?: Partial<Record<eEmitterKind, number>>;
    emitters?: EmitterEstimate[];
    broadcastRole?: Signature['broadcastRole'];
    irReceived?: number;
    irRadiant?: number;
    radiantAt?: number;
    plumeAt?: number;
    spectra?: Partial<Record<eSpectralClass, number>>;
}

/** Claims, assessed identity and the times of the supporting evidence. */
interface ContactIdentification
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
interface ContactInternals
{
    /** Referee and tests only. Never use this tag to choose a display identity. */
    readonly key: number;
    radialObservations?: Partial<Record<eTrackSource.Radar | eTrackSource.Esm, { value: number; time: number }>>;
    velocityProjection?: VelocityProjection & { time: number };
    heardSpectrum?: HeardSpectrum;
    /** Probability of each retained answer, or the current leader when the field is blank. */
    posterior?: IdentityPosterior;
    calls?: ContactCalls;
}

type StationReport = ContactLifetime & ContactEstimate & ContactSignals & ContactIdentification;

/** One flat row per numbered history. These views allocate no copies on a receiver pass. */
export type ContactRecord = StationReport & ContactInternals;

type Writable<T> = { -readonly [Field in keyof T]: T[Field] };

/** Both trackers publish through the same history. Only its owner assigns the number. */
export type ContactWriter = ContactLifetime & Writable<Omit<ContactRecord, keyof ContactLifetime>>;

/** A source describes the estimate and its attribution, never the identity or the number. */
export type EstimateWriter = Writable<ContactEstimate & Pick<ContactInternals, 'key'>>;

/** Receiver folds read the last sample time and can update only signal evidence. */
export type ReceiverEvidence = ContactSignals & Pick<ContactInternals, 'radialObservations' | 'heardSpectrum'> &
{
    readonly sourceSeen: Readonly<ContactEstimate['sourceSeen']>;
};

/** The bridge projection is independent of referee attribution and mutable announcement state. */
type StationFact<T> = T extends readonly (infer Item)[] ? readonly StationFact<Item>[]
    : T extends object ? { readonly [Field in keyof T]: StationFact<T[Field]> } : T;

/** A borrowed read-only publication. Private inference state never belongs to a station. */
export type BridgeContact = StationFact<StationReport>;
