import type { eObservationChannel } from '../enums';
import type { Look, MissReceiver, SensorCell } from '../Look';
import type { BearingPlot } from '../observation';
import { PatchResolver } from './PatchResolver';

/** What a channel last measured of a source: when it detected it, its cell, and the line's error. */
export interface Held
{
    Time: number;
    Cell: SensorCell;
    Err_rad: number;
}

/** One channel's detections of one source on a pass: its strongest signal and finest measurement can come from different looks. */
export interface Detection
{
    readonly Source: number;
    Strongest: Look;
    Finest: Held;
}

/**
 * One pass of keyed looks, sorted for the two decisions the picture takes on it. Each channel's
 * misses go straight to existence; each source's detections become one entry per channel: the
 * strongest look decides existence, the finest cell decides resolution. A source's power is its
 * brightest member look's. First-detection order is kept. Every look still reaches the estimator
 * and identity through the picture; this only selects.
 */
export class LookPass
{
    public readonly Detections: Detection[] = [];
    public readonly Power = new Map<number, number>();

    private constructor() {}

    public static Capture(looks: readonly Look[], time: number, miss: MissReceiver): LookPass
    {
        const pass = new LookPass();
        const channels: Partial<Record<eObservationChannel, Map<number, Detection>>> = {};
        for (const look of looks)
        {
            const source = look.Source;
            if (source === null) continue;
            if (!look.Detected)
            {
                miss(look.Channel, source, look.Time, look.Snr, look.Cell.Revisit_s);
                continue;
            }
            const seen = channels[look.Channel] ??= new Map<number, Detection>();
            const cell: Held = { Time: time, Cell: look.Cell, Err_rad: (look.Plot as BearingPlot | null)?.err ?? look.Cell.Bearing_rad };
            const hit = seen.get(source);
            if (hit)
            {
                if (look.Snr > hit.Strongest.Snr) hit.Strongest = look;
                if (PatchResolver.Finer(look.Sensor, cell, hit.Finest)) hit.Finest = cell;
            }
            else
            {
                const first: Detection = { Source: source, Strongest: look, Finest: cell };
                seen.set(source, first);
                pass.Detections.push(first);
            }
            pass.Power.set(source, Math.max(pass.Power.get(source) ?? -Infinity, look.MemberSnr ?? look.Snr));
        }
        return pass;
    }
}
