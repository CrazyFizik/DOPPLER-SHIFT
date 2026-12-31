import { expect, test } from 'vitest';
import { combatFeedback, type CombatFeedbackEntry } from '../src/game/combatFeedback';
import { eReport, eReportLevel } from '../src/game/enums';
import { reportLine } from '../src/game/reports';
import { eStandardIdentity, eContactCall } from '../src/sim/sensors/enums';
import { createEncounter } from '../src/sim/ship/encounter';
import { reportCombat } from '../src/sim/weapons/reports/combatReport';
import { BridgeLog } from '../src/ui/BridgeLog';

function calls(fromStatement?: true): readonly CombatFeedbackEntry[]
{
    const encounter = createEncounter(7, []);
    const base = { kind: 'contact', reference: 17, track: 2 } as const;
    reportCombat(encounter.combatReports, 1, 1, { ...base, fromStatement, call: eContactCall.New, bearing: 0 });
    reportCombat(encounter.combatReports, 1, 1, { ...base, fromStatement, call: eContactCall.Classified, label: 'Corvette' });
    reportCombat(encounter.combatReports, 1, 1, { ...base, fromStatement, call: eContactCall.Identified, identity: eStandardIdentity.Friend });
    reportCombat(encounter.combatReports, 1, 1, { ...base, call: eContactCall.Lost });
    return combatFeedback(encounter, 1);
}

test('independent facts in one tick keep their own lines', () =>
{
    const events = calls();
    expect(BridgeLog.Rows(events, [])).toEqual(events);
});

test('calls from one current statement share one bridge row and keep the full COM lines and loss', () =>
{
    const reports = calls(true);
    const rows = BridgeLog.Rows(reports, []);
    expect(rows.map(row => row.text)).toEqual(['T02 NEW 090° CORVETTE FRIENDLY', 'T02 LOST']);
    expect(reports.map(row => row.text)).toEqual([
        'NEW CONTACT T02, BRG 090', 'T02 CLASSIFIED CORVETTE', 'T02 IDENTIFIED FRIENDLY', 'T02 LOST',
    ]);
    expect(rows[0].detail).toBe(reports.slice(0, 3).map(row => row.text).join('\n'));
    expect(BridgeLog.Rows(reports.slice(1, 3), [])[0].text).toBe('T02 CORVETTE FRIENDLY');
    expect(BridgeLog.Rows([reports[0], reports[2]], [])[0].text).toBe('T02 NEW 090° FRIENDLY');
});

test('reused numbers, different timestamps, changed priorities and separate calls stay independent', () =>
{
    const [first, second] = calls(true);
    for (const other of [
        { ...second, reference: 18 }, { ...second, reference: undefined }, { ...second, track: 3 },
        { ...second, time: first.time + 1 / 60 }, { ...second, level: eReportLevel.Caution }, { ...first, id: 2 },
    ])
    {
        const rows = BridgeLog.Rows([first, other], []);
        expect(rows).toHaveLength(2);
        expect(rows).toContain(first);
        expect(rows).toContain(other);
    }
});

test('the 24-row budget applies after joining calls and preserves the distress bulletin', () =>
{
    const reports = calls(true);
    const later = Array.from({ length: 22 }, (_, index) => ({ ...reports[3], id: index + 4, time: index + 2 }));
    const bulletin = { ...reportLine(eReport.Sos, { ship: 'TEST', pos: '(0, 0)' }), kind: 'sos' as const, time: 24 };
    const rows = BridgeLog.Rows([...reports.slice(0, 3), ...later], [bulletin]);
    expect(rows).toHaveLength(24);
    expect(rows[0]).toMatchObject({ kind: 'sos', text: bulletin.text, level: bulletin.level });
    expect(rows.at(-1)?.text).toBe('T02 NEW 090° CORVETTE FRIENDLY');
});
