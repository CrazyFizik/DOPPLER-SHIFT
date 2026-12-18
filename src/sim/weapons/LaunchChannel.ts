import { eTrackMode, eTrackSource, eTrackStatus } from '../sensors/enums';
import type { Vec2 } from '../vec';
import { eGuidanceMode } from './enums';
import { launchRequiresIllumination, type TorpedoBlueprint } from './torpedoBlueprints';

interface LaunchContact
{
    readonly status: eTrackStatus;
    readonly mode?: eTrackMode;
    readonly pos: Readonly<Vec2> | null;
}

/** The same public evidence is required by the bridge, captain and execution of a queued order. */
export class LaunchChannel
{
    private constructor() {}

    public static Confirmed(track: LaunchContact): boolean
    {
        return track.status === eTrackStatus.Confirmed && track.mode !== eTrackMode.Datum && track.mode !== eTrackMode.Lost;
    }

    /** Planning can supply a prospective lock. Execution always supplies the actual held number. */
    public static Available(model: TorpedoBlueprint, track: LaunchContact, sources: readonly eTrackSource[],
        locked: boolean, cms: boolean): boolean
    {
        if (!LaunchChannel.Confirmed(track)) return false;
        if (launchRequiresIllumination(model)) return track.pos !== null && locked;
        if (model.midcourse?.mode === eGuidanceMode.Command) return track.pos !== null && cms;
        return (model.seeker.command !== undefined && track.pos !== null && cms)
            || (model.seeker.infrared !== undefined && sources.includes(eTrackSource.Infrared))
            || (model.seeker.antiRadiation !== undefined && sources.includes(eTrackSource.Esm));
    }
}
