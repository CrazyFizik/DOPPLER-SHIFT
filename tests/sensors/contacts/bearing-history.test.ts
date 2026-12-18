import type { Kinematics } from '../../../src/sim/sensors/picture/IContactPicture';
import { expect, test } from 'vitest';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { sightingPicture } from '../picture/fixture';
import { eTrackStatus } from '../../../src/sim/sensors/enums';
import { esmCell } from '../../../src/sim/sensors/passive';
import { DEG, frame, line, OWN, point } from './sample-looks';

const held = (picture: SightingPicture) => picture.Contacts.filter(c => c.Status === eTrackStatus.Confirmed);

/** The old sample sequence (Park–Miller). Keep the picture's draws independent. */
function samples(seed: number)
{
    let state = seed;
    const uniform = () => (state = (state * 16807) % 2147483647) / 2147483647;
    function noise(): number
    {
        let sum = 0;
        for (let i = 0; i < 12; i++) sum += uniform();
        return sum - 6;
    }
    return { uniform, noise };
}

function listen(sources: Kinematics[], seconds: number, errDeg: number, observer = (_time: number) => OWN)
{
    const picture = sightingPicture(1);
    const { noise } = samples(1);
    const ids = new Set<number>();
    const numbers = new Set<number>();
    const err = errDeg * DEG;
    for (let t = 0; t <= seconds; t++)
    {
        const own = observer(t);
        const log = frame(t);
        sources.forEach(({ pos }, i) =>
        {
            const angle = Math.atan2(pos.y - own.pos.y, pos.x - own.pos.x);
            line(log, i + 2, angle + err * noise(), err, { origin: own.pos });
        });
        picture.Integrate(log.Looks, t, own, id => sources[id - 2]);
        for (const c of picture.Contacts)
        {
            if (c.Number === 0) continue;
            ids.add(c.Reference);
            numbers.add(c.Number);
        }
    }
    expect(ids.size).toBe(sources.length);
    expect(numbers.size).toBe(sources.length);
    const contacts = held(picture);
    expect(contacts).toHaveLength(sources.length);
    return contacts;
}

test.each([[2_000, -1_000, 1_800, 0.2], [300, -1_500, 1_000, 0.5]])(
    'one reference through a crossing at %i km', (x, y, seconds, error) =>
    {
        listen([point(x)], seconds, error, t => point(0, y + 2.9 * t, 0, 2.9));
    });

test('one reference through a 300 s lateral acceleration and subsequent drift', () =>
{
    listen([point(1_000)], 900, 0.2, t =>
    {
        const burn = Math.min(t, 300);
        return point(0, 0.01 * burn * burn + 6 * Math.max(0, t - 300), 0, 0.02 * burn);
    });
});

// Lines without emitter parameters part only by bearing: resolved means some cells apart.
const ESM_CELL = esmCell().Bearing_rad;

test('two resolved lines three ESM cells apart remain distinct', () =>
{
    const apart = 3 * ESM_CELL;
    listen([point(5_000), point(5_000 * Math.cos(apart), 5_000 * Math.sin(apart))], 900, 0.5);
});
