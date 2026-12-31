import { eRoundEnd } from '../weapons/enums';
import type { IRoundPass, Torpedo } from '../weapons/torpedo/Torpedo';
import { positionAt } from '../weapons/physics/stepGeometry';
import { SameTime } from '../clock';

export interface IRoundFlight
{
    readonly Round: Torpedo;
    /** A release has a position at the right endpoint only. */
    readonly Path: IRoundPass | null;
}

interface IResolution
{
    readonly Round: Torpedo;
    readonly AffectedRounds: readonly number[];
}

type DamageStream = (id: number) => () => number;

interface ITrigger
{
    readonly Source: IRoundFlight;
    readonly Other: Torpedo | null;
    readonly At: number;
}

/** Resolve the shared interval before reporting bursts or asking PDS to choose a survivor. */
export class RoundEvents
{
    private constructor() {}

    /** The encounter samples and supplies flights in stable global ID order. */
    public static Resolve(flights: readonly IRoundFlight[], damageStream: DamageStream): readonly IResolution[]
    {
        const triggers: ITrigger[] = [];
        for (const flight of flights)
        {
            const { Round: source, Path: path } = flight;
            if (!path || path.ArmedAt > 1) continue;
            if (path.BurstAt <= 1) triggers.push({ Source: flight, Other: null, At: path.BurstAt });
            // Each fuse has its own clearance time and fitted radius. Keep later alternatives
            // in case an earlier event removes the body that would have tripped this fuse.
            for (const other of flights)
            {
                if (other === flight) continue;
                const at = source.CheckPass({
                    id: other.Round.id, start: other.Path?.Start ?? other.Round.pos,
                    end: other.Path?.End ?? other.Round.pos, destroyed: false,
                }, other.Path ? 0 : 1);
                if (at <= 1 && at <= path.BurstAt) triggers.push({ Source: flight, Other: other.Round, At: at });
            }
        }
        triggers.sort((a, b) => a.At - b.At || a.Source.Round.id - b.Source.Round.id);
        const ended: IResolution[] = [];
        for (let first = 0; first < triggers.length;)
        {
            let next = first + 1;
            while (next < triggers.length && SameTime(triggers[first].At, triggers[next].At)) next++;
            RoundEvents.Simultaneous(triggers.slice(first, next), flights, ended, damageStream);
            first = next;
        }
        for (const { Round: round, Path: path } of flights)
        {
            if (path && !round.Outcome && round.Finish()) ended.push({ Round: round, AffectedRounds: [] });
        }
        return ended;
    }

    private static Simultaneous(triggers: ITrigger[], flights: readonly IRoundFlight[], ended: IResolution[],
        damageStream: DamageStream): void
    {
        // All independent fuses see the same living neighbours. A field never initiates a second charge.
        const valid = triggers.filter(event => !event.Source.Round.Outcome && !event.Other?.Outcome);
        const bursts: Torpedo[] = [];
        for (const trigger of valid)
        {
            const source = trigger.Source.Round;
            if (source.Outcome) continue;
            source.Finish(eRoundEnd.Burst, trigger.At);
            bursts.push(source);
        }
        const casualties: IResolution[] = [];
        for (const source of bursts)
        {
            const burst = source.Outcome!;
            const at = burst.fraction;
            const affected: number[] = [];
            for (const { Round: round, Path: path } of flights)
            {
                if (round.Outcome || (!path && at < 1)) continue;
                const pose = path ? {
                    pos: positionAt(path.Start, path.End, at),
                    vel: positionAt(path.StartVelocity, path.EndVelocity, at),
                } : round.CaptureMotion();
                const points = source.Warhead.Exposure(burst, pose);
                if (points <= 0) continue;
                affected.push(round.id);
                const impact = round.ApplyDamage(points, damageStream(round.id), burst.time);
                if (!impact?.lost) continue;
                if (path) round.Finish(eRoundEnd.Intercepted, at);
                else round.Intercept(round.id, round.launched);
                casualties.push({ Round: round, AffectedRounds: [] });
            }
            ended.push({ Round: source, AffectedRounds: affected });
        }
        ended.push(...casualties);
    }
}
