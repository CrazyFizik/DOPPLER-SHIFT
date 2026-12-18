import { Transponder } from '../comms/Transponder';
import { ContactQueries } from '../sensors/picture/ContactQueries';
import type { BridgeContact } from '../sensors/picture/ContactRecord';
import { activeEmitters } from '../sensors/emitterActivity';
import { eTrackMode, eTrackStatus } from '../sensors/enums';
import type { TrackView } from './view';

/** Copy the facts a station can display. A retained frame must survive later changes to the contact. */
export class TrackProjection
{
    private constructor() {}

    public static Create(track: BridgeContact, time: number,
        { eligible, hostileAction, searchOn }: { eligible: boolean; hostileAction: boolean; searchOn: boolean }): TrackView
    {
        const radial = track.radialReading;
        // A datum describes the last known area. Projecting its old velocity would move that area.
        const datum = track.mode === eTrackMode.Datum ? track.datum : undefined;
        const position = datum?.pos ?? ContactQueries.Position(track, time);
        return {
            number: track.number, reference: track.reference,
            fireControlEligible: eligible,
            searchStage: searchOn ? track.searchStage : undefined,
            status: track.status, sources: ContactQueries.RecentSources(track, time),
            pos: position ? { ...position } : null,
            vel: { ...track.vel }, radial: radial?.value ?? 0,
            radialAvailable: radial !== undefined, radialEstimated: radial?.estimated ?? false,
            velocitySigma: track.motionKnown ? Math.sqrt(track.velocityVariance) : undefined,
            radialSigma: radial?.sigma, acceleration: track.accel,
            errAlong: track.errAlong, errCross: track.errCross, errAxis: track.errAxis,
            bearing: track.bearing, origin: { ...track.origin }, age: time - track.lastUpdate,
            recordAge: time - track.createdAt,
            lostAge: track.status === eTrackStatus.Lost && track.lostAt !== undefined ? time - track.lostAt : undefined,
            hasBearingHistory: track.hasBearingHistory,
            bearingHalfWidth: track.bearingHalfWidth, unresolvedBearing: track.unresolvedBearing,
            sinceRange: time - track.lastRange, mode: track.mode, emitter: track.emitter,
            activeEmitters: activeEmitters(track, time),
            iff: track.iff && { ...track.iff }, lastIff: track.lastIff && { ...track.lastIff },
            broadcastRole: track.broadcastRole, idSide: track.idSide, assessment: track.assessment,
            category: track.category, categorySure: track.categorySure, inert: track.inert, rankGuess: track.rankGuess, rankSure: track.rankSure,
            classGuess: track.classGuess, classSure: track.classSure,
            designGuess: track.designGuess, designSure: track.designSure,
            claim: track.claim && { time: track.claim.time, reply: { ...track.claim.reply } },
            claimStale: track.claim !== undefined && !Transponder.IsCurrent(track.claim.time, time),
            hostileAction,
            sideSure: track.sideSure, pennantGuess: track.pennantGuess,
            hull: track.hull && { ...track.hull }, hullSure: track.hullSure, identity: track.identity, clues: track.clues?.slice(),
            emitters: track.emitters?.map((emitter) => ({ ...emitter })),
            uncertainty: datum?.radius ?? ContactQueries.ErrorAt(track, time, track.uncertainty),
            rcs: track.rcs,
            mature: !datum && track.motionKnown,
        };
    }
}
