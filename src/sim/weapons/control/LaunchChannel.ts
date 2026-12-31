import { EmitterActivity } from '../../sensors/picture/EmitterActivity';
import { eEmitterKind, eTrackMode, eTrackSource, eTrackStatus } from '../../sensors/enums';
import type { Vec2 } from '../../vec';
import { eGuidanceMode, eLaunchLock, eLaunchReason } from '../enums';
import { GuidanceFit } from '../catalog/GuidanceFit';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';

interface LaunchContact
{
    readonly status: eTrackStatus;
    readonly supported?: boolean;
    readonly mode?: eTrackMode;
    readonly pos: Readonly<Vec2> | null;
    readonly bearing: number;
    readonly bearingAvailable?: boolean;
    readonly hasBearingHistory?: boolean;
    readonly sources: readonly eTrackSource[];
    readonly activeEmitters?: readonly eEmitterKind[];
    readonly activeInfrared?: boolean;
}

export interface LaunchDecision
{
    readonly reason: eLaunchReason;
    readonly canPlan: boolean;
    readonly canRelease: boolean;
}

/** One channel decision for WPN, the captain and a due order. Planning cannot grant a release. */
export class LaunchChannel
{
    private constructor() {}

    public static IsLost(track: LaunchContact): boolean
    {
        return track.status === eTrackStatus.Lost || track.mode === eTrackMode.Lost;
    }

    /** A remembered point or ray can orient a search without renewing a sensor track. */
    public static CanDesignate(track: LaunchContact): boolean
    {
        if (track.pos) return track.status !== eTrackStatus.Tentative && Number.isFinite(track.pos.x) && Number.isFinite(track.pos.y);
        if (!Number.isFinite(track.bearing)) return false;
        if (LaunchChannel.IsLost(track)) return track.hasBearingHistory === true || track.bearingAvailable === true;
        if (track.bearingAvailable === false) return false;
        return track.mode === eTrackMode.Bearing || track.bearingAvailable === true
            || track.sources.includes(eTrackSource.Esm) || track.sources.includes(eTrackSource.Infrared);
    }

    public static Confirmed(track: LaunchContact): boolean
    {
        return track.supported !== false && track.status === eTrackStatus.Confirmed && track.mode !== eTrackMode.DeadReckoning
            && track.mode !== eTrackMode.Datum && track.mode !== eTrackMode.Lost;
    }

    /** Captains value a current signal. Its expiry does not disable a passive search. */
    public static HasCue(track: LaunchContact, mode: eGuidanceMode): boolean
    {
        if (mode === eGuidanceMode.Infrared) return track.activeInfrared === true;
        return mode === eGuidanceMode.AntiRadiation && !!track.activeEmitters?.some(EmitterActivity.IsDeliberate);
    }

    public static Evaluate(model: TorpedoBlueprint, track: LaunchContact,
        lock: eLaunchLock, cms: boolean): LaunchDecision
    {
        const eligible = GuidanceFit.PassiveSearch(model)
            || (GuidanceFit.CommandOnly(model) ? !LaunchChannel.IsLost(track) : LaunchChannel.Confirmed(track));
        const illumination = GuidanceFit.RequiresIllumination(model);
        // A later handover needs a placed point even if the fitted law accepts a direction.
        const handover = model.link?.mode === eGuidanceMode.Command && !!model.midcourse;
        const needsPosition = illumination || handover || GuidanceFit.ComputerNeedsPosition(model);
        let reason = eLaunchReason.Ready;
        if (!LaunchChannel.CanDesignate(track) || !eligible) reason = eLaunchReason.NoContact;
        else if (!cms) reason = eLaunchReason.NoCommand;
        else if (needsPosition && !track.pos) reason = eLaunchReason.NoRange;
        else if (illumination && lock !== eLaunchLock.Held) reason = eLaunchReason.NoSolution;

        const canRelease = reason === eLaunchReason.Ready;
        const canPlan = canRelease || (reason === eLaunchReason.NoSolution && lock === eLaunchLock.Prospective);
        return { reason, canPlan, canRelease };
    }
}
