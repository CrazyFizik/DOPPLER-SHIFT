import { expect, test } from 'vitest';
import { sightingPicture } from '../picture/fixture';
import { eBroadcastRole, eObjectKind, eRangeSensor } from '../../../src/sim/sensors/enums';
import { stepPassiveRadar } from '../../../src/sim/sensors/passive';
import type { Signature } from '../../../src/sim/sensors/signature';
import { illumination, REFERENCE_RCS } from '../../fixtures/sensors';
import { fix, frame, OWN, point } from './sample-looks';

const signature = (id: number, x: number, y: number): Signature => ({
    id, kind: eObjectKind.Ship, pos: { x, y }, vel: { x: 0, y: 0 }, heading: 0,
    rcs: REFERENCE_RCS, aspectDependent: false, ir: 0, throttle: 0, radar: null, jammer: 0, drfm: null,
});
const own = { ...signature(1, 0, 0), vel: { x: 0.2, y: -0.1 } };
const illuminator = { ...signature(2, 2_000, 0), vel: { x: -0.3, y: 0.4 }, radar: { power: 1, channel: 1, ...illumination() } };
const target = { ...signature(3, 1_000, 3_000), vel: { x: 2, y: 1 } };
const zeroNoise = () => 0.25;

test('two inconsistent projected readings cannot turn into measured receiver RV', () =>
{
    const picture = sightingPicture(1);
    const subject = point(1_000);
    for (let t = 0; t < 2; t++)
    {
        const log = frame(t);
        fix(log, 3, subject, { kind: eRangeSensor.Passive, velocityProjection: { axis: { x: 0, y: 1 }, value: t + 1, error: 0.01 } });
        picture.Integrate(log.Looks, t, OWN, () => subject);
    }
    expect(picture.Contacts).toHaveLength(1);
    expect(picture.Records[0]?.radialReading).toBeUndefined();
});

test('a large observed passive velocity component widens its geometry uncertainty', () =>
{
    const look = (velocity: number) => stepPassiveRadar(own,
        [{ ...illuminator, broadcastRole: eBroadcastRole.Nav }, { ...target, vel: { x: 2, y: velocity } }],
        1, 60, zeroNoise, [], 0)[0];
    expect(look(100).velocityProjection!.error).toBeGreaterThan(10 * look(1).velocityProjection!.error);
});
