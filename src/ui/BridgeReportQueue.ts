import type { CombatFeedbackEntry } from '../game/combatFeedback';

/** Shows each change once and in ship order, even when the combat log rolls over at ×60. */
export class BridgeReportQueue
{
    /** State changes share a queue. Routine traffic only needs its latest best report. */
    private static readonly State = 3;
    private static readonly Rank = {
        launch: 0, contact: 0, 'lock-warning': 0, 'launch-warning': 0, 'seeker-warning': 0,
        intercepted: 1, defence: 1, miss: 1, expired: 1, blast: 1,
        hit: 2, damage: 2, collateral: 2,
        casualty: BridgeReportQueue.State, power: BridgeReportQueue.State, air: BridgeReportQueue.State,
        loss: 4, 'crew-evacuation-started': 4, 'crew-evacuated': 5, 'crew-dead': 5,
    } satisfies Record<CombatFeedbackEntry['kind'], number>;
    private static readonly Hold_ms = { Urgent: 900, Transition: 2000, Regular: 4000 } as const;

    private readonly _pending: CombatFeedbackEntry[] = [];
    private _lastId = -1;
    private _shownAt = 0;
    private _shown?: CombatFeedbackEntry;

    public Update(entries: readonly CombatFeedbackEntry[], now: number): CombatFeedbackEntry | undefined
    {
        const last = entries.at(-1);
        if (last && last.id > this._lastId)
        {
            for (const entry of entries) if (entry.id > this._lastId) this.Enqueue(entry);
            this._lastId = last.id;
        }
        const next = this._pending[0];
        if (next && (!this._shown || now - this._shownAt >= BridgeReportQueue.HoldTime(this._shown, next)))
        {
            this._shown = next;
            this._pending.shift();
            this._shownAt = now;
        }
        return this._shown;
    }

    private Enqueue(entry: CombatFeedbackEntry): void
    {
        const rank = BridgeReportQueue.Rank[entry.kind];
        if (!rank) return;
        const head = this._pending[0];
        if (head)
        {
            const waiting = BridgeReportQueue.Rank[head.kind];
            if (rank < waiting) return;
            // Only loss and crew outcomes can displace queued equipment changes.
            if (rank > waiting || rank !== BridgeReportQueue.State) this._pending.length = 0;
        }
        this._pending.push(entry);
    }

    private static HoldTime(current: CombatFeedbackEntry, next: CombatFeedbackEntry): number
    {
        const { Rank: rank, Hold_ms: hold } = BridgeReportQueue;
        if (rank[next.kind] > rank[current.kind]) return hold.Urgent;
        return rank[next.kind] === BridgeReportQueue.State ? hold.Transition : hold.Regular;
    }
}
