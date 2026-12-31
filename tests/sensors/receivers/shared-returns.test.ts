import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { at } from '../../fixtures/sensors';
import { frame } from '../contacts/sample-looks';
import { createPicture } from '../picture/fixture';

// Where two sources share a cell the stronger one hides the other, however bright that one is.
const own = at(1, 0, 0);

test.each([0.9, 1e-8])('an infrared cell is one contact, of its brighter source (the other at %f)', dim =>
{
    const first = at(2, 4_000, 0, { ir: 1 }), second = at(3, 4_000, 1, { ir: dim });
    const picture = createPicture(5), random = createRng(7);
    for (let t = 0; t < 10; t++)
    {
        const log = frame(t);
        expect(Irst.Receive(own, [first, second], 1, random, log).map(spot => spot.objectId)).toEqual([2]);
        // The hidden one is not even looked at.
        expect(log.Looks.map(look => look.Source)).toEqual([2]);
        picture.Integrate(log.Looks, t, own, id => id === 2 ? first : second);
        expect(picture.Records).toHaveLength(t < 2 ? 0 : 1);
        expect(picture.RecordByKey(3)).toBeUndefined();
    }
});

test.each([0, Math.PI, -Math.PI])('the resolution boundary is independent of bearing at %i rad', start =>
{
    const source = (id: number, angle: number) => at(id, 4_000 * Math.cos(angle), 4_000 * Math.sin(angle), { ir: 1 });
    const cells = (angle: number) => Irst.Receive(own, [source(2, start), source(3, start + angle)], 1, createRng(7), frame(0)).length;
    const width = Math.PI / 30; // Six degrees in the fitted array.
    expect(cells(width)).toBe(2);
    expect(cells(width * 0.999)).toBe(1);
});

test.each([900, 1e-12])('a radar cell shows its strongest echo alone (the other of %f m²)', rcs =>
{
    const radar = { ...RadarControls.Create(), on: true };
    const log = frame(0);
    const plots = SearchRadar.Scan(radar, own, [at(2, 1_000, 0, { rcs: 1_000 }), at(3, 1_000, 0.01, { rcs })], emptyEnvironment(), 1,
        RadarControls.Frame_s(radar), createRng(17), log);
    expect(plots.map(plot => plot.objectId)).toEqual([2]);
    expect(log.Looks.some(look => look.Source === 3 && look.Detected)).toBe(false);
});
