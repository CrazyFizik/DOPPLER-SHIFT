import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { createIrstMemory, stepInfrared } from '../../../src/sim/sensors/passive';
import { createRadar, radarFrame, stepRadar } from '../../../src/sim/sensors/radar';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { at } from '../../fixtures/sensors';
import { frame } from '../contacts/sample-looks';
import { sightingPicture } from '../picture/fixture';

const own = at(1, 0, 0);

test.each([false, true])('a shared IR spot gives a second source only its own evidence (bright %s)', bright =>
{
    const first = at(2, 4_000, 0, { ir: 1 });
    const second = at(3, 4_000, 1, { ir: bright ? .9 : 1e-8 });
    const picture = sightingPicture(5);
    const random = createRng(7);
    const memory = createIrstMemory();
    for (let t = 0; t < 10; t++)
    {
        const log = frame(t);
        const plots = stepInfrared(own, [first, second], 1, random, memory, log);
        expect(plots.map(spot => spot.objectId)).toEqual([2]);
        expect(log.Looks.find(look => look.Source === 3)?.Detected).toBe(bright);
        picture.Integrate(log.Looks, t, own, id => id === 2 ? first : second);
        expect(picture.Records).toHaveLength(1);
        expect(picture.Records[0].nContacts).toBe(bright ? 2 : 1);
        expect(picture.RecordByKey(3)).toBe(bright ? picture.Records[0] : undefined);
    }
});

test('heat retained from a previous frame cannot reveal a new cold neighbour', () =>
{
    const first = at(2, 4_000, 0, { ir: 1 });
    const second = at(3, 4_000, 1, { ir: 1e-8 });
    const memory = createIrstMemory();
    const random = createRng(7);
    stepInfrared(own, [first], 1, random, memory, frame(0));
    const log = frame(1);
    const spots = stepInfrared(own, [{ ...first, ir: .1 }, second], 1, random, memory, log);
    expect(spots).toHaveLength(1);
    expect(log.Looks.find(look => look.Source === 3)?.Detected).toBe(false);
});

test.each([false, true])('one radar cell cannot credit a weak echo with its neighbour’s return (bright %s)', bright =>
{
    const radar = { ...createRadar(), on: true };
    const a = at(2, 1_000, 0, { rcs: 1_000 });
    const b = at(3, 1_000, 0.01, { rcs: bright ? 900 : 1e-12 });
    const log = frame(0);
    const plots = stepRadar(radar, own, [a, b], emptyEnvironment(), 1, radarFrame(radar), createRng(17), log);
    expect(plots.filter(plot => plot.objectId === 2)).toHaveLength(1);
    expect(plots.some(plot => plot.objectId === 3)).toBe(false);
    expect(log.Looks.find(look => look.Source === 3)?.Detected).toBe(bright);
});
