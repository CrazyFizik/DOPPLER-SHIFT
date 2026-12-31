import { eContactActivation, eMotionNoiseModel, eTrackQualityModel, eTrackSource } from '../enums';

const StandardGravity_kms2 = 9.80665e-3;
/** Looks in a row that a set needs to hold a source, and to let go of it. */
const Run = 3;

/**
 * Everything the contact model of the CMS takes for granted. What a look is worth comes from the set that took it,
 * the rest follows from these numbers.
 */
export const CmsTuning = {
    Run,
    /** The survey receivers' admission rule. A lock has its own dwell and beam tests. */
    Activation: eContactActivation.Run,
    /**
     * The faintest look worth taking. Below this chance of detection three looks in a row have more likely missed
     * than not, (1 − p)³ = ½, so no set can hold the source.
     */
    Faint: 1 - 2 ** (-1 / Run),
    /** Standard deviations between a source and its mark. The plot draws its ellipse and its bearing sectors as wide. */
    ErrorSigmas: 2,
    /**
     * Velocity offset scale applied to P_vv^(1/2) u_birth: 1/sqrt(2) keeps ||delta_v|| strictly below
     * velocitySigma = sqrt(tr(P_vv)/2) for every birth angle and anisotropy, so stationary targets never
     * hallucinate a resolved speed while moving tracks carry realistic shrinking course and speed error.
     */
    VelocityErrorSigmas: Math.SQRT1_2,
    /** Thrust allowed to an unidentified object, in any direction, km/s². */
    Acceleration_kms2: StandardGravity_kms2,
    /** Default single-knob (1 g) step-invariant manoeuvre noise law. */
    MotionModel: eMotionNoiseModel.DwnaRenewal,
    /** Default observer-local spatial quality scale (`LogHypot`, with `AreaEntropy` and `LinearHypot` available). */
    QualityModel: eTrackQualityModel.LogHypot,
    /** Universal precision scale toward which TrackQuality.LogQuality climbs asymptotically, km. */
    IdealError_km: 1,
    /** Quality at which acquisition becomes tracking; every contact opens at 0 in ACQ and crosses TRK once velocity matures. */
    Tracking: 0.25,
    /** Quality that confirms identity after a fresh fix, spread across the observer-local E_max(R) LogQuality scale. */
    Confirmation: { Category: 0.48, Rank: 0.56, Type: 0.64, Project: 0.72, Registration: 0.80 },
    /** Two bearings on one line part once they are this many standard deviations from each other. They join at `ErrorSigmas`. */
    SeparateSigmas: 3,
    /** Squared gate for matching two places, χ² with two degrees of freedom at 99.9 per cent. */
    Gate: 13.8,
    /** How long a reading of each kind counts as recent, s. */
    SourceRecent_s: { [eTrackSource.Radar]: 120, [eTrackSource.Passive]: 120, [eTrackSource.Esm]: 180, [eTrackSource.Infrared]: 300 },
    /** Weight of a new echo in the running strength of a contact. */
    EchoSmoothing: 0.3,
    /** Time over which the mark of a last known place fades, s. */
    Lost_s: 3_600,
    /** Duration of the faded line after a bearing is lost, s. */
    BearingLost_s: 600,
    /**
     * A round our radar sees closing raises the alarm within this range, km, also without a warning tone: a command
     * round is silent and an anti-radiation round only listens.
     */
    InboundAlert_km: 1_500,
    /** How long a lost contact keeps its number and identity, s. */
    Retention_s: 600,
} as const;
