import type { IKinematics } from './picture/IContactPicture';
import type { IRadarPlot } from './radar/RadarEcho';
import type { Vec2 } from '../vec';
import type { ISignature } from './signals/Signature';
import type { IMeasuredParams } from './signals/Emission';
import type { eContactActivation, eSpectralClass, eEmitterKind, eBearingSensor, eObservationChannel, eTrackSource, eMeasurement } from './enums';

/** One measured world-velocity component. A bistatic projection is not receiver radial velocity. */
export interface IVelocityProjection
{
    /** Unit projection axis reconstructed from measured geometry. */
    axis: Vec2;
    /** Component along the axis, km/s. */
    value: number;
    /** One-sigma component error, km/s, including illuminator-state uncertainty. */
    error: number;
}

/** A bearing measurement before association; objectId is a truth tag, never matching evidence. */
export interface IBearingPlot
{
    /** Chance that this look detects the source. Absent for a certain one. */
    chance?: number;
    /** A ghost line's stable name: a reflected intercept of a real emitter; objectId is then null. */
    ghost?: string;
    broadcastRole?: ISignature['broadcastRole'];
    kind: eBearingSensor;
    /** The object behind the plot: the truth side channel for tests and the dev view. The CMS never reads it. */
    objectId: number;
    bearing: number;
    /** Bearing error, radians. */
    err: number;
    /**
     * How long this sensor's bearing errors stay alike, s (its integration's time constant): a look
     * repeats much of the last one's error. Absent for independent looks.
     */
    correlation_s?: number;
    /** ESM: the carrier Doppler, roughly; IR: none (0). km/s, positive opening. */
    radial: number;
    origin: Vec2;
    emitter: eEmitterKind | 'plume';
    /** The intercept's or the heat source's SNR (a hand-built plot may leave it out). */
    snr?: number;
    /** ESM: the emitter's parameters as this intercept measured them. */
    params?: IMeasuredParams;
    /**
     * IR: the received intensity, relative to a full Kestrel plume at the IRST's reference range
     * (SNR 1), with its measurement noise; and the spectral class as read, right or not.
     */
    intensity?: number;
    spectral?: eSpectralClass;
}

/** What one look measures, all variances: rad², km² and (km/s)². Noise averages down over looks, the instrument's own error does not. */
export interface IPrecision
{
    readonly Bearing: number;
    readonly BearingOwn: number;
    readonly Range: number;
    readonly RangeOwn: number;
    readonly Radial: number;
    /** Part of a look that the looks before it have not already told. */
    readonly Fresh: number;
    /** A speed read along another axis than the line of sight. */
    readonly Projection?: { readonly Angle: number; readonly Variance: number };
}

/**
 * Sample interval and the cell in which two sources read as one. Infinity marks a dimension
 * the sensor does not measure.
 */
export interface ISensorCell
{
    /** How often it looks at a source, s (its frame, dwell interval or sample period): when its next look is due. */
    readonly Revisit_s: number;
    readonly Range_km: number;
    readonly Bearing_rad: number;
    readonly Radial_kms: number;
    /** Permanent alignment error of a bearing receiver, rad. */
    readonly BearingFloor_rad?: number;
    /** Width at which a direction is no longer useful, rad. */
    readonly BearingLimit_rad?: number;
    /** Radius of the passive field for averaging possible turns, never a measured distance. */
    readonly BearingField_km?: number;
    /** A directed receiver can override the survey admission rule. */
    readonly Activation?: eContactActivation;
}

/** A live receiver can notify a held channel directly, without constructing a failed Observation. */
export type MissReceiver = (channel: eObservationChannel, source: number, time: number, chance: number, revisit: number) => void;

/**
 * One sensor's look at one source on one tick. Nothing is drawn: a look carries the chance that it detects, and the
 * picture counts that share of what it measures. A look too faint to be worth taking is a miss, unlike a skipped pass.
 * The picture keeps the source ID private. Unassigned noise and clutter have no source ID.
 */
export interface IObservation
{
    /** Private centre of a successful return at capture time. A blend has only its own centre.
     * Radial is the apparent Doppler centre, including any resolved ambiguity.
     * A recorded instrument plot without this sample already includes its measurement error. */
    Centre?: { readonly Bearing: number; readonly Motion?: IKinematics; readonly Radial?: number };
    /** Private profile code captured with the signal. Carries no operator or tactical state. */
    Profile?: { readonly Index: number; readonly Unit: number; readonly Origin?: string };
    /** Append position within this observer's pass. Multiple observations can share a time and source. */
    readonly CaptureIndex: number;
    readonly Sensor: eTrackSource;
    /** Measured components, before any inference. */
    readonly Support: eMeasurement;
    /** Which receiver made this check, including misses without a plot. */
    readonly Channel: eObservationChannel;
    readonly Source: number | null;
    readonly Time: number;
    /** Receiver strength for this trial. Radar uses power SNR, ESM threshold margin, IRST signal in noise sigma. */
    readonly Snr: number;
    /** Worth taking (CmsTuning.Faint). */
    readonly Detected: boolean;
    /** Chance of a detection, the share of the look that counts. */
    readonly Chance: number;
    /** The sensor's revisit and resolution cell. */
    readonly Cell: ISensorCell;
    /** A synthetic return: a folded or reflected echo. */
    readonly Absorbed: boolean;
    /** Measured on a detected look; the line of sight on a missed one. Radians. */
    readonly Bearing: number;
    /** Measured range, km; null for bearing-only sensors and missed looks. */
    readonly Range_km: number | null;
    /** Measured radial speed, km/s, positive opening; null where none is measured. */
    readonly Radial: number | null;
    /** The received intensity (IR) or amplitude (radar) as measured; null on a missed look. */
    readonly Power: number | null;
    /** ESM: the emitter's parameters as this intercept measured them; null otherwise. */
    readonly Emitter: IMeasuredParams | null;
    /** The underlying measurement, null on a miss. */
    Plot: IRadarPlot | IBearingPlot | null;
}
