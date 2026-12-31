import { expect, test } from 'vitest';
import { eBearingSensor, eTrackSource } from '../../../src/sim/sensors/enums';
import { fix, frame, line, OWN, point } from '../contacts/sample-looks';
import { createPicture } from './fixture';

test('a wait for a number preserves signal history at the time each observation was made', () =>
{
    const limited = createPicture(5, 1);
    const control = createPicture(5, 2);
    const states = [point(-1000), point(1000)];
    for (let t = 1; t <= 81; t++)
    {
        const log = frame(t);
        if (t <= 80) fix(log, 1, states[0]);
        fix(log, 2, states[1], { amplitude: 1000 + t });
        line(log, 2, 0, 0.001, { kind: eBearingSensor.Ir, intensity: t, snr: 100 });
        for (const picture of [limited, control])
            picture.Integrate(log.Looks, t, OWN, id => states[id - 1]);
        if (t === 80)
        {
            expect(limited.OccupiedSlots).toBe(1);
            expect(limited.Records.map(r => r.key)).toEqual([1]);
            limited.Retain(() => false);
        }
    }
    const delayed = limited.RecordByKey(2)!;
    const live = control.RecordByKey(2)!;
    expect(delayed.number).toBe(2);
    expect(delayed.sourceSeen).toEqual({ [eTrackSource.Radar]: 81, [eTrackSource.Infrared]: 81 });
    // Hits 1..2 stay in TEN without accumulating RCS looks; hits 3..81 give 79 looks on both pictures.
    expect(delayed.rcsLooks).toBe(79);
    expect(delayed.rcsLooks).toBe(live.rcsLooks);
    expect(delayed.searchSignal).toEqual(live.searchSignal);
    expect(delayed.irReceived).toBeCloseTo(live.irReceived!, 10);
    expect(delayed.irRadiant).toBeCloseTo(live.irRadiant!, 10);
});
