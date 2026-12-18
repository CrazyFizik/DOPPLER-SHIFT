import { expect, test } from 'vitest';
import { sightingPicture } from '../picture/fixture';
import { eBearingSensor, eEmitterKind, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eShipType, eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import type { IffReply } from '../../../src/sim/ship/registry';
import { DEG, fix, frame, line, OWN, point } from './sample-looks';

const reply = (pennant: string): IffReply => ({
    name: pennant, pennant, side: eSide.Blue, shipType: eShipType.Corvette, prefix: eShipTypeCode.FS,
});
const position = (angle: number) => point(1_000 * Math.cos(angle), 1_000 * Math.sin(angle));
test.each([1, 2])('a new declaration separating member %i survives the name review', source =>
{
    const picture = sightingPicture(7);
    const a = point(1_000);
    const b = point(0, 1_000);
    for (let time = 0; time <= 30; time++)
    {
        const log = frame(time);
        const second = time < 5 ? b : a;
        fix(log, 1, a);
        fix(log, 2, second, { snr: 500 });
        picture.Integrate(log.Looks, time, OWN, id => id === 1 ? a : second);
    }
    expect(picture.BridgeRecords).toHaveLength(1);
    const claim = reply('F31');
    const message = { Source: source, Report: { Pos: b.pos, Vel: b.vel, Time: 31, Identity: claim } };
    picture.Integrate([], 31, OWN, () => undefined, [message]);
    expect(picture.BridgeRecords).toHaveLength(2);
    expect(picture.BridgeRecords.find(row => row.number === source)?.claim).toEqual({ reply: claim, time: 31 });
    expect(picture.BridgeRecords.find(row => row.number !== source)?.claim).toBeUndefined();
});

test.each([eBearingSensor.Esm, eBearingSensor.Ir])('a rapidly moving %s source leaves one reference after settling', kind =>
{
    const picture = sightingPicture(1);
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
