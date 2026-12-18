import type { Vec2 } from '../vec';
import type { Kinematics } from './picture/IContactPicture';
import { ErrorProcess } from './picture/ErrorProcess';
import { GateEvidence } from './picture/GateEvidence';
import { ContactQueries } from './picture/ContactQueries';
import type { eObservationChannel, eTrackSource } from './enums';
import { LookLog } from './Look';
import type { BearingPlot } from './observation';
import type { RadarPlot, RadarSweep } from './radar';
import { poisson } from './signature';
import { SENSOR_TUNING } from './tuning';

type Plot = RadarPlot | BearingPlot;

/** A gate on one look: its Gaussian area and its χ² size. */
export interface GateStage
{
    /** The gate's Gaussian area, 2π√|S| or √(2πS): what a hit's evidence is weighed against. */
    readonly Area: number;
    /** The χ² gate's size: the next false plot lands inside it with p = λ·V. */
    readonly Volume: number;
}

export interface GhostGate extends GateStage
{
    /** False plots per km² (ranged) or per radian (bearing) on one look. */
    readonly Density: number;
    /**
     * The gate after each count of hits beyond the first plot, the last repeating: a ranged
     * estimate learns its velocity from its second plot and narrows as the estimate settles.
     * Its first stage is `Area` and `Volume`.
     */
    readonly Stages: readonly GateStage[];
    /**
     * The chance an excursion over the threshold is still over it on the next look, where the
     * sensor averages its noise over looks (the IRST); 0 where looks are independent.
     */
    readonly Persist?: number;
}

/** A bearing ghost's gate: Gaussian width √(2π)·σ, and the χ² gate's ±√g·σ. */
export function BearingGhostGate(density: number, err: number, persist = 0): GhostGate
{
    const stage = { Area: Math.sqrt(2 * Math.PI) * err, Volume: 2 * Math.sqrt(SENSOR_TUNING.tracker.gatePosition) * err };
    return { Density: density, ...stage, Stages: [stage], Persist: persist };
}

/**
 * A ranged ghost's gates: before each look, the picture's constant-velocity filter's predicted
 * error on its plots so far plus the plot's own, S per axis; Gaussian area 2π√|S| and the χ² gate's
 * ellipse π·g·√|S|. The first is the velocity prior over one revisit `frame`; the gate narrows with
 * each hit until it settles.
 */
export function RangedGhostGate(density: number, plot: RadarPlot, frame: number): GhostGate
{
    const t = SENSOR_TUNING.tracker;
    // A false plot has no source and nothing accelerates it: the filter's process is none.
    const q = 0;
    const sigma = { Along_km: plot.errAlong, Cross_km: plot.errCross };
    const radial = plot.radial !== undefined && plot.errRadial !== undefined ? plot.errRadial : null;
    // Only the covariance is read: the error draws do not matter.
    const filter = new ErrorProcess(() => 0.5, 0);
    const stages: GateStage[] = [];
    for (let hits = 0; hits < RANGED_STAGES; hits++)
    {
        filter.Measure(hits * frame, q, sigma, radial);
        const v = filter.PredictedVariance((hits + 1) * frame, q, false);
        const root = Math.sqrt((v.Along + plot.errAlong ** 2) * (v.Cross + plot.errCross ** 2));
        const stage = { Area: 2 * Math.PI * root, Volume: Math.PI * t.gatePosition * root };
        // Settled: further hits narrow it by less than the evidence's own rounding.
        if (stages.length > 0 && stages[stages.length - 1].Area - stage.Area < stage.Area * 1e-3) break;
        stages.push(stage);
    }
    return { Density: density, ...stages[0], Stages: stages };
}

/** The most gate stages a ranged ghost carries: a walk confirms or drops within a few hits. */
const RANGED_STAGES = 32;

/** Where a drawn ghost reads at birth: its first plot (its place, errors and SNR) and its apparent velocity. */
export interface GhostBirth
{
    readonly Plot: Plot;
    readonly Vel: Vec2;
}

/**
 * One source of false plots on one pass: thermal noise, a debris field, a strobe,
 * the IRST's or ESM's noise. How many it throws, where, and the gate a ghost of it would have.
 */
export interface FalseLaw
{
    /** Expected false plots of this law on this pass. */
    readonly Plots: number;
    /** A false plot of the law at its representative place: its errors and SNR. */
    readonly Typical: Plot;
    /** A ghost's gate at the law's representative place. */
    readonly Gate: GhostGate;
    /** One draw. A position outside the visible area costs the draw and yields no point. */
    Draw(random: () => number): GhostBirth | null;
}

