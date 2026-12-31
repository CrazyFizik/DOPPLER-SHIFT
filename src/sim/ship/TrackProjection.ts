import { MotionNoise } from '../sensors/contact/MotionNoise';
import { Transponder } from '../comms/Transponder';
import { ContactQueries } from '../sensors/picture/ContactQueries';
import type { BridgeContact } from '../sensors/picture/ContactRecord';
import { EmitterActivity } from '../sensors/picture/EmitterActivity';
import { eTrackMode, eTrackSource, eTrackStatus } from '../sensors/enums';
import { SensorTuning } from '../sensors/SensorTuning';
import type { PublishedTrack } from '../sensors/picture/TacticalPicture';

/** Copy the facts a station can display. A retained frame must survive later changes to the contact. */
export class TrackProjection
{
    private constructor() {}

    public static Create(track: BridgeContact, time: number,
        { eligible, hostileAction, searchOn }: { eligible: boolean; hostileAction: boolean; searchOn: boolean }): PublishedTrack
    {
        const radial = track.radialReading;
        const position = ContactQueries.Position(track, time);
        const sources = ContactQueries.RecentSources(track, time);
        return {
            number: track.number, reference: track.reference,
            fireControlEligible: eligible,
            searchStage: searchOn ? track.searchStage : undefined,
            status: track.status, supported: track.supported, sources,
            pos: position ? { ...position } : null,
            vel: { ...ContactQueries.Velocity(track) }, radial: radial?.value ?? 0,
            radialAvailable: radial !== undefined, radialEstimated: radial?.estimated ?? false,
            velocitySigma: position && Number.isFinite(track.velocityVariance) ? Math.sqrt(track.velocityVariance) : undefined,
            radialSigma: radial?.sigma, acceleration: track.accel, accelerationSpan: track.accelerationSpan,
            accelerationAge: track.accelerationAt === undefined ? undefined : time - track.accelerationAt,
            rangePeriod: track.rangePeriod, manoeuvreSigma: position ? MotionNoise.Sigma(track) : undefined,
            rangeHeld: track.rangeHeld, replyAt: track.replyAt, rateAt: radial?.time, bearingAt: track.lastBearing,
            errAlong: track.errAlong, errCross: track.errCross, errAxis: track.errAxis, quality: track.status === eTrackStatus.Lost ? undefined : track.quality,
            bearing: track.bearing, bearingAvailable: track.bearingAvailable, origin: { ...track.origin }, age: time - track.lastUpdate,
            recordAge: time - track.createdAt,
            lostAge: track.status === eTrackStatus.Lost && track.lostAt !== undefined ? time - track.lostAt : undefined,
            hasBearingHistory: track.hasBearingHistory,
            bearingHalfWidth: track.bearingHalfWidth, unresolvedBearing: track.unresolvedBearing,
            bearingSignal: TrackProjection.BearingSignal(track, sources),
            sinceRange: time - track.lastRange, mode: track.mode, emitter: track.emitter,
            activeEmitters: EmitterActivity.Emitters(track, time), activeInfrared: EmitterActivity.Infrared(track, time),
            irRadiant: track.irRadiant,
            iff: track.iff && { ...track.iff }, lastIff: track.lastIff && { ...track.lastIff },
            broadcastRole: track.broadcastRole, idSide: track.idSide, assessment: track.assessment,
            category: track.category, categorySure: track.categorySure, inert: track.inert, wreck: track.wreck, rankGuess: track.rankGuess, rankSure: track.rankSure,
            classGuess: track.classGuess, classSure: track.classSure,
            designGuess: track.designGuess, designSure: track.designSure,
            claim: track.claim && { time: track.claim.time, reply: { ...track.claim.reply } },
            // A ship that calls now and then is taken at its word while something holds the contact.
            claimStale: track.claim !== undefined && track.status !== eTrackStatus.Confirmed && !Transponder.IsCurrent(track.claim.time, time),
            hostileAction,
            sideSure: track.sideSure, pennantGuess: track.pennantGuess,
            hull: track.hull && { ...track.hull }, hullSure: track.hullSure, identity: track.identity, clues: track.clues?.slice(),
            emitters: track.emitters?.map((emitter) => ({ ...emitter })),
            peakSnr: track.nContacts === 1 && !track.unresolvedBearing && track.peakSnr ? Object.freeze(track.peakSnr) : undefined,
            uncertainty: ContactQueries.ErrorAt(track, time, track.uncertainty),
            rcs: track.rcs,
            mature: track.mode !== eTrackMode.Datum && track.motionKnown,
            observedAt: track.lastUpdate, rangedAt: track.lastRange,
        };
    }

    /** How far the signal behind the bearing stands over its receiver's threshold: ESM first, as the line's colour. */
    private static BearingSignal(track: BridgeContact, sources: readonly eTrackSource[]): number | undefined
    {
        if (sources.includes(eTrackSource.Esm)) return track.esmReceived?.margin;
        if (sources.includes(eTrackSource.Infrared) && track.irReceived !== undefined)
            return track.irReceived / SensorTuning.ir.detectionSnr;
        return undefined;
    }
}
