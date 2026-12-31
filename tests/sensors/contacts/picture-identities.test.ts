import { expect, test } from 'vitest';
import { createPicture } from '../picture/fixture';
import { eBearingSensor, eEmitterKind, eTrackStatus } from '../../../src/sim/sensors/enums';
import { DEG, frame, line, OWN, point } from './sample-looks';

const position = (angle: number) => point(1_000 * Math.cos(angle), 1_000 * Math.sin(angle));

test.each([eBearingSensor.Esm, eBearingSensor.Ir])('a rapidly moving %s source leaves one reference after settling', kind =>
{
    const picture = createPicture(1);
    const references = new Set<number>();
    for (let t = 0; t < 90; t++)
    {
        const angle = t < 60 ? 15 * t * DEG : 0;
        const log = frame(t);
        const source = position(angle);
        line(log, 5, angle, kind === eBearingSensor.Ir ? DEG : 0.2 * DEG, { kind, snr: kind === eBearingSensor.Ir ? 1_000 : 100,
            ...(kind === eBearingSensor.Esm ? { emitter: eEmitterKind.Equipment } : {}) });
        picture.Integrate(log.Looks, t, OWN, () => source);
        expect(picture.Contacts).toHaveLength(1);
        references.add(picture.Contacts[0].Reference);
    }
    expect(references.size).toBe(1);
    expect(picture.Contacts[0].Status).toBe(eTrackStatus.Confirmed);
});