/** A ghost drawn from a law: an apparent source the sensor answers for while its evidence lasts. */
interface DrawnGhost
{
    readonly Key: number;
    readonly Plot: Plot;
    readonly Born: number;
    readonly Pos: Vec2 | null;
    readonly Vel: Vec2;
    readonly Gate: GhostGate;
    /** Its evidence on the picture's law; it confirms before it is ever re-rolled. */
    Score: number;
    Confirmed: boolean;
    /** The excursion that made it is still over the threshold: its last look hit. */
    Persisting: boolean;
    /** Its hits after the first plot: which of its gate's stages the next look is weighed in. */
    Hits: number;
}

/**
 * A sensor's ghosts. Ghosts are drawn from formulas,
 * not tracked from false plots: no false plot enters the contact picture.
 *
 * - Each false-plot law in view throws `Plots` false plots a pass. One of them becomes a ghost
 *   contact with the chance its evidence walks to the confirm bound before a miss leaves it at the
 *   drop bound: the picture's own law (L₁ = ln(β_NT/λ), a hit ln(Pd/(λA)) − d²/2, a miss
 *   ln(1 − Pd)) on re-hits of chance p = λ·V, persisting excursions included. Ghosts are born
 *   at that rate, a Poisson draw.
 * - A drawn ghost is an apparent source with a place, a velocity and a key. The sensor answers
 *   for it every look until its evidence confirms (the run that made it a ghost), then with the
 *   re-hit chance; it ends when a miss leaves its evidence at the drop bound. The picture confirms,
 *   merges, splits, coasts and drops it as any source.
 * - A ghost echo of a real source (DRFM, folded, reflected) keeps one key while its geometry lasts;
 *   the sensor rolls the echo itself each frame.
 */
export class GhostSource
{
    private readonly _channel: eObservationChannel;
    private readonly _sensor: eTrackSource;
    /** Ghost keys are negative and distinct between a ship's sensors: −(offset + stride·n). */
    private readonly _offset: number;
    private static readonly Stride = 8;
    private _count = 0;
    private readonly _drawn: DrawnGhost[] = [];
    private readonly _named = new Map<string, number>();
    private readonly _states = new Map<number, { State: Kinematics; Time: number }>();

    public constructor(channel: eObservationChannel, offset: number)
    {
        this._channel = channel;
        this._sensor = LookLog.Sources[channel];
        this._offset = offset;
    }

    /** The sensor stopped looking: its drawn ghosts end with it. */
    public Clear(): void
    {
        for (const ghost of this._drawn) this._states.delete(ghost.Key);
        this._drawn.length = 0;
    }

    /** Drawn ghosts the sensor still answers for. */
    public get Active(): number
    {
        return this._drawn.length;
    }

    /**
     * One pass: answer for the drawn ghosts this pass covers, draw this pass's new ghosts from the
     * laws in view, and key the ghost echoes of real sources logged from index `from`.
     */
    public Observe(log: LookLog, from: number, own: Kinematics, laws: readonly FalseLaw[], covers: (bearing: number) => boolean,
        random: () => number): void
    {
        const end = log.Looks.length;
        this.Sample(log, own, laws, covers, random);
        this.KeyEchoes(log, from, end, own);
    }

    /** Keep the draw order independent of when other receivers finish the same pass. */
    public Sample(log: LookLog, own: Kinematics, laws: readonly FalseLaw[], covers: (bearing: number) => boolean,
        random: () => number, sweep?: RadarSweep): void
    {
        const time = log.Time;
        this.Answer(log, own, covers, random, sweep);
        for (const law of laws)
        {
            if (law.Plots <= 0) continue;
            for (let n = poisson(law.Plots, random); n > 0; n--)
            {
                if (GhostSource.Accept(this._sensor, law, random)) this.Birth(log, own, law, time, random);
            }
        }
        this.Prune(time);
    }

