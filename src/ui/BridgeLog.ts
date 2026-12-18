import type { CombatFeedbackEntry } from '../game/combatFeedback';
import type { Bulletin } from '../game/sector';
import { trackCall } from '../game/reports';

interface ILogRow
{
    readonly time: number;
    readonly kind: CombatFeedbackEntry['kind'] | 'bulletin' | 'sos';
    readonly level: CombatFeedbackEntry['level'];
    readonly text: string;
    readonly detail?: string;
}

/** Short NAV/WPN presentation. COMM and other consumers keep every original event. */
export class BridgeLog
{
    private static readonly Lines = 24;

    private constructor() {}

    public static Rows(reports: readonly CombatFeedbackEntry[], bulletins: readonly Bulletin[]): readonly ILogRow[]
    {
        const rows: ILogRow[] = [];
        for (let i = 0; i < reports.length; i++)
        {
            const first = reports[i];
            if (first.kind !== 'contact' || !first.fromStatement || !first.compact || first.reference === undefined || first.track === undefined)
            {
                rows.push(first);
                continue;
            }

            // Only the CMS can attest that one fresh statement supplied every field.
            const calls = [first];
            while (i + 1 < reports.length)
            {
                const next = reports[i + 1];
                if (next.kind !== 'contact' || !next.fromStatement || !next.compact || next.reference !== first.reference
                    || next.track !== first.track || next.time !== first.time || next.level !== first.level
                    || calls.some(call => call.report === next.report)) break;
                calls.push(next);
                i++;
            }
            rows.push(calls.length === 1 ? first : {
                time: first.time, level: first.level, kind: first.kind,
                text: [trackCall(first.track), ...calls.map(call => call.compact)].join(' '),
                detail: calls.map(call => call.text).join('\n'),
            });
        }

        // Trim after composing complete rows, so a burst cannot split the oldest visible call.
        const latest = rows.slice(-BridgeLog.Lines);
        for (const bulletin of bulletins.slice(-BridgeLog.Lines))
        {
            latest.push({ time: bulletin.time, text: bulletin.text, level: bulletin.level, kind: bulletin.kind ?? 'bulletin' });
        }
        return latest.sort((a, b) => b.time - a.time).slice(0, BridgeLog.Lines);
    }
}
