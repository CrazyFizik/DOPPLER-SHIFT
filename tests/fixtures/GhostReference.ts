import type { eTrackSource } from '../../src/sim/sensors/enums';
import type { FalseLaw } from '../../src/sim/sensors/GhostSource';
import { GateEvidence } from '../../src/sim/sensors/picture/GateEvidence';
import { WalkMemo } from './WalkMemo';

/** Sum all possible paths for comparison with the live sampler. */
export class GhostReference
{
    /** Exact reference for the sampling tests and comparison tools. Never run by a live receiver. */
    public static ConfirmChance(sensor: eTrackSource, law: FalseLaw): number
    {
        const plot = law.Typical;
        const gate = law.Gate;
        const snr = plot.snr ?? 1;
        const start = GateEvidence.Initial(sensor, plot, gate.Density);
        const up = gate.Stages.map((stage) => GateEvidence.Hit(sensor, snr, plot, gate.Density, stage.Area));
        const down = GateEvidence.Miss(sensor, snr);
        const fresh = gate.Stages.map((stage) => Math.min(1, gate.Density * stage.Volume));
        const persisting = fresh.map((f) => 1 - (1 - (gate.Persist ?? 0)) * (1 - f));
        return GhostReference.Walk(start, up, down, fresh, persisting);
    }

    /**
     * Wald's walk from `start`: each look a hit (+up) with chance `persisting` after a hit, `fresh`
     * after a miss, else a miss (+down). Absorbed at the confirm bound, or at the drop bound on a miss.
     * `up`, `fresh` and `persisting` may change with the hits so far (the gate's stages), the last
     * value repeating.
     */
    public static Walk(start: number, up: number | readonly number[], down: number, fresh: number | readonly number[],
        persisting: number | readonly number[]): number
    {
        const ups = typeof up === 'number' ? [up] : up;
        const freshes = typeof fresh === 'number' ? [fresh] : fresh;
        const persists = typeof persisting === 'number' ? [persisting] : persisting;
        const at = (values: readonly number[], hits: number): number => values[Math.min(hits, values.length - 1)];
        if (start >= GateEvidence.ConfirmBound) return 1;
        if (ups.every((u) => u <= 0) || persists.every((p) => p <= 0) && freshes.every((f) => f <= 0)) return 0;
        // The first stage gives a cheap bucket. Match checks every stage before reuse.
        const key = start + down + ups[0] + freshes[0] + persists[0];
        const cached = GhostReference.Walks.get(key)?.Match(start, ups, down, freshes, persists);
        if (cached !== undefined) return cached;
        // Every path at this level has the same length. Only hit count and last result
        // distinguish states. Preserve insertion order so summation is reproducible.
        const gained = [0];
        let states = [1];
        let weights = [0, 1];
        let nextStates: number[] = [];
        let nextWeights: number[] = [];
        let confirmed = 0;
        for (let looks = 0; looks < GhostReference.MaxWalkSteps && states.length > 0; looks++)
        {
            let alive = 0;
            for (const state of states)
            {
                const chance = weights[state];
                weights[state] = 0;
                const hits = state >> 1;
                const misses = looks - hits;
                while (gained.length <= hits) gained.push(gained[gained.length - 1] + at(ups, gained.length - 1));
                const score = start + gained[hits] + misses * down;
                const p = (state & 1) === 1 ? at(persists, hits) : at(freshes, hits);
                if (score + at(ups, hits) >= GateEvidence.ConfirmBound) confirmed += chance * p;
                else GhostReference.Add(nextStates, nextWeights, (hits + 1) * 2 + 1, chance * p);
                if (score + down > GateEvidence.DropBound) GhostReference.Add(nextStates, nextWeights, hits * 2, chance * (1 - p));
                alive += chance;
            }
            if (alive < GhostReference.WalkMassTolerance) break;
            states.length = 0;
            const emptyStates = states;
            const emptyWeights = weights;
            states = nextStates;
            weights = nextWeights;
            nextStates = emptyStates;
            nextWeights = emptyWeights;
        }
        if (GhostReference.Walks.size >= GhostReference.WalkCacheCapacity) GhostReference.Walks.clear();
        GhostReference.Walks.set(key, new WalkMemo(start, ups, down, freshes, persists, confirmed));
        return confirmed;
    }

    private static readonly MaxWalkSteps = 1_000;
    // Below this mass even confirming every remaining path changes the result by at most this amount.
    private static readonly WalkMassTolerance = 1e-12;
    // Bound retained numerical results independently of the number of ship contacts.
    private static readonly WalkCacheCapacity = 4_096;
    private static readonly Walks = new Map<number, WalkMemo>();

    private static Add(states: number[], weights: number[], state: number, chance: number): void
    {
        if (chance <= 0) return;
        const previous = weights[state] ?? 0;
        if (previous === 0) states.push(state);
        weights[state] = previous + chance;
    }
}