    /**
     * Poisson thinning: retaining an independent fraction p of N ~ Poisson(λ) gives Poisson(λp).
     * Draw the gap to the next re-hit directly. Persistence gives a hit at once, otherwise the
     * gap is geometric with parameter λ·V. Only a re-hit changes the gate. No tree of possible
     * histories, per-miss draws or candidate objects are needed. The horizon matches the reference.
     */
    private static Accept(sensor: eTrackSource, law: FalseLaw, random: () => number): boolean
    {
        const plot = law.Typical;
        const gate = law.Gate;
        if (!(gate.Density > 0)) return false;
        const start = GateEvidence.Initial(sensor, plot, gate.Density);
        if (start >= GateEvidence.ConfirmBound) return true;
        const snr = plot.snr ?? 1;
        const down = GateEvidence.Miss(sensor, snr);
        const persist = gate.Persist ?? 0;
        let misses = 0;
        let gain = 0;
        for (let hits = 0; hits + misses < GhostSource.MaxWalkSteps; hits++)
        {
            const stage = gate.Stages[Math.min(hits, gate.Stages.length - 1)];
            const fresh = Math.min(1, gate.Density * stage.Volume);
            const draw = random();
            if (draw >= persist && fresh < 1)
            {
                if (fresh <= 0) return false;
                const gap = Math.floor(Math.log1p(-(draw - persist) / (1 - persist)) / Math.log1p(-fresh));
                misses += gap;
                if (hits + misses >= GhostSource.MaxWalkSteps) return false;
                if (gap > 0 && start + gain + misses * down <= GateEvidence.DropBound) return false;
            }
            const up = GateEvidence.Hit(sensor, snr, plot, gate.Density, stage.Area);
            if (up <= 0 && hits >= gate.Stages.length - 1) return false;
            const score = start + gain + (misses === 0 ? 0 : misses * down);
            if (score + up >= GateEvidence.ConfirmBound) return true;
            gain += up;
        }
        return false;
    }

    private static readonly MaxWalkSteps = 1_000;

    /** Where a ghost reads at `time`: its last apparent state, carried along its apparent velocity. */
    public State(key: number, time: number): Kinematics | undefined
    {
        const entry = this._states.get(key);
        if (entry === undefined) return undefined;
        const age = time - entry.Time;
        const { pos, vel } = entry.State;
        return { pos: { x: pos.x + vel.x * age, y: pos.y + vel.y * age }, vel };
    }

    private Birth(log: LookLog, own: Kinematics, law: FalseLaw, time: number, random: () => number): void
    {
        const birth = law.Draw(random);
        if (!birth) return;
        const key = this.NewKey();
        const plot = birth.Plot;
        const ranged = 'range' in plot;
        const ghost: DrawnGhost = {
            Key: key, Plot: plot, Born: time, Pos: ranged ? { ...plot.pos } : null, Vel: birth.Vel, Gate: law.Gate,
            Score: GateEvidence.Initial(this._sensor, plot, law.Gate.Density), Confirmed: false, Persisting: true, Hits: 0,
        };
        this._drawn.push(ghost);
        log.Follow(plot, key, plot.snr ?? 1);
        this._states.set(key, { State: GhostSource.StateOf(ghost, time, own), Time: time });
    }

    /** The drawn ghosts on this pass: a hit each look until confirmed, then the re-hit chance. */
    private Answer(log: LookLog, own: Kinematics, covers: (bearing: number) => boolean, random: () => number, sweep?: RadarSweep): void
    {
        const time = log.Time;
        for (let i = 0; i < this._drawn.length;)
        {
            const ghost = this._drawn[i];
            const state = GhostSource.StateOf(ghost, time, own);
            if (sweep && ghost.Pos)
            {
                const range = Math.hypot(state.pos.x - own.pos.x, state.pos.y - own.pos.y);
                if (range <= sweep.blind_km || range > sweep.range_km)
                {
                    // Stop drawing the point. The picture can still coast its last observation.
                    this._drawn.splice(i, 1);
                    continue;
                }
            }
            const bearing = Math.atan2(state.pos.y - own.pos.y, state.pos.x - own.pos.x);
            this._states.set(ghost.Key, { State: state, Time: time });
            if (!covers(ghost.Pos === null ? ghost.Plot.bearing : bearing))
            {
                i++;
                continue;
            }
            const gate = ghost.Gate;
            const stage = gate.Stages[Math.min(ghost.Hits, gate.Stages.length - 1)];
            const fresh = Math.min(1, gate.Density * stage.Volume);
            const snr = ghost.Plot.snr ?? 1;
            const gain = GateEvidence.Hit(this._sensor, snr, ghost.Plot, gate.Density, stage.Area);
            // A ghost none of whose hits pay evidence can never confirm: it plays the law's chance at once.
            if (!ghost.Confirmed && gate.Stages.every((s) => GateEvidence.Hit(this._sensor, snr, ghost.Plot, gate.Density, s.Area) <= 0)) ghost.Confirmed = true;
            const hit = !ghost.Confirmed || random() < (ghost.Persisting ? 1 - (1 - (gate.Persist ?? 0)) * (1 - fresh) : fresh);
            ghost.Persisting = hit;
            if (hit) ghost.Hits++;
            if (hit) log.Follow(GhostSource.Moved(ghost, state.pos, own), ghost.Key, snr);
            else log.Miss(this._channel, ghost.Key, snr, ghost.Pos === null ? ghost.Plot.bearing : bearing);
            ghost.Score = Math.min(SENSOR_TUNING.tracker.score.max, ghost.Score + (hit ? gain : GateEvidence.Miss(this._sensor, snr)));
            if (ghost.Score >= GateEvidence.ConfirmBound) ghost.Confirmed = true;
            if (!hit && ghost.Score <= GateEvidence.DropBound)
            {
                this._drawn.splice(i, 1);
                continue;
            }
            i++;
        }
    }

    /** Key the unkeyed echoes of real sources (folded, reflected) logged this pass. */
    public KeyEchoes(log: LookLog, from: number, end: number, own: Kinematics): void
    {
        const time = log.Time;
        const looks = log.Looks;
        for (let i = from; i < end; i++)
        {
            const look = looks[i];
            if (!look.Detected || look.Plot === null || look.Channel !== this._channel) continue;
            const plot = look.Plot as Plot;
            const name = plot.ghost;
            // Repeater signals carry their own key and share their motion with fire control.
            if (name === undefined || look.Source !== null) continue;
            const key = this.Named(name);
            this._states.set(key, { State: GhostSource.Apparent(plot, own), Time: time });
            looks[i] = { ...look, Source: key };
        }
    }

    private NewKey(): number
    {
        return -(this._offset + GhostSource.Stride * this._count++);
    }

    private Named(name: string): number
    {
        let key = this._named.get(name);
        if (key === undefined)
        {
            key = this.NewKey();
            this._named.set(name, key);
        }
        return key;
    }

    /** Forget the states and names of ghosts not seen for as long as the picture keeps a contact. */
    private Prune(time: number): void
    {
        const keep = ContactQueries.MemoryDuration;
        for (const [key, entry] of this._states)
        {
            if (time - entry.Time <= keep) continue;
            this._states.delete(key);
        }
        for (const [name, key] of this._named) if (!this._states.has(key)) this._named.delete(name);
    }

    /** A drawn ghost's apparent state now: a ranged one moves at its velocity, a bearing holds its line. */
    private static StateOf(ghost: DrawnGhost, time: number, own: Kinematics): Kinematics
    {
        if (ghost.Pos === null) return GhostSource.Apparent(ghost.Plot, own);
        const age = time - ghost.Born;
        return { pos: { x: ghost.Pos.x + ghost.Vel.x * age, y: ghost.Pos.y + ghost.Vel.y * age }, vel: ghost.Vel };
    }

    /**
     * A plot's apparent state. A ranged one: its place, moving at its radial speed along the line of
     * sight. A bearing has a direction only: a point on it at the ESM's instrumented horizon,
     * moving with us so the direction holds (the picture never ranges a bearing contact).
     */
    private static Apparent(plot: Plot, own: Kinematics): Kinematics
    {
        if (!('range' in plot))
        {
            const far = SENSOR_TUNING.esm.maxRange_km;
            return { pos: { x: own.pos.x + far * Math.cos(plot.bearing), y: own.pos.y + far * Math.sin(plot.bearing) }, vel: { ...own.vel } };
        }
        const radial = plot.radial ?? 0;
        const cos = Math.cos(plot.bearing);
        const sin = Math.sin(plot.bearing);
        return { pos: { ...plot.pos }, vel: { x: own.vel.x + radial * cos, y: own.vel.y + radial * sin } };
    }

    /** A follow-up plot where the ghost reads now. */
    private static Moved(ghost: DrawnGhost, pos: Vec2, own: Kinematics): Plot
    {
        const plot = ghost.Plot;
        if (!('range' in plot)) return plot;
        return { ...plot, pos, bearing: Math.atan2(pos.y - own.pos.y, pos.x - own.pos.x), range: Math.hypot(pos.x - own.pos.x, pos.y - own.pos.y) };
    }
}
